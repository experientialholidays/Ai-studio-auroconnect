// AuroConnect Notice Board Feed Image Service Worker
// Caches feed images ONLY (zoomed/full images stay out of cache).
// Enforces: max 100 images, max 45 days, max ~40 MB total (oldest evicted first).

const FEED_CACHE_NAME = "auro-notice-feed-images-v1";
const META_CACHE_NAME = "auro-notice-feed-meta-v1";
const MAX_ITEMS = 100;
const MAX_AGE_MS = 45 * 24 * 60 * 60 * 1000;
const MAX_TOTAL_BYTES = 40 * 1024 * 1024; // 40 MB safety cap

function isFeedImageUrl(urlStr) {
  try {
    const parsed = new URL(urlStr);
    const host = parsed.hostname.toLowerCase();
    const isFirebase =
      host === "firebasestorage.googleapis.com" ||
      host === "storage.googleapis.com" ||
      host.endsWith(".firebasestorage.app");
    if (!isFirebase) return false;
    const decodedPath = decodeURIComponent(parsed.pathname).toLowerCase();
    // Explicitly cache feed images only; never cache full/zoomed variants
    if (decodedPath.includes("_full_")) return false;
    return decodedPath.includes("_feed_");
  } catch (_e) {
    return false;
  }
}

async function readMeta(metaCache, urlKey) {
  try {
    const res = await metaCache.match(urlKey);
    if (!res) return null;
    return await res.json();
  } catch (_e) {
    return null;
  }
}

async function writeMeta(metaCache, urlKey, entry) {
  try {
    await metaCache.put(
      urlKey,
      new Response(JSON.stringify(entry), {
        headers: { "Content-Type": "application/json" }
      })
    );
  } catch (_e) {}
}

async function pruneFeedCache(feedCache, metaCache) {
  const keys = await feedCache.keys();
  if (keys.length === 0) return;

  const now = Date.now();
  const entries = [];
  for (const req of keys) {
    const meta = await readMeta(metaCache, req.url);
    const ts = meta && typeof meta.ts === "number" ? meta.ts : now;
    const size = meta && typeof meta.size === "number" ? meta.size : 0;
    if (now - ts > MAX_AGE_MS) {
      await feedCache.delete(req);
      await metaCache.delete(req.url);
    } else {
      entries.push({ req, ts, size });
    }
  }

  // Sort oldest first so we evict least-recent entries first
  entries.sort((a, b) => a.ts - b.ts);
  let totalBytes = entries.reduce((sum, e) => sum + e.size, 0);

  while (
    entries.length > MAX_ITEMS ||
    (totalBytes > MAX_TOTAL_BYTES && entries.length > 0)
  ) {
    const oldest = entries.shift();
    if (!oldest) break;
    await feedCache.delete(oldest.req);
    await metaCache.delete(oldest.req.url);
    totalBytes -= oldest.size;
  }
}

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keep = new Set([FEED_CACHE_NAME, META_CACHE_NAME]);
      const names = await caches.keys();
      await Promise.all(names.filter((n) => !keep.has(n)).map((n) => caches.delete(n)));
      await self.clients.claim();
    })()
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET" || !isFeedImageUrl(req.url)) return;

  event.respondWith(
    (async () => {
      const feedCache = await caches.open(FEED_CACHE_NAME);
      const metaCache = await caches.open(META_CACHE_NAME);

      const cached = await feedCache.match(req);
      if (cached) {
        const meta = await readMeta(metaCache, req.url);
        if (!meta || Date.now() - meta.ts <= MAX_AGE_MS) {
          return cached;
        }
        await feedCache.delete(req);
        await metaCache.delete(req.url);
      }

      const networkRes = await fetch(req);
      if (networkRes && networkRes.ok && (networkRes.type === "basic" || networkRes.type === "cors")) {
        const clone = networkRes.clone();
        event.waitUntil(
          (async () => {
            try {
              const sizeHeader = Number(networkRes.headers.get("content-length") || 0);
              const size = sizeHeader > 0 ? sizeHeader : (await clone.clone().blob()).size;
              await feedCache.put(req, clone);
              await writeMeta(metaCache, req.url, { ts: Date.now(), size });
              await pruneFeedCache(feedCache, metaCache);
            } catch (_e) {}
          })()
        );
      }
      return networkRes;
    })()
  );
});
