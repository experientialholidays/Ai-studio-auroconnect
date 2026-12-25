import { Router } from "express";
import dns from "dns/promises";
import net from "net";
import * as cheerio from "cheerio";
import { ai, verifyAuthToken, isUserAdmin } from "./firebase-ai.js";
import { splitIntoChunks } from "./knowledge.js";

const SCRAPER_MAX_BYTES = 5 * 1024 * 1024;
const SCRAPER_MAX_REDIRECTS = 3;

function isPrivateOrReservedIp(ip: string): boolean {
  const family = net.isIP(ip);
  if (family === 4) {
    const parts = ip.split(".").map((n) => parseInt(n, 10));
    if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (family === 6) {
    const lower = ip.toLowerCase();
    if (lower === "::" || lower === "::1") return true;
    if (lower.startsWith("fc") || lower.startsWith("fd")) return true;
    if (lower.startsWith("fe80:") || lower.startsWith("fe9") || lower.startsWith("fea") || lower.startsWith("feb")) return true;
    if (lower.startsWith("::ffff:")) {
      return isPrivateOrReservedIp(lower.slice(7));
    }
    return false;
  }
  return true;
}

async function validatePublicScraperUrl(rawUrl: string): Promise<URL | null> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    return null;
  }
  if (net.isIP(host)) {
    return isPrivateOrReservedIp(host) ? null : parsed;
  }
  try {
    const records = await dns.lookup(host, { all: true, verbatim: true });
    if (!records || records.length === 0) return null;
    for (const rec of records) {
      if (isPrivateOrReservedIp(rec.address)) return null;
    }
  } catch {
    return null;
  }
  return parsed;
}

const router = Router();

const IGNORED_EXTENSIONS = [
  ".png", ".jpg", ".jpeg", ".gif", ".svg", ".pdf", ".zip", ".tar", ".gz",
  ".mp3", ".mp4", ".wav", ".avi", ".mov", ".ppt", ".pptx", ".doc", ".docx",
  ".xls", ".xlsx", ".json", ".xml", ".css", ".js", ".webp"
];

function isHtmlFriendly(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr);
    const pathname = parsed.pathname.toLowerCase();
    for (const ext of IGNORED_EXTENSIONS) {
      if (pathname.endsWith(ext)) return false;
    }
    return true;
  } catch (e) {
    return false;
  }
}

function extractSameSiteLinks(html: string, currentUrl: string, baseHost: string): string[] {
  const $ = cheerio.load(html);
  const links: string[] = [];
  $("a").each((_, elem) => {
    let href = $(elem).attr("href");
    if (!href) return;
    href = href.trim();
    if (
      !href || 
      href.startsWith("#") || 
      href.startsWith("javascript:") || 
      href.startsWith("mailto:") || 
      href.startsWith("tel:")
    ) {
      return;
    }
    try {
      const resolved = new URL(href, currentUrl);
      if (resolved.protocol !== "http:" && resolved.protocol !== "https:") return;
      
      const resolvedHost = resolved.hostname.replace(/^www\./, "");
      if (resolvedHost === baseHost) {
        resolved.hash = ""; // Strip fragment
        let cleanUrl = resolved.toString();
        if (cleanUrl.endsWith("/")) {
          cleanUrl = cleanUrl.slice(0, -1);
        }
        links.push(cleanUrl);
      }
    } catch (e) {
      // Ignore invalid URLs
    }
  });
  return Array.from(new Set(links));
}

router.post("/api/add_url_knowledge", async (req, res) => {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Transfer-Encoding", "chunked");
  res.setHeader("X-Accel-Buffering", "no");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");

  const sendProgress = (percent: number, message: string, log: string = "") => {
    console.log(`[Web Scraping Progress] ${percent}%: ${message} - ${log}`);
    res.write(JSON.stringify({ type: "progress", percent, message, log }) + "\n");
  };
  const sendSuccess = (message: string, detail: string = "") => {
    console.log(`[Web Scraping Success] ${message} - ${detail}`);
    res.write(JSON.stringify({ type: "success", message, detail }) + "\n");
    res.end();
  };
  const sendError = (status: number, message: string) => {
    console.error(`[Web Scraping Error] Status ${status}: ${message}`);
    res.write(JSON.stringify({ type: "error", message }) + "\n");
    res.end();
  };

  try {
    const { token, url, deep } = req.body;
    if (!token) return sendError(401, "No authentication token provided");
    if (!url) return sendError(400, "No URL provided");
    
    sendProgress(5, "Verifying authentication...", "Verifying authorization token");
    const decodedToken = await verifyAuthToken(token);
    if (!decodedToken) {
      return sendError(401, "Invalid authentication token or failed to verify");
    }
    const userEmail = decodedToken.email ? decodedToken.email.toLowerCase() : "";
    const isAdmin = await isUserAdmin(userEmail);
    if (!isAdmin) {
      return sendError(403, "Forbidden: Admin access required.");
    }

    let normalizedUrl = url.trim();
    if (!/^https?:\/\//i.test(normalizedUrl)) {
      normalizedUrl = "https://" + normalizedUrl;
    }

    const validatedInitial = await validatePublicScraperUrl(normalizedUrl);
    if (!validatedInitial) {
      return sendError(400, "Invalid or restricted URL. Only public http/https websites are allowed.");
    }
    normalizedUrl = validatedInitial.toString();
    const baseHost = validatedInitial.hostname.replace(/^www\./, "");

    const isDeep = deep === true;
    const maxPages = isDeep ? 15 : 1;

    const visited = new Set<string>();
    const queue: string[] = [normalizedUrl];
    const allExtracted: { sourceUrl: string; text: string }[] = [];

    sendProgress(10, `Starting crawl of ${normalizedUrl}...`, isDeep ? "Deep crawl enabled. Finding same-site subpages..." : "Single-page mode.");

    while (queue.length > 0 && visited.size < maxPages) {
      const currentUrl = queue.shift()!;
      const normCheck = currentUrl.endsWith("/") ? currentUrl.slice(0, -1) : currentUrl;
      
      if (visited.has(normCheck)) continue;
      visited.add(normCheck);

      const pageNum = visited.size;
      const progressPercent = Math.min(35, 10 + Math.round((pageNum / maxPages) * 25));
      sendProgress(
        progressPercent,
        `Crawling page ${pageNum} of ${maxPages}...`,
        `Scraping content from: ${currentUrl}`
      );

      try {
        let targetUrl = await validatePublicScraperUrl(currentUrl);
        if (!targetUrl) {
          console.warn(`Skipping disallowed URL: ${currentUrl}`);
          continue;
        }

        let fetchResponse: Response | null = null;
        for (let hops = 0; hops <= SCRAPER_MAX_REDIRECTS; hops++) {
          fetchResponse = await fetch(targetUrl.toString(), {
            headers: {
              "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AuroConnectCrawler/1.0"
            },
            redirect: "manual",
            signal: AbortSignal.timeout(8000)
          });

          if (fetchResponse.status >= 300 && fetchResponse.status < 400) {
            const loc = fetchResponse.headers.get("location");
            if (!loc || hops === SCRAPER_MAX_REDIRECTS) {
              fetchResponse = null;
              break;
            }
            const nextRaw = new URL(loc, targetUrl).toString();
            const safeNext = await validatePublicScraperUrl(nextRaw);
            if (!safeNext) {
              console.warn(`Blocked redirect to disallowed target: ${nextRaw}`);
              fetchResponse = null;
              break;
            }
            targetUrl = safeNext;
            continue;
          }
          break;
        }

        if (!fetchResponse || !fetchResponse.ok) {
          console.warn(`Failed to fetch ${currentUrl}: ${fetchResponse ? fetchResponse.statusText : "blocked redirect"}`);
          continue;
        }

        const contentType = fetchResponse.headers.get("content-type") || "";
        if (!contentType.includes("text/html") && !contentType.includes("application/xhtml+xml")) {
          console.log(`Skipping non-HTML resource: ${currentUrl} (${contentType})`);
          continue;
        }

        const declaredLen = parseInt(fetchResponse.headers.get("content-length") || "0", 10);
        if (Number.isFinite(declaredLen) && declaredLen > SCRAPER_MAX_BYTES) {
          console.warn(`Skipping oversized page (>5 MB): ${currentUrl}`);
          continue;
        }

        let html = "";
        if (fetchResponse.body) {
          const reader = fetchResponse.body.getReader();
          const chunks: Uint8Array[] = [];
          let totalBytes = 0;
          let exceeded = false;
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) {
              totalBytes += value.byteLength;
              if (totalBytes > SCRAPER_MAX_BYTES) {
                exceeded = true;
                await reader.cancel().catch(() => {});
                break;
              }
              chunks.push(value);
            }
          }
          if (exceeded) {
            console.warn(`Stopped reading oversized page (>5 MB): ${currentUrl}`);
            continue;
          }
          html = Buffer.concat(chunks, totalBytes).toString("utf8");
        } else {
          html = (await fetchResponse.text()).slice(0, SCRAPER_MAX_BYTES);
        }
        const $ = cheerio.load(html);
        
        $("script, style, nav, footer, header, iframe, noscript").remove();
        const extractedText = $("body").text().replace(/\s+/g, " ").trim();
        
        if (extractedText) {
          allExtracted.push({ sourceUrl: currentUrl, text: extractedText });
          console.log(`Successfully scraped: ${currentUrl} (${extractedText.length} chars)`);
        }

        if (isDeep && visited.size < maxPages) {
          const foundLinks = extractSameSiteLinks(html, currentUrl, baseHost);
          let newLinksCount = 0;
          for (const link of foundLinks) {
            const lCheck = link.endsWith("/") ? link.slice(0, -1) : link;
            if (!visited.has(lCheck) && !queue.includes(link) && isHtmlFriendly(link)) {
              queue.push(link);
              newLinksCount++;
            }
          }
        }
      } catch (err: any) {
        console.error(`Error crawling ${currentUrl}:`, err);
      }

      await new Promise(r => setTimeout(r, 150));
    }

    if (allExtracted.length === 0) {
      return sendError(400, "Could not extract any visible text from the specified URL or subpages.");
    }

    const totalLength = allExtracted.reduce((acc, curr) => acc + curr.text.length, 0);
    sendProgress(40, "Splitting text into chunks...", `Extracted a total of ${totalLength} characters across ${allExtracted.length} pages.`);

    const chunks: string[] = [];
    for (const page of allExtracted) {
      const pageChunks = splitIntoChunks(page.text, 1000);
      const prefixed = pageChunks.map(c => `[Source Page: ${page.sourceUrl}] ${c}`);
      chunks.push(...prefixed);
    }

    sendProgress(45, `Split complete: ${chunks.length} total chunks generated across all crawled pages.`, "Starting chunk embedding generation...");

    const embeddedChunks = [];
    const batchSize = 15;
    
    for (let i = 0; i < chunks.length; i += batchSize) {
      const batch = chunks.slice(i, i + batchSize);
      const embedPercent = Math.min(85, 45 + Math.round((i / chunks.length) * 40));
      sendProgress(
        embedPercent, 
        `Generating embeddings (chunks ${i + 1}-${Math.min(chunks.length, i + batchSize)} of ${chunks.length})...`, 
        `Requesting embeddings for batch of ${batch.length} chunks`
      );

      try {
        const batchPromises = batch.map(chunk => 
          ai.models.embedContent({
            model: "gemini-embedding-2",
            contents: chunk,
            config: { outputDimensionality: 768 }
          })
        );
        
        const results = await Promise.all(batchPromises);
        await new Promise(r => setTimeout(r, 1000)); // Sleep 1 second to avoid rate limits
        
        for (let j = 0; j < batch.length; j++) {
          const vector = results[j]?.embeddings?.[0]?.values;
          if (vector) {
            embeddedChunks.push({ text: batch[j], embeddingVector: vector });
          }
        }
      } catch (err: any) {
        console.warn(`Batch embedding failed for scraper URL chunk, trying individual fallback:`, err);
        for (let j = 0; j < batch.length; j++) {
          const chunk = batch[j];
          try {
            await new Promise(r => setTimeout(r, 200)); // Sleep 200ms
            const embedRes = await ai.models.embedContent({
              model: "gemini-embedding-2",
              contents: chunk,
              config: { outputDimensionality: 768 }
            });
            const vector = embedRes.embeddings?.[0]?.values;
            if (vector) {
              embeddedChunks.push({ text: chunk, embeddingVector: vector });
            }
          } catch (indivErr: any) {
            console.error(`Scraper individual embedding failed for chunk ${i + j}:`, indivErr);
          }
        }
      }
    }

    if (embeddedChunks.length === 0) {
      return sendError(500, "Failed to generate any embeddings for the webpage content.");
    }

    sendProgress(85, `Writing ${embeddedChunks.length} chunks to knowledge base...`, "Sending chunks to browser for client-side insertion");
    const uploadedBy = decodedToken.email;
    res.write(JSON.stringify({
      type: "knowledge_chunks",
      filename: normalizedUrl, // We keep the base URL so it groups nicely in the admin table
      uploadedBy,
      chunks: embeddedChunks
    }) + "\n");
    res.end();

  } catch (e: any) {
    console.error("add_url_knowledge error:", e);
    return sendError(500, "Internal server error during URL processing: " + (e.message || e));
  }
});

export default router;
