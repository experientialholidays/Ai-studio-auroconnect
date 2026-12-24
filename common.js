(async function() {
  // Inject Google Font (Inter) for enhanced text clarity & weight matching ChatGPT
  if (!document.getElementById("inter-font-link")) {
    const fontLink = document.createElement("link");
    fontLink.id = "inter-font-link";
    fontLink.rel = "stylesheet";
    fontLink.href = "https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap";
    document.head.appendChild(fontLink);
  }

  // Inject fallback favicon, touch icon, and web app manifest when missing
  if (!document.querySelector("link[rel='icon']")) {
    const favicon = document.createElement("link");
    favicon.rel = "icon";
    favicon.type = "image/png";
    favicon.sizes = "48x48";
    favicon.href = "/favicon-48.png";
    document.head.appendChild(favicon);
  }
  if (!document.querySelector("link[rel='apple-touch-icon']")) {
    const appleIcon = document.createElement("link");
    appleIcon.rel = "apple-touch-icon";
    appleIcon.sizes = "180x180";
    appleIcon.href = "/apple-touch-icon.png";
    document.head.appendChild(appleIcon);
  }
  if (!document.querySelector("link[rel='manifest']")) {
    const manifestLink = document.createElement("link");
    manifestLink.rel = "manifest";
    manifestLink.href = "/manifest.json";
    document.head.appendChild(manifestLink);
  }

  // Inject CSS styles for the common header, typography, dropdown, and footer disclaimer
  const styleEl = document.createElement("style");
  styleEl.textContent = `
    /* Earthy Auroville Global Color Palette & Variables */
    :root { 
        --accent: #C85A32; 
        --bg: #F5F0EB; 
        --surface: #FFFFFF;
        --text: #3D2314;
        --text-secondary: #6E5D4F;
        --border: #E6DDD5;
        --user-msg-bg: #EEF2ED;
        --input-border: #D8CEC4;
        --shadow: rgba(61, 35, 20, 0.08);
    }

    @media (prefers-color-scheme: dark) {
        :root {
            --bg: #1A1715; 
            --surface: #24201D; 
            --text: #F5E8DF; 
            --text-secondary: #C4B5A5; 
            --border: #3A342E;
            --user-msg-bg: #232B25; 
            --accent: #E07A5F; 
            --input-border: #483F37;
            --shadow: rgba(0,0,0,0.4);
        }
    }

    /* Global ChatGPT-Style Crisp Typography & Font Weight Enhancement */
    body {
        font-family: 'Inter', system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif !important;
        -webkit-font-smoothing: antialiased !important;
        -moz-osx-font-smoothing: grayscale !important;
        text-rendering: optimizeLegibility !important;
        letter-spacing: -0.011em !important;
        background-color: var(--bg) !important;
        color: var(--text) !important;
    }

    /* Common Header Styles to ensure identical layout on all pages */
    .header { 
        background: var(--surface) !important; 
        padding: 0.32rem clamp(0.6rem, 2.5vw, 1.25rem) !important; 
        min-height: 0 !important;
        flex-shrink: 0 !important;
        border-bottom: 0.0625rem solid var(--border) !important; 
        display: flex !important; 
        justify-content: space-between !important; 
        align-items: center !important; 
        box-sizing: border-box !important;
        width: 100% !important;
        text-align: left !important;
        position: relative !important;
        z-index: 1000 !important;
    }
    
    .header-title-group {
        display: flex !important;
        flex-direction: column !important;
        gap: 0.1rem !important;
    }

    .header h1, .header .header-brand-title { 
        margin: 0 !important; 
        font-size: clamp(1.16rem, 1.08rem + 0.55vw, 1.4rem) !important; 
        font-weight: 700 !important;
        color: var(--text) !important; 
        line-height: 1.08 !important; 
        font-family: inherit !important;
    }

    .header-logo-link {
        text-decoration: none !important;
        color: inherit !important;
        display: flex !important;
        align-items: center !important;
        gap: 0.45rem !important;
    }

    .header-logo-img {
        width: clamp(28px, 24px + 1vw, 34px) !important;
        height: clamp(28px, 24px + 1vw, 34px) !important;
        border-radius: 50% !important;
        object-fit: cover !important;
        border: 1.5px solid var(--border) !important;
        box-shadow: 0 1px 4px var(--shadow) !important;
        transition: transform 0.2s ease !important;
        cursor: pointer !important;
    }

    .header-logo-link:hover .header-logo-img {
        transform: scale(1.05) !important;
    }

    /* Premium High-Visibility Buy Me a Coffee Button */
    .coffee-btn {
        background: linear-gradient(135deg, #FFDD00 0%, #FFBE00 100%) !important;
        color: #111111 !important;
        padding: 0.3rem 0.78rem !important;
        border-radius: 50px !important;
        text-decoration: none !important;
        font-weight: 700 !important;
        font-size: clamp(0.76rem, 0.72rem + 0.18vw, 0.84rem) !important;
        display: inline-flex !important;
        align-items: center !important;
        gap: 0.32rem !important;
        box-shadow: 0 3px 10px rgba(255, 221, 0, 0.25) !important;
        transition: all 0.2s ease-in-out !important;
        white-space: nowrap !important;
        border: 1px solid rgba(255, 255, 255, 0.3) !important;
        cursor: pointer !important;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif !important;
    }
    .coffee-btn:hover {
        transform: translateY(-1.5px) !important;
        box-shadow: 0 5px 15px rgba(255, 221, 0, 0.45) !important;
        background: linear-gradient(135deg, #FFE53B 0%, #FFBE00 100%) !important;
    }
    .coffee-btn:active {
        transform: translateY(0) !important;
        box-shadow: 0 2px 5px rgba(255, 221, 0, 0.2) !important;
    }

    .coffee-icon {
        display: inline-block !important;
        font-size: clamp(0.9rem, 0.86rem + 0.15vw, 0.98rem) !important;
    }

    .coffee-text {
        display: inline !important;
    }

    /* Responsive adjustments for narrow screens */
    @media (max-width: 520px) {
        .header {
            padding: 0.28rem 0.65rem !important;
        }
        .coffee-btn {
            padding: 0.28rem 0.68rem !important;
            font-size: 0.76rem !important;
        }
    }
    @media (max-width: 440px) {
        .coffee-btn {
            padding: 0 !important;
            width: 30px !important;
            height: 30px !important;
            border-radius: 50% !important;
            display: inline-flex !important;
            align-items: center !important;
            justify-content: center !important;
        }
        .coffee-text {
            display: none !important;
        }
        .coffee-icon {
            font-size: 0.95rem !important;
            margin: 0 !important;
        }
    }

    .dropdown { position: relative; display: inline-block; z-index: 1001; }
    .three-dots { background: none !important; border: none !important; font-size: clamp(1.3rem, 1.22rem + 0.25vw, 1.45rem) !important; line-height: 1 !important; cursor: pointer; color: var(--text); padding: 0 0.35rem !important; }
    .dropdown-content { display: none; position: absolute; right: 0; background-color: var(--surface); min-width: 160px; box-shadow: 0px 10px 25px rgba(0,0,0,0.18); border: 1px solid var(--border); border-radius: 8px; z-index: 99999 !important; padding: 0.5rem 0; }
    .dropdown-content a, .dropdown-content button { color: var(--text); padding: 0.5rem 1rem; text-decoration: none; display: block; background: none; border: none; width: 100%; text-align: left; font-family: inherit; font-size: 0.9rem; cursor: pointer; }
    .dropdown-content a:hover, .dropdown-content button:hover { background-color: var(--bg); }
    .show-menu { display: block; }
    .dropdown-user-info { padding: 0.5rem 1rem; border-bottom: 1px solid var(--border); font-size: 0.8rem; color: var(--text-secondary); word-break: break-all; }
    .disclaimer {
        text-align: center;
        padding: 0.6rem 0.5rem;
        font-size: 0.72rem;
        color: var(--text-secondary);
        font-family: inherit !important;
        border-top: 1px solid var(--border) !important;
        margin-top: auto !important;
        width: 100%;
        box-sizing: border-box;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 0.3rem;
    }
    .disclaimer-note {
        font-size: clamp(0.46rem, 2.32vw, 0.85rem);
        white-space: nowrap;
        overflow: hidden;
        width: 100%;
        max-width: 100%;
        box-sizing: border-box;
        padding: 0 0.25rem;
        text-align: center;
        line-height: 1.25;
        letter-spacing: -0.015em;
    }
    .disclaimer-links {
        display: flex;
        gap: 0.35rem 0.6rem;
        justify-content: center;
        align-items: center;
        flex-wrap: wrap;
        font-size: 0.68rem;
    }
    .disclaimer-links a {
        color: var(--text-secondary);
        text-decoration: underline;
        font-weight: 500;
        font-size: 0.68rem;
        transition: color 0.2s ease;
    }
    .disclaimer-links a:hover {
        color: var(--text);
    }
    .disclaimer-links span {
        font-size: 0.6rem;
        opacity: 0.7;
    }
    @media (max-width: 480px) {
        .disclaimer {
            padding: 0.45rem 0.2rem;
            gap: 0.25rem;
        }
        .disclaimer-note {
            font-size: clamp(0.46rem, 2.32vw, 0.72rem);
            width: 100%;
            padding: 0 0.1rem;
        }
        .disclaimer-links {
            gap: 0.25rem 0.45rem;
            font-size: 0.64rem;
        }
        .disclaimer-links a {
            font-size: 0.62rem;
        }
    }

    /* Shared Auroville-Themed Notification Toasts & Inline Feedback */
    #auro-toast-container {
        position: fixed;
        bottom: 24px;
        left: 50%;
        transform: translateX(-50%);
        z-index: 1000000;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 0.6rem;
        width: min(calc(100vw - 24px), 440px);
        pointer-events: none;
        box-sizing: border-box;
    }
    .auro-toast {
        pointer-events: auto;
        width: 100%;
        box-sizing: border-box;
        display: flex;
        align-items: flex-start;
        gap: 0.72rem;
        background: var(--surface);
        color: var(--text);
        border: 1px solid var(--border);
        border-left: 4px solid var(--accent);
        border-radius: 12px;
        padding: 0.85rem 0.9rem 0.85rem 0.85rem;
        box-shadow: 0 12px 30px var(--shadow), 0 3px 10px rgba(0, 0, 0, 0.08);
        transform: translateY(18px) scale(0.98);
        opacity: 0;
        transition: transform 0.24s ease, opacity 0.24s ease;
        font-family: inherit;
    }
    .auro-toast.auro-toast-visible {
        transform: translateY(0) scale(1);
        opacity: 1;
    }
    .auro-toast.auro-toast-error {
        border-left-color: #b42318;
    }
    .auro-toast.auro-toast-info {
        border-left-color: var(--text-secondary);
    }
    .auro-toast-icon {
        width: 34px;
        height: 34px;
        min-width: 34px;
        border-radius: 50%;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 1.05rem;
        background: var(--bg);
        background: color-mix(in srgb, var(--accent) 14%, var(--bg));
        border: 1px solid var(--border);
        margin-top: 1px;
    }
    .auro-toast-error .auro-toast-icon {
        background: color-mix(in srgb, #b42318 12%, var(--bg));
        color: #b42318;
    }
    .auro-toast-body {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 0.2rem;
    }
    .auro-toast-title {
        font-size: 0.92rem;
        font-weight: 700;
        color: var(--text);
        line-height: 1.3;
    }
    .auro-toast-message {
        font-size: 0.83rem;
        font-weight: 400;
        color: var(--text-secondary);
        line-height: 1.42;
        word-break: break-word;
    }
    .auro-toast-pinner {
        color: var(--accent);
        font-weight: 700;
    }
    .auro-toast-link {
        display: inline-flex;
        align-items: center;
        gap: 0.25rem;
        margin-top: 0.2rem;
        font-size: 0.82rem;
        font-weight: 600;
        color: var(--accent);
        text-decoration: none;
        width: fit-content;
    }
    .auro-toast-link:hover {
        text-decoration: underline;
    }
    .auro-toast-close {
        background: transparent;
        border: none;
        color: var(--text-secondary);
        font-size: 1.15rem;
        line-height: 1;
        padding: 0.15rem 0.25rem;
        cursor: pointer;
        border-radius: 6px;
        flex-shrink: 0;
    }
    .auro-toast-close:hover {
        color: var(--text);
        background: var(--bg);
    }

    .auro-inline-feedback {
        display: flex;
        align-items: flex-start;
        gap: 0.65rem;
        width: 100%;
        box-sizing: border-box;
        background: var(--bg);
        background: color-mix(in srgb, var(--accent) 9%, var(--surface));
        border: 1px solid var(--border);
        border-left: 4px solid var(--accent);
        border-radius: 10px;
        padding: 0.72rem 0.9rem;
        color: var(--text);
        box-shadow: 0 2px 8px var(--shadow);
        font-size: 0.86rem;
        line-height: 1.42;
    }
    .auro-inline-feedback.auro-inline-feedback-error {
        border-left-color: #b42318;
        background: color-mix(in srgb, #b42318 8%, var(--surface));
    }
    .auro-inline-feedback-icon {
        font-size: 1.05rem;
        line-height: 1.2;
        flex-shrink: 0;
        margin-top: 1px;
    }
    .auro-inline-feedback-body {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 0.18rem;
    }
    .auro-inline-feedback-title {
        font-weight: 700;
        color: var(--text);
        font-size: 0.9rem;
    }
    .auro-inline-feedback-text {
        color: var(--text-secondary);
        font-size: 0.84rem;
        word-break: break-word;
    }
    .auro-inline-feedback-pinner {
        color: var(--accent);
        font-weight: 700;
    }
    .auro-inline-feedback-link {
        color: var(--accent);
        font-weight: 600;
        text-decoration: none;
        font-size: 0.83rem;
        margin-top: 0.12rem;
        display: inline-flex;
        align-items: center;
        gap: 0.2rem;
        width: fit-content;
    }
    .auro-inline-feedback-link:hover {
        text-decoration: underline;
    }
    @media (max-width: 480px) {
        #auro-toast-container {
            bottom: 16px;
            width: calc(100vw - 20px);
        }
        .auro-toast {
            padding: 0.78rem 0.8rem;
        }
    }
  `;
  document.head.appendChild(styleEl);

  function escapeHTML(str) {
    if (!str) return "";
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }
  window.escapeHTML = window.escapeHTML || escapeHTML;

  function deriveAuroDisplayName(explicitName, emailStr) {
    const cleanExplicit = String(explicitName || "").trim();
    if (cleanExplicit) return cleanExplicit;
    const cleanEmail = String(emailStr || "").trim();
    if (cleanEmail && cleanEmail.includes("@")) {
      const localPart = cleanEmail.split("@")[0].replace(/[._-]+/g, " ").trim();
      if (localPart) {
        return localPart.replace(/\b\w/g, (c) => c.toUpperCase());
      }
    }
    return "Community Member";
  }
  window.deriveAuroDisplayName = deriveAuroDisplayName;

  function getAuroToastContainer() {
    let container = document.getElementById("auro-toast-container");
    if (!container) {
      container = document.createElement("div");
      container.id = "auro-toast-container";
      container.setAttribute("aria-live", "polite");
      container.setAttribute("aria-atomic", "true");
      document.body.appendChild(container);
    }
    return container;
  }

  function appendPinnerMessage(targetEl, message, pinnerName, pinnerClass) {
    if (message) {
      targetEl.appendChild(document.createTextNode(String(message)));
    }
    if (pinnerName) {
      if (message) targetEl.appendChild(document.createTextNode(" "));
      targetEl.appendChild(document.createTextNode("Pinned by "));
      const strong = document.createElement("strong");
      strong.className = pinnerClass;
      strong.textContent = String(pinnerName);
      targetEl.appendChild(strong);
      targetEl.appendChild(document.createTextNode("."));
    }
  }

  function showAuroToast(optionsOrMessage, legacyType = "success") {
    const opts = (typeof optionsOrMessage === "object" && optionsOrMessage !== null)
      ? optionsOrMessage
      : { message: String(optionsOrMessage || ""), type: legacyType };
    const type = opts.type || "success";
    const isError = type === "error";
    const isInfo = type === "info";
    const isPinned = type === "pinned";
    const defaultIcon = isPinned ? "📌" : (isError ? "⚠️" : (isInfo ? "ℹ️" : "✓"));
    const iconText = opts.icon || defaultIcon;
    const duration = typeof opts.duration === "number"
      ? opts.duration
      : (isPinned || opts.actionHref ? 5500 : 3600);

    const container = getAuroToastContainer();
    // Keep at most 3 simultaneous notifications stacked cleanly
    while (container.children.length >= 3) {
      container.removeChild(container.firstChild);
    }

    const toast = document.createElement("div");
    toast.className = "auro-toast" + (isError ? " auro-toast-error" : (isInfo ? " auro-toast-info" : ""));
    toast.setAttribute("role", isError ? "alert" : "status");

    const iconEl = document.createElement("span");
    iconEl.className = "auro-toast-icon";
    iconEl.setAttribute("aria-hidden", "true");
    iconEl.textContent = iconText;
    toast.appendChild(iconEl);

    const bodyEl = document.createElement("div");
    bodyEl.className = "auro-toast-body";

    if (opts.title) {
      const titleEl = document.createElement("div");
      titleEl.className = "auro-toast-title";
      titleEl.textContent = String(opts.title);
      bodyEl.appendChild(titleEl);
    }

    if (opts.message || opts.pinnerName) {
      const msgEl = document.createElement("div");
      msgEl.className = opts.title ? "auro-toast-message" : "auro-toast-title";
      appendPinnerMessage(msgEl, opts.message || "", opts.pinnerName || "", "auro-toast-pinner");
      bodyEl.appendChild(msgEl);
    }

    if (opts.actionHref && opts.actionText) {
      const linkEl = document.createElement("a");
      linkEl.className = "auro-toast-link";
      linkEl.href = String(opts.actionHref);
      linkEl.textContent = String(opts.actionText);
      bodyEl.appendChild(linkEl);
    }

    toast.appendChild(bodyEl);

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "auro-toast-close";
    closeBtn.setAttribute("aria-label", "Dismiss notification");
    closeBtn.textContent = "×";
    toast.appendChild(closeBtn);

    let removed = false;
    const dismiss = () => {
      if (removed) return;
      removed = true;
      toast.classList.remove("auro-toast-visible");
      setTimeout(() => {
        if (toast.parentNode) toast.parentNode.removeChild(toast);
      }, 240);
    };
    closeBtn.addEventListener("click", dismiss);

    container.appendChild(toast);
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        toast.classList.add("auro-toast-visible");
      });
    });

    if (duration > 0) {
      setTimeout(dismiss, duration);
    }
    return toast;
  }
  window.showAuroToast = showAuroToast;

  function renderAuroInlineFeedback(containerEl, opts = {}) {
    if (!containerEl) return;
    const type = opts.type || "pinned";
    const isError = type === "error";
    const iconText = opts.icon || (isError ? "⚠️" : (type === "pinned" ? "📌" : "✓"));

    containerEl.innerHTML = "";
    containerEl.style.display = "block";

    const card = document.createElement("div");
    card.className = "auro-inline-feedback" + (isError ? " auro-inline-feedback-error" : "");
    card.setAttribute("role", isError ? "alert" : "status");

    const iconEl = document.createElement("span");
    iconEl.className = "auro-inline-feedback-icon";
    iconEl.setAttribute("aria-hidden", "true");
    iconEl.textContent = iconText;
    card.appendChild(iconEl);

    const bodyEl = document.createElement("div");
    bodyEl.className = "auro-inline-feedback-body";

    if (opts.title) {
      const titleEl = document.createElement("div");
      titleEl.className = "auro-inline-feedback-title";
      titleEl.textContent = String(opts.title);
      bodyEl.appendChild(titleEl);
    }

    if (opts.message || opts.pinnerName) {
      const textEl = document.createElement("div");
      textEl.className = "auro-inline-feedback-text";
      appendPinnerMessage(textEl, opts.message || "", opts.pinnerName || "", "auro-inline-feedback-pinner");
      bodyEl.appendChild(textEl);
    }

    if (opts.actionHref && opts.actionText) {
      const linkEl = document.createElement("a");
      linkEl.className = "auro-inline-feedback-link";
      linkEl.href = String(opts.actionHref);
      linkEl.textContent = String(opts.actionText);
      bodyEl.appendChild(linkEl);
    }

    card.appendChild(bodyEl);
    containerEl.appendChild(card);
  }
  window.renderAuroInlineFeedback = renderAuroInlineFeedback;

  function showNoticePinnedNotification(opts = {}) {
    const title = opts.title || "Pinned on Notice Board!";
    const message = opts.message || "Your event has been pinned on the Notice Board.";
    const pinnerName = opts.pinnerName || "";
    const actionHref = opts.actionHref === false ? "" : (opts.actionHref || "/?tab=notice-board");
    const actionText = opts.actionText || "View Notice Board →";
    const payload = {
      type: "pinned",
      icon: "📌",
      title,
      message,
      pinnerName,
      actionHref,
      actionText,
      duration: typeof opts.duration === "number" ? opts.duration : 5800
    };
    if (opts.inlineEl) {
      renderAuroInlineFeedback(opts.inlineEl, payload);
    }
    return showAuroToast(payload);
  }
  window.showNoticePinnedNotification = showNoticePinnedNotification;

  const firebaseConfig = {
    apiKey: "AIzaSyDZ87VkavGphOCIOfD3a-nhOSxI2wcpuMg",
    authDomain: "auro-connect.firebaseapp.com",
    projectId: "auro-connect",
    storageBucket: "auro-connect.firebasestorage.app",
    messagingSenderId: "913005987760",
    appId: "1:913005987760:web:57d4210ef370a817e33875",
    measurementId: "G-S4L4Z530CS"
  };

  let firebaseApp, firebaseAuth, firebaseFirestore, firebaseStorage, authInstance = null, firestoreInstance = null, storageInstance = null;
  let savedLightboxScrollPositions = [];
  try {
    firebaseApp = await import("https://www.gstatic.com/firebasejs/10.14.0/firebase-app.js");
    firebaseAuth = await import("https://www.gstatic.com/firebasejs/10.14.0/firebase-auth.js");
    firebaseFirestore = await import("https://www.gstatic.com/firebasejs/10.14.0/firebase-firestore.js");
    firebaseStorage = await import("https://www.gstatic.com/firebasejs/10.14.0/firebase-storage.js");
    
    const apps = firebaseApp.getApps();
    const app = apps.length > 0 ? apps[0] : firebaseApp.initializeApp(firebaseConfig);
    authInstance = firebaseAuth.getAuth(app);
    firestoreInstance = firebaseFirestore.getFirestore(app);
    storageInstance = firebaseStorage.getStorage(app);
    window._commonFirebaseApp = app;
    window._commonAuthInstance = authInstance;

    window.getAuroAuthToken = async () => {
      try {
        if (authInstance && authInstance.currentUser) {
          return await authInstance.currentUser.getIdToken();
        }
      } catch (_e) {}
      return "";
    };

    window.collectEventMediaUrls = (ev) => {
      const urls = new Set();
      if (!ev || typeof ev !== "object") return [];
      const addVal = (val) => {
        if (Array.isArray(val)) {
          val.forEach(addVal);
        } else if (typeof val === "string" && val.trim()) {
          val.split(",").forEach((part) => {
            const clean = part.trim();
            if (clean && /^https?:\/\//i.test(clean)) urls.add(clean);
          });
        }
      };
      addVal(ev.mediaOriginalUrls);
      addVal(ev.mediaFullUrls);
      addVal(ev.mediaFeedUrls);
      addVal(ev.mediaUrls);
      addVal(ev.posterUrl);
      return Array.from(urls);
    };

    window.deleteAuroStorageUrls = async (urlList) => {
      if (!storageInstance || !firebaseStorage || !Array.isArray(urlList) || urlList.length === 0) return;
      const unique = Array.from(new Set(urlList.filter((u) => typeof u === "string" && u.trim())));
      const tasks = unique.map(async (rawUrl) => {
        try {
          if (!window.AuroImageOptimizer || !window.AuroImageOptimizer.isFirebaseStorageUrl(rawUrl)) return;
          const fileRef = firebaseStorage.ref(storageInstance, rawUrl.trim());
          await firebaseStorage.deleteObject(fileRef);
        } catch (_err) {
          // Ignore missing files or permission errors so event delete/update always completes
        }
      });
      await Promise.allSettled(tasks);
    };

    window.deleteAuroEvent = async (eventId) => {
      if (!authInstance || !authInstance.currentUser || !firestoreInstance || !firebaseFirestore) {
        throw new Error("Please sign in to delete this notice.");
      }
      const evRef = firebaseFirestore.doc(firestoreInstance, "events", eventId);
      let mediaToClean = [];
      try {
        const snap = await firebaseFirestore.getDoc(evRef);
        if (snap && snap.exists()) {
          mediaToClean = window.collectEventMediaUrls(snap.data());
        }
      } catch (_e) {}
      await firebaseFirestore.deleteDoc(evRef);
      if (mediaToClean.length > 0) {
        window.deleteAuroStorageUrls(mediaToClean).catch(() => {});
      }
    };
  } catch (err) {
    console.error("Failed to initialize Firebase Auth in common.js", err);
  }

  function renderHeader(user = null) {
    let headerEl = document.querySelector(".header");
    if (!headerEl) {
      headerEl = document.createElement("div");
      headerEl.className = "header";
      document.body.insertBefore(headerEl, document.body.firstChild);
    }
    
    const pathname = window.location.pathname;
    const isIndex = pathname === "/" || pathname.endsWith("index.html");
    const isAbout = pathname === "/about" || pathname.endsWith("about.html");
    const isSubmit = pathname === "/submit" || pathname.endsWith("submit.html");
    const isDashboard = pathname === "/dashboard" || pathname.endsWith("dashboard.html");
    const isAdmin = pathname === "/admin" || pathname.endsWith("admin.html");
    const isContact = pathname === "/contact" || pathname.endsWith("contact.html");
    const isPrivacy = pathname === "/privacy" || pathname.endsWith("privacy.html");
    const isTerms = pathname === "/terms" || pathname.endsWith("terms.html");
    
    let menuHtml = "";
    if (user) {
      const safeEmail = String(user.email || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
      menuHtml += `<div class="dropdown-user-info">Logged in as:<br><strong>${safeEmail}</strong></div>`;
    }
    
    menuHtml += `
      <a href="#" id="common-menu-new-session" style="${isIndex ? "font-weight: bold;" : ""}">New Session</a>
      <a href="/about" style="${isAbout ? "font-weight: bold;" : ""}">About</a>
      <a href="/submit" id="common-menu-submit-link" style="${isSubmit ? "font-weight: bold;" : ""}">Submit</a>
      <a href="/dashboard" style="${isDashboard ? "font-weight: bold;" : ""}">Dashboard</a>
      <button type="button" id="common-menu-install-btn">Install App</button>
      <a href="https://rzp.io/rzp/AuroConnect" target="_blank">Contribute</a>
      <a href="/contact" style="${isContact ? "font-weight: bold;" : ""}">Contact</a>
    `;
    
    if (user) {
      menuHtml += '<button id="common-menu-auth-btn" style="color: #dc2626 !important; font-weight: 500;">Sign Out</button>';
    } else {
      menuHtml += '<button id="common-menu-auth-btn" style="color: var(--accent) !important; font-weight: 500;">Sign In</button>';
    }
    
    headerEl.innerHTML = `
      <div class="header-title-group">
          <a href="/" class="header-logo-link">
              <img src="https://firebasestorage.googleapis.com/v0/b/auro-connect.firebasestorage.app/o/Auroconnect_logo.png?alt=media&token=6defdb8f-f913-48b2-aa71-c0cccb82d642" onerror="this.onerror=null;this.src='/assets/logo.png';" alt="AuroConnect Logo" class="header-logo-img" />
              <span class="header-brand-title">AuroConnect</span>
          </a>
      </div>
      <div style="display: flex; align-items: center; gap: 0.75rem;">
          <div class="dropdown">
              <button id="common-three-dots" class="three-dots" aria-label="Menu">⋮</button>
              <div id="common-dropdown-content" class="dropdown-content">
                  ${menuHtml}
              </div>
          </div>
      </div>
    `;
    
    let disclaimerEl = document.querySelector(".disclaimer");
    if (!disclaimerEl) {
      disclaimerEl = document.createElement("div");
      disclaimerEl.className = "disclaimer";
      document.body.appendChild(disclaimerEl);
    }
    disclaimerEl.innerHTML = `
      <div class="disclaimer-note">“AuroConnect is not affiliated with the Auroville Foundation or any Auroville unit.”</div>
      <div class="disclaimer-links">
        <a href="/privacy" style="${isPrivacy ? "font-weight: bold;" : ""}">Privacy Policy</a>
        <span>•</span>
        <a href="/terms" style="${isTerms ? "font-weight: bold;" : ""}">Terms & Conditions</a>
        <span>•</span>
        <a href="/contact" style="${isContact ? "font-weight: bold;" : ""}">Contact Us</a>
        <span>•</span>
        <a href="https://rzp.io/rzp/AuroConnect" target="_blank" rel="noopener noreferrer">Contribute</a>
      </div>
    `;
    
    const threeDots = document.getElementById("common-three-dots");
    const dropdownContent = document.getElementById("common-dropdown-content");
    if (threeDots && dropdownContent) {
      threeDots.onclick = function(e) {
        e.stopPropagation();
        dropdownContent.classList.toggle("show-menu");
      };
    }
    
    const logoImg = headerEl.querySelector(".header-logo-img");
    if (logoImg) {
      logoImg.onclick = function(e) {
        e.preventDefault();
        e.stopPropagation();
        openLogoLightbox();
      };
    }
    
    const newSessionBtn = document.getElementById("common-menu-new-session");
    if (newSessionBtn) {
      newSessionBtn.onclick = function(e) {
        e.preventDefault();
        dropdownContent.classList.remove("show-menu");
        if (isIndex) {
          if (typeof window.startNewSession === "function") {
            window.startNewSession();
          } else {
            localStorage.removeItem("auro_session_id");
            window.location.href = "/?new_session=true&t=" + Date.now();
          }
        } else {
          window.location.href = "/?new_session=true&t=" + Date.now();
        }
      };
    }
    
    const submitLink = document.getElementById("common-menu-submit-link");
    if (submitLink) {
      submitLink.onclick = function() {
        dropdownContent.classList.remove("show-menu");
      };
    }

    const authBtn = document.getElementById("common-menu-auth-btn");
    if (authBtn) {
      authBtn.onclick = async function(e) {
        e.preventDefault();
        dropdownContent.classList.remove("show-menu");
        if (user) {
          if (typeof window.signOutUser === "function") {
            window.signOutUser();
          } else if (authInstance) {
            try {
              await firebaseAuth.signOut(authInstance);
              if (isSubmit || isDashboard || isAdmin) {
                location.reload();
              }
            } catch (err) {
              console.error("Sign-out failed:", err);
            }
          }
        } else {
          if (isSubmit || isDashboard || isAdmin) {
            const googleLoginBtn = document.getElementById("google-login");
            if (googleLoginBtn) {
              googleLoginBtn.click();
            } else if (authInstance) {
              await triggerSignIn();
            }
          } else {
            if (authInstance) {
              await triggerSignIn();
            } else {
              window.location.href = "/dashboard";
            }
          }
        }
      };
    }
  }

  async function triggerSignIn() {
    if (!authInstance || !firebaseAuth) return;
    try {
      const provider = new firebaseAuth.GoogleAuthProvider();
      await firebaseAuth.signInWithPopup(authInstance, provider);
      const pathname = window.location.pathname;
      if (pathname !== "/" && !pathname.endsWith("index.html")) {
        location.reload();
      }
    } catch (err) {
      console.error("Direct google sign-in failed:", err);
      alert("Sign in failed: " + err.message);
    }
  }

  function openLogoLightbox() {
    // 1. Capture scroll positions
    savedLightboxScrollPositions = [];
    
    // Capture window scroll
    savedLightboxScrollPositions.push({
      element: window,
      top: window.pageYOffset || document.documentElement.scrollTop || document.body.scrollTop || 0,
      left: window.pageXOffset || document.documentElement.scrollLeft || document.body.scrollLeft || 0
    });
    
    // Capture scroll of all elements with active scrolling
    document.querySelectorAll('#chat-window, .presets-bar, body, html, [style*="overflow"], [class*="scroll"]').forEach(el => {
      savedLightboxScrollPositions.push({
        element: el,
        top: el.scrollTop,
        left: el.scrollLeft
      });
    });

    let overlay = document.getElementById("logo-lightbox-overlay");
    if (!overlay) {
      overlay = document.createElement("div");
      overlay.id = "logo-lightbox-overlay";
      overlay.style.cssText = `
        position: fixed;
        top: 0;
        left: 0;
        width: 100%;
        height: 100%;
        background: rgba(0, 0, 0, 0.85);
        backdrop-filter: blur(10px);
        -webkit-backdrop-filter: blur(10px);
        display: flex;
        flex-direction: column;
        justify-content: center;
        align-items: center;
        z-index: 100000;
        opacity: 0;
        pointer-events: none;
        transition: opacity 0.3s ease;
      `;
      
      const img = document.createElement("img");
      img.id = "logo-lightbox-img";
      img.src = "https://firebasestorage.googleapis.com/v0/b/auro-connect.firebasestorage.app/o/Auroconnect_logo.png?alt=media&token=6defdb8f-f913-48b2-aa71-c0cccb82d642";
      img.style.cssText = `
        max-width: 85vw;
        max-height: 70vh;
        border-radius: 50%;
        border: 4px solid #FFFFFF;
        box-shadow: 0 10px 40px rgba(0, 0, 0, 0.6);
        transform: scale(0.8);
        transition: transform 0.3s cubic-bezier(0.34, 1.56, 0.64, 1);
        cursor: pointer;
      `;
      
      const closeBtn = document.createElement("button");
      closeBtn.innerHTML = "&times;";
      closeBtn.style.cssText = `
        position: absolute;
        top: 20px;
        right: 20px;
        background: none;
        border: none;
        color: #FFFFFF;
        font-size: 2.5rem;
        cursor: pointer;
        opacity: 0.8;
        transition: opacity 0.2s;
        padding: 10px;
        line-height: 1;
      `;
      closeBtn.onmouseenter = () => closeBtn.style.opacity = "1";
      closeBtn.onmouseleave = () => closeBtn.style.opacity = "0.8";

      overlay.appendChild(closeBtn);
      overlay.appendChild(img);
      
      document.body.appendChild(overlay);

      const restoreScrolls = () => {
        if (savedLightboxScrollPositions && savedLightboxScrollPositions.length > 0) {
          savedLightboxScrollPositions.forEach(item => {
            try {
              if (item.element === window) {
                window.scrollTo({
                  top: item.top,
                  left: item.left,
                  behavior: 'auto'
                });
              } else if (item.element) {
                item.element.scrollTop = item.top;
                item.element.scrollLeft = item.left;
              }
            } catch (err) {
              console.warn("Failed to restore scroll position:", err);
            }
          });
        }
      };

      const closeLightbox = (shouldGoBack = true) => {
        overlay.style.opacity = "0";
        overlay.style.pointerEvents = "none";
        img.style.transform = "scale(0.8)";
        
        if (shouldGoBack && history.state && history.state.lightbox === "logo") {
          history.back();
        }

        // Restore scrolls immediately and across multiple ticks to override async browser popstate scroll jumps
        restoreScrolls();
        setTimeout(restoreScrolls, 0);
        setTimeout(restoreScrolls, 10);
        setTimeout(restoreScrolls, 30);
        setTimeout(restoreScrolls, 50);
        setTimeout(restoreScrolls, 100);
      };

      overlay.onclick = () => closeLightbox(true);
      closeBtn.onclick = () => closeLightbox(true);
      img.onclick = (e) => e.stopPropagation();

      window.addEventListener("popstate", (e) => {
        if (overlay.style.opacity === "1") {
          closeLightbox(false);
          restoreScrolls();
          setTimeout(restoreScrolls, 0);
          setTimeout(restoreScrolls, 20);
        }
      });
    }

    overlay.style.display = "flex";
    overlay.style.pointerEvents = "auto";
    
    try {
      history.pushState({ lightbox: "logo" }, "");
    } catch (e) {
      console.warn("Could not push state to history:", e);
    }
    
    setTimeout(() => {
      overlay.style.opacity = "1";
      const img = document.getElementById("logo-lightbox-img");
      if (img) img.style.transform = "scale(1)";
    }, 10);
  }

  window.addEventListener("click", function(e) {
    const dropdownContent = document.getElementById("common-dropdown-content");
    if (dropdownContent && dropdownContent.classList.contains("show-menu")) {
      if (!e.target.matches(".three-dots") && !e.target.closest(".dropdown-content")) {
        dropdownContent.classList.remove("show-menu");
      }
    }
  });

  renderHeader(null);
  
  if (authInstance && firebaseAuth) {
    firebaseAuth.onAuthStateChanged(authInstance, async (user) => {
      window._commonUserIsBlocked = false;
      window._commonCurrentUser = user || null;
      if (user && user.email) {
        try {
          const idToken = typeof user.getIdToken === "function" ? await user.getIdToken() : "";
          const res = await fetch(`/api/check_blocked?email=${encodeURIComponent(user.email.trim().toLowerCase())}`, {
            headers: idToken ? { Authorization: "Bearer " + idToken } : {}
          });
          const data = res.ok ? await res.json() : null;
          if (data && data.isBlocked) {
            window._commonUserIsBlocked = true;
          }
        } catch (_e) {}
      }
      renderHeader(user);
      window.dispatchEvent(new CustomEvent("auro-auth-changed", {
        detail: { user: user || null }
      }));
    });
  }

  // Reusable client-side image optimizer (feed 720px + full 1600px WebP variants)
  window.AuroImageOptimizer = {
    FEED_MAX_WIDTH: 720,
    FEED_MAX_HEIGHT: 1600,
    FEED_QUALITY: 0.80,
    FULL_MAX_WIDTH: 1600,
    FULL_MAX_HEIGHT: 2600,
    FULL_QUALITY: 0.85,
    CACHE_CONTROL: "public, max-age=3888000, immutable",

    formatBytes(bytes) {
      const n = Number(bytes) || 0;
      if (n <= 0) return "0 B";
      if (n < 1024) return `${n} B`;
      if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
      return `${(n / (1024 * 1024)).toFixed(2)} MB`;
    },

    isFirebaseStorageUrl(url) {
      if (!url || typeof url !== "string") return false;
      try {
        const parsed = new URL(url.trim());
        const host = parsed.hostname.toLowerCase();
        return (
          host === "firebasestorage.googleapis.com" ||
          host === "storage.googleapis.com" ||
          host.endsWith(".firebasestorage.app")
        );
      } catch (_e) {
        return false;
      }
    },

    isPdfUrl(url) {
      if (!url || typeof url !== "string") return false;
      const clean = url.split("?")[0].split("#")[0].toLowerCase();
      return clean.endsWith(".pdf") || clean.includes("%2f") && clean.endsWith(".pdf");
    },

    isGifUrl(url) {
      if (!url || typeof url !== "string") return false;
      const clean = url.split("?")[0].split("#")[0].toLowerCase();
      return clean.endsWith(".gif");
    },

    isConvertibleImageUrl(url) {
      if (!url || typeof url !== "string") return false;
      const trimmed = url.trim();
      if (!/^https?:\/\//i.test(trimmed)) return false;
      if (this.isPdfUrl(trimmed) || this.isGifUrl(trimmed)) return false;
      if (/\.(svg|mp4|mov|webm|doc|docx|xls|xlsx|txt|zip)(\?|#|$)/i.test(trimmed)) return false;
      return true;
    },

    async fetchImageBlob(url, authToken) {
      // Try direct browser fetch first; fall back to admin media proxy if CORS blocks it
      let directErr = null;
      try {
        const directRes = await fetch(url, { mode: "cors", credentials: "omit" });
        if (directRes.ok) {
          const blob = await directRes.blob();
          return { blob, via: "direct" };
        }
        directErr = new Error(`Direct fetch HTTP ${directRes.status}`);
      } catch (e) {
        directErr = e;
      }

      if (!authToken) {
        throw directErr || new Error("Could not fetch image");
      }

      const proxyRes = await fetch(`/api/admin/media-proxy?url=${encodeURIComponent(url)}`, {
        headers: { Authorization: "Bearer " + authToken }
      });
      if (!proxyRes.ok) {
        let msg = `Proxy HTTP ${proxyRes.status}`;
        try {
          const t = await proxyRes.text();
          if (t) msg = t.slice(0, 140);
        } catch (_e) {}
        throw new Error(msg);
      }
      const blob = await proxyRes.blob();
      return { blob, via: "proxy" };
    },

    async _decodeImage(blob) {
      if (typeof createImageBitmap === "function") {
        try {
          const bitmap = await createImageBitmap(blob, { imageOrientation: "from-image" });
          return {
            source: bitmap,
            width: bitmap.width,
            height: bitmap.height,
            cleanup: () => { try { bitmap.close(); } catch (_e) {} }
          };
        } catch (_e) {}
      }
      return await new Promise((resolve, reject) => {
        const objUrl = URL.createObjectURL(blob);
        const img = new Image();
        img.onload = () => {
          resolve({
            source: img,
            width: img.naturalWidth || img.width,
            height: img.naturalHeight || img.height,
            cleanup: () => { try { URL.revokeObjectURL(objUrl); } catch (_e) {} }
          });
        };
        img.onerror = () => {
          try { URL.revokeObjectURL(objUrl); } catch (_e) {}
          reject(new Error("Could not decode image"));
        };
        img.src = objUrl;
      });
    },

    _computeTargetDims(srcW, srcH, maxW, maxH) {
      let scale = 1;
      if (srcW > maxW) scale = Math.min(scale, maxW / srcW);
      if (srcH > maxH) scale = Math.min(scale, maxH / srcH);
      return {
        width: Math.max(1, Math.round(srcW * scale)),
        height: Math.max(1, Math.round(srcH * scale))
      };
    },

    _canvasToBlob(canvas, mime, quality) {
      return new Promise((resolve) => {
        canvas.toBlob((blob) => resolve(blob), mime, quality);
      });
    },

    async _renderVariant(decoded, maxW, maxH, quality) {
      const target = this._computeTargetDims(decoded.width, decoded.height, maxW, maxH);
      const canvas = document.createElement("canvas");
      canvas.width = target.width;
      canvas.height = target.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas context unavailable");
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(decoded.source, 0, 0, target.width, target.height);

      // Prefer WebP (preserves transparency & best compression); fallback to JPEG
      let blob = await this._canvasToBlob(canvas, "image/webp", quality);
      let ext = "webp";
      let type = "image/webp";

      if (!blob || blob.type !== "image/webp") {
        const jpegCanvas = document.createElement("canvas");
        jpegCanvas.width = target.width;
        jpegCanvas.height = target.height;
        const jctx = jpegCanvas.getContext("2d");
        jctx.fillStyle = "#ffffff";
        jctx.fillRect(0, 0, target.width, target.height);
        jctx.imageSmoothingEnabled = true;
        jctx.imageSmoothingQuality = "high";
        jctx.drawImage(decoded.source, 0, 0, target.width, target.height);
        blob = await this._canvasToBlob(jpegCanvas, "image/jpeg", quality);
        ext = "jpg";
        type = "image/jpeg";
      }

      if (!blob) throw new Error("Image encoding failed");
      return {
        blob,
        meta: {
          width: target.width,
          height: target.height,
          size: blob.size,
          type,
          ext
        }
      };
    },

    async generateVariants(blob) {
      const mime = (blob && blob.type ? blob.type : "").toLowerCase();
      if (mime === "application/pdf") {
        return { skipped: true, reason: "PDF document" };
      }
      if (mime === "image/gif") {
        return { skipped: true, reason: "Animated GIF kept untouched" };
      }
      if (mime && !mime.startsWith("image/") && mime !== "application/octet-stream") {
        return { skipped: true, reason: `Unsupported file type (${mime})` };
      }

      const decoded = await this._decodeImage(blob);
      try {
        const originalMeta = {
          width: decoded.width,
          height: decoded.height,
          size: blob.size,
          type: mime || "image/unknown"
        };
        const feed = await this._renderVariant(
          decoded,
          this.FEED_MAX_WIDTH,
          this.FEED_MAX_HEIGHT,
          this.FEED_QUALITY
        );
        const full = await this._renderVariant(
          decoded,
          this.FULL_MAX_WIDTH,
          this.FULL_MAX_HEIGHT,
          this.FULL_QUALITY
        );
        return {
          skipped: false,
          originalMeta,
          feedBlob: feed.blob,
          feedMeta: feed.meta,
          fullBlob: full.blob,
          fullMeta: full.meta
        };
      } finally {
        decoded.cleanup();
      }
    },

    async uploadThreeVersions(fileOrBlob, storageApi, opts = {}) {
      const { storage, storageRef, uploadBytes, getDownloadURL } = storageApi;
      const uploadedBy = String(opts.uploadedBy || "anonymous").trim().toLowerCase();
      const rawName = String(opts.baseName || (fileOrBlob && fileOrBlob.name) || "media");
      const lastDot = rawName.lastIndexOf(".");
      const origExt = (lastDot > 0 ? rawName.slice(lastDot + 1) : "").toLowerCase().replace(/[^a-z0-9]/g, "") || (fileOrBlob.type && fileOrBlob.type.includes("png") ? "png" : fileOrBlob.type && fileOrBlob.type.includes("pdf") ? "pdf" : fileOrBlob.type && fileOrBlob.type.includes("webp") ? "webp" : "jpg");
      const safeStem = (lastDot > 0 ? rawName.slice(0, lastDot) : rawName).toLowerCase().replace(/[^a-z0-9_-]/g, "_").slice(0, 36) || "media";
      const ts = Date.now();
      const rand = Math.random().toString(36).slice(2, 8);
      const mime = (fileOrBlob && fileOrBlob.type ? fileOrBlob.type : "").toLowerCase();

      const baseMeta = {
        contentType: fileOrBlob.type || (origExt === "pdf" ? "application/pdf" : "image/jpeg"),
        cacheControl: this.CACHE_CONTROL,
        customMetadata: {
          uploadedBy,
          variant: "original",
          ...(opts.eventId ? { eventId: String(opts.eventId) } : {})
        }
      };

      const originalRef = storageRef(storage, `event-media/${ts}_${safeStem}_${rand}.${origExt}`);
      const originalUploadPromise = uploadBytes(originalRef, fileOrBlob, baseMeta).then((res) => getDownloadURL(res.ref));

      // Skip generating resized copies for PDFs, GIFs, or non-image files
      if (mime === "application/pdf" || origExt === "pdf" || mime === "image/gif" || origExt === "gif" || (mime && !mime.startsWith("image/") && mime !== "application/octet-stream")) {
        const originalUrl = await originalUploadPromise;
        return {
          originalUrl,
          fullUrl: "",
          feedUrl: "",
          dimensions: { width: 0, height: 0, originalSize: fileOrBlob.size || 0, fullSize: 0, feedSize: 0 }
        };
      }

      let variants = null;
      try {
        variants = await this.generateVariants(fileOrBlob);
      } catch (_e) {
        variants = { skipped: true };
      }

      if (!variants || variants.skipped) {
        const originalUrl = await originalUploadPromise;
        return {
          originalUrl,
          fullUrl: "",
          feedUrl: "",
          dimensions: { width: 0, height: 0, originalSize: fileOrBlob.size || 0, fullSize: 0, feedSize: 0 }
        };
      }

      const fullRef = storageRef(storage, `event-media/${ts}_${safeStem}_full_${rand}.${variants.fullMeta.ext}`);
      const feedRef = storageRef(storage, `event-media/${ts}_${safeStem}_feed_${rand}.${variants.feedMeta.ext}`);

      const [originalUrl, fullUrl, feedUrl] = await Promise.all([
        originalUploadPromise,
        uploadBytes(fullRef, variants.fullBlob, {
          contentType: variants.fullMeta.type,
          cacheControl: this.CACHE_CONTROL,
          customMetadata: {
            uploadedBy,
            variant: "full",
            ...(opts.eventId ? { eventId: String(opts.eventId) } : {})
          }
        }).then((res) => getDownloadURL(res.ref)),
        uploadBytes(feedRef, variants.feedBlob, {
          contentType: variants.feedMeta.type,
          cacheControl: this.CACHE_CONTROL,
          customMetadata: {
            uploadedBy,
            variant: "feed",
            ...(opts.eventId ? { eventId: String(opts.eventId) } : {})
          }
        }).then((res) => getDownloadURL(res.ref))
      ]);

      return {
        originalUrl,
        fullUrl,
        feedUrl,
        dimensions: {
          width: variants.originalMeta.width,
          height: variants.originalMeta.height,
          originalWidth: variants.originalMeta.width,
          originalHeight: variants.originalMeta.height,
          originalSize: variants.originalMeta.size,
          fullWidth: variants.fullMeta.width,
          fullHeight: variants.fullMeta.height,
          fullSize: variants.fullMeta.size,
          feedWidth: variants.feedMeta.width,
          feedHeight: variants.feedMeta.height,
          feedSize: variants.feedMeta.size
        }
      };
    },

    AVATAR_MAX_SIZE: 400,
    AVATAR_QUALITY: 0.82,

    async generateAvatarVariant(fileOrBlob, maxSize, quality) {
      const targetMax = Math.max(64, Number(maxSize) || this.AVATAR_MAX_SIZE);
      const q = Number.isFinite(quality) ? quality : this.AVATAR_QUALITY;
      const mime = (fileOrBlob && fileOrBlob.type ? fileOrBlob.type : "").toLowerCase();
      if (mime === "application/pdf") {
        throw new Error("Please select an image file (JPG, PNG, or WebP), not a PDF.");
      }
      if (mime && !mime.startsWith("image/") && mime !== "application/octet-stream") {
        throw new Error(`Unsupported file type (${mime}). Please select an image.`);
      }

      const decoded = await this._decodeImage(fileOrBlob);
      try {
        const srcW = decoded.width;
        const srcH = decoded.height;
        if (!srcW || !srcH) {
          throw new Error("Could not read image dimensions.");
        }
        // Center-crop to a square and cap at targetMax (similar to compact feed poster sizing)
        const cropSide = Math.min(srcW, srcH);
        const sx = Math.floor((srcW - cropSide) / 2);
        const sy = Math.floor((srcH - cropSide) / 2);
        const outSize = Math.max(1, Math.min(cropSide, targetMax));

        const canvas = document.createElement("canvas");
        canvas.width = outSize;
        canvas.height = outSize;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("Canvas context unavailable");
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(decoded.source, sx, sy, cropSide, cropSide, 0, 0, outSize, outSize);

        let blob = await this._canvasToBlob(canvas, "image/webp", q);
        let ext = "webp";
        let type = "image/webp";

        if (!blob || blob.type !== "image/webp") {
          const jpegCanvas = document.createElement("canvas");
          jpegCanvas.width = outSize;
          jpegCanvas.height = outSize;
          const jctx = jpegCanvas.getContext("2d");
          jctx.fillStyle = "#ffffff";
          jctx.fillRect(0, 0, outSize, outSize);
          jctx.imageSmoothingEnabled = true;
          jctx.imageSmoothingQuality = "high";
          jctx.drawImage(decoded.source, sx, sy, cropSide, cropSide, 0, 0, outSize, outSize);
          blob = await this._canvasToBlob(jpegCanvas, "image/jpeg", q);
          ext = "jpg";
          type = "image/jpeg";
        }

        if (!blob) throw new Error("Profile image encoding failed.");
        return {
          blob,
          meta: {
            originalWidth: srcW,
            originalHeight: srcH,
            originalSize: fileOrBlob.size || 0,
            width: outSize,
            height: outSize,
            size: blob.size,
            type,
            ext
          }
        };
      } finally {
        decoded.cleanup();
      }
    },

    async uploadProfileAvatar(fileOrBlob, storageApi, opts = {}) {
      const { storage, storageRef, uploadBytes, getDownloadURL } = storageApi;
      const uploadedBy = String(opts.uploadedBy || "").trim().toLowerCase();
      if (!uploadedBy) {
        throw new Error("Please sign in before uploading a profile photo.");
      }
      const rawName = String(opts.baseName || (fileOrBlob && fileOrBlob.name) || "avatar");
      const lastDot = rawName.lastIndexOf(".");
      const safeStem = (lastDot > 0 ? rawName.slice(0, lastDot) : rawName)
        .toLowerCase()
        .replace(/[^a-z0-9_-]/g, "_")
        .slice(0, 28) || "photo";
      const ts = Date.now();
      const rand = Math.random().toString(36).slice(2, 8);

      const resized = await this.generateAvatarVariant(fileOrBlob, opts.maxSize, opts.quality);
      // Single path segment under event-media/ to satisfy storage.rules match /event-media/{fileName}
      const fileRef = storageRef(storage, `event-media/avatar_${ts}_${safeStem}_${rand}.${resized.meta.ext}`);
      const snap = await uploadBytes(fileRef, resized.blob, {
        contentType: resized.meta.type,
        cacheControl: this.CACHE_CONTROL,
        customMetadata: {
          uploadedBy,
          variant: "avatar"
        }
      });
      const url = await getDownloadURL(snap.ref);
      return { url, meta: resized.meta };
    }
  };
})();

// ============================================================
// AuroConnect PWA Install Prompt & Tracking
// Banner + ⋮ Menu Item + iOS Guide + Escalating Cooldown
// Schedule on dismiss: 7 days -> 14 days -> 30 days -> never
// ============================================================
(function() {
  if (typeof window === "undefined") return;

  const KEY_DISMISS_COUNT = "auro_pwa_dismiss_count";
  const KEY_NEXT_PROMPT = "auro_pwa_next_prompt_at";
  const KEY_REPORTED = "auro_pwa_install_reported";
  const COOLDOWN_DAYS = [7, 14, 30];

  let deferredPrompt = null;
  let bannerEl = null;
  let iosModalEl = null;
  let bannerTimer = null;

  function safeGet(k) {
    try { return localStorage.getItem(k); } catch (_e) { return null; }
  }
  function safeSet(k, v) {
    try { localStorage.setItem(k, v); } catch (_e) {}
  }

  function isStandaloneMode() {
    try {
      return window.matchMedia("(display-mode: standalone)").matches ||
             window.navigator.standalone === true;
    } catch (_e) {
      return false;
    }
  }

  function detectPlatform() {
    const ua = String(navigator.userAgent || "").toLowerCase();
    const isIPadOS = navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
    if (/iphone|ipad|ipod/.test(ua) || isIPadOS) return "ios";
    if (/android/.test(ua)) return "android";
    return "desktop";
  }

  function isIOSDevice() {
    return detectPlatform() === "ios";
  }

  function isIOSSafari() {
    if (!isIOSDevice()) return false;
    const ua = String(navigator.userAgent || "").toLowerCase();
    return /safari/.test(ua) && !/crios|fxios|edgios|opios/.test(ua);
  }

  function isBannerAllowedOnPath() {
    const p = window.location.pathname || "/";
    if (p.startsWith("/admin") || p.startsWith("/dashboard") || p.startsWith("/submit")) {
      return false;
    }
    return true;
  }

  function isDismissSuppressed() {
    const nextVal = safeGet(KEY_NEXT_PROMPT);
    if (nextVal === "never") return true;
    const ts = Number(nextVal || 0);
    return ts > 0 && Date.now() < ts;
  }

  function recordDismiss() {
    const prevCount = parseInt(safeGet(KEY_DISMISS_COUNT) || "0", 10) || 0;
    const nextCount = prevCount + 1;
    safeSet(KEY_DISMISS_COUNT, String(nextCount));
    if (nextCount <= COOLDOWN_DAYS.length) {
      const days = COOLDOWN_DAYS[nextCount - 1];
      safeSet(KEY_NEXT_PROMPT, String(Date.now() + days * 24 * 60 * 60 * 1000));
    } else {
      safeSet(KEY_NEXT_PROMPT, "never");
    }
    hideBanner();
  }

  function reportInstallOnce(source) {
    if (safeGet(KEY_REPORTED) === "1") return;
    safeSet(KEY_REPORTED, "1");
    const platform = detectPlatform();
    try {
      fetch("/api/pwa-install", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ platform, source: source || "standalone" })
      }).catch(() => {});
    } catch (_e) {}
    try {
      if (typeof window.gtag === "function") {
        window.gtag("event", "pwa_install", { platform, source: source || "standalone" });
      }
    } catch (_e) {}
  }

  function ensurePwaStyles() {
    if (document.getElementById("auro-pwa-styles")) return;
    const style = document.createElement("style");
    style.id = "auro-pwa-styles";
    style.textContent = `
      .auro-pwa-banner {
        position: fixed;
        left: 50%;
        top: max(14px, env(safe-area-inset-top, 14px));
        transform: translateX(-50%);
        z-index: 9990;
        width: calc(100% - 24px);
        max-width: 440px;
        display: flex;
        align-items: center;
        gap: 12px;
        padding: 12px 14px;
        border-radius: 14px;
        background: var(--surface, #ffffff);
        color: var(--text, #1f2937);
        border: 1px solid var(--border, #e5e7eb);
        box-shadow: 0 10px 30px rgba(0, 0, 0, 0.16);
        font-family: inherit;
        box-sizing: border-box;
      }
      .auro-pwa-banner img {
        width: 40px;
        height: 40px;
        border-radius: 10px;
        flex-shrink: 0;
        object-fit: cover;
        background: #F5F0EB;
      }
      .auro-pwa-banner-text {
        flex: 1;
        min-width: 0;
      }
      .auro-pwa-banner-title {
        font-size: 0.92rem;
        font-weight: 700;
        line-height: 1.25;
        margin: 0;
      }
      .auro-pwa-banner-sub {
        font-size: 0.78rem;
        color: var(--text-secondary, #6b7280);
        margin: 2px 0 0;
        line-height: 1.3;
      }
      .auro-pwa-banner-actions {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-shrink: 0;
      }
      .auro-pwa-btn-install {
        border: none;
        border-radius: 8px;
        background: var(--accent, #C85A32);
        color: #ffffff;
        font-size: 0.82rem;
        font-weight: 600;
        padding: 8px 12px;
        cursor: pointer;
        font-family: inherit;
        white-space: nowrap;
      }
      .auro-pwa-btn-dismiss {
        border: 1px solid var(--border, #e5e7eb);
        border-radius: 8px;
        background: transparent;
        color: var(--text-secondary, #6b7280);
        font-size: 0.78rem;
        font-weight: 500;
        padding: 7px 9px;
        cursor: pointer;
        font-family: inherit;
        white-space: nowrap;
      }
      .auro-pwa-modal-backdrop {
        position: fixed;
        inset: 0;
        z-index: 9999;
        background: rgba(0, 0, 0, 0.5);
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 16px;
      }
      .auro-pwa-modal {
        width: 100%;
        max-width: 360px;
        border-radius: 16px;
        background: var(--surface, #ffffff);
        color: var(--text, #1f2937);
        border: 1px solid var(--border, #e5e7eb);
        box-shadow: 0 20px 50px rgba(0, 0, 0, 0.25);
        padding: 20px;
        font-family: inherit;
        box-sizing: border-box;
      }
      .auro-pwa-modal h3 {
        margin: 0 0 8px;
        font-size: 1.05rem;
        font-weight: 700;
      }
      .auro-pwa-modal p, .auro-pwa-modal li {
        font-size: 0.88rem;
        line-height: 1.5;
        color: var(--text-secondary, #4b5563);
      }
      .auro-pwa-modal ol {
        margin: 10px 0 16px;
        padding-left: 18px;
      }
      .auro-pwa-modal-close {
        width: 100%;
        border: none;
        border-radius: 10px;
        background: var(--accent, #C85A32);
        color: #ffffff;
        font-size: 0.9rem;
        font-weight: 600;
        padding: 10px 14px;
        cursor: pointer;
        font-family: inherit;
      }
    `;
    document.head.appendChild(style);
  }

  function hideBanner() {
    if (bannerTimer) {
      clearTimeout(bannerTimer);
      bannerTimer = null;
    }
    if (bannerEl && bannerEl.parentNode) {
      bannerEl.parentNode.removeChild(bannerEl);
    }
    bannerEl = null;
  }

  function closeIosGuide() {
    if (iosModalEl && iosModalEl.parentNode) {
      iosModalEl.parentNode.removeChild(iosModalEl);
    }
    iosModalEl = null;
  }

  function openInstallGuide() {
    ensurePwaStyles();
    closeIosGuide();
    const platform = detectPlatform();
    const stepsHtml = platform === "ios"
      ? (isIOSSafari()
        ? `
          <li>Tap the <strong>Share</strong> button in Safari's toolbar.</li>
          <li>Scroll down and tap <strong>Add to Home Screen</strong>.</li>
          <li>Tap <strong>Add</strong> in the top corner.</li>
        `
        : `
          <li>Open <strong>AuroConnect</strong> in <strong>Safari</strong> (iPhone/iPad requires Safari to install web apps).</li>
          <li>Tap the <strong>Share</strong> button in Safari's toolbar.</li>
          <li>Tap <strong>Add to Home Screen</strong>, then <strong>Add</strong>.</li>
        `)
      : platform === "android"
        ? `
          <li>Open this page in <strong>Chrome</strong> (if you are inside another app).</li>
          <li>Tap the browser's <strong>⋮</strong> menu in the top-right corner.</li>
          <li>Tap <strong>Install app</strong> or <strong>Add to Home screen</strong>.</li>
        `
        : `
          <li>In <strong>Chrome</strong> or <strong>Edge</strong>, click the <strong>Install</strong> icon in the address bar (or open the browser menu → <strong>Install AuroConnect</strong>).</li>
          <li>In <strong>Safari</strong> on Mac, click <strong>File → Add to Dock</strong>.</li>
          <li>If you opened this inside an app preview, open the site directly in its own browser tab first.</li>
        `;

    const backdrop = document.createElement("div");
    backdrop.className = "auro-pwa-modal-backdrop";
    backdrop.innerHTML = `
      <div class="auro-pwa-modal" role="dialog" aria-modal="true" aria-labelledby="auro-pwa-guide-title">
        <h3 id="auro-pwa-guide-title">Install AuroConnect</h3>
        <p>Add AuroConnect to your home screen for quick, app-like access:</p>
        <ol>${stepsHtml}</ol>
        <button type="button" class="auro-pwa-modal-close" id="auro-pwa-ios-close">Got it</button>
      </div>
    `;
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) closeIosGuide();
    });
    document.body.appendChild(backdrop);
    const closeBtn = backdrop.querySelector("#auro-pwa-ios-close");
    if (closeBtn) closeBtn.addEventListener("click", closeIosGuide);
    iosModalEl = backdrop;
  }

  async function triggerInstall() {
    const dropdown = document.getElementById("common-dropdown-content");
    if (dropdown) dropdown.classList.remove("show-menu");

    if (deferredPrompt) {
      const promptEvent = deferredPrompt;
      deferredPrompt = null;
      try {
        await promptEvent.prompt();
        const choice = await promptEvent.userChoice;
        if (choice && choice.outcome === "accepted") {
          hideBanner();
          syncMenuButton();
          reportInstallOnce("appinstalled");
        } else {
          recordDismiss();
        }
      } catch (_e) {}
      syncMenuButton();
      return;
    }

    openInstallGuide();
  }

  function syncMenuButton() {
    const btn = document.getElementById("common-menu-install-btn");
    if (!btn) return;
    if (isStandaloneMode()) {
      if (btn.style.display !== "none") btn.style.display = "none";
      return;
    }
    if (btn.style.display !== "block") btn.style.display = "block";
    if (!btn.dataset.pwaBound) {
      btn.dataset.pwaBound = "1";
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        triggerInstall();
      });
    }
  }

  function maybeShowBanner() {
    if (bannerEl) return;
    if (!isBannerAllowedOnPath()) return;
    if (isStandaloneMode() || safeGet(KEY_REPORTED) === "1") return;
    if (isDismissSuppressed()) return;
    const canInstall = Boolean(deferredPrompt) || isIOSSafari();
    if (!canInstall) return;

    if (bannerTimer) clearTimeout(bannerTimer);
    bannerTimer = setTimeout(() => {
      bannerTimer = null;
      if (bannerEl || isStandaloneMode() || isDismissSuppressed() || !document.body) return;
      ensurePwaStyles();
      const el = document.createElement("div");
      el.className = "auro-pwa-banner";
      el.setAttribute("role", "dialog");
      el.setAttribute("aria-label", "Install AuroConnect");
      el.innerHTML = `
        <img src="/logo-maskable-512.png" alt="AuroConnect" />
        <div class="auro-pwa-banner-text">
          <div class="auro-pwa-banner-title">Install AuroConnect</div>
          <div class="auro-pwa-banner-sub">Quick access from your home screen</div>
        </div>
        <div class="auro-pwa-banner-actions">
          <button type="button" class="auro-pwa-btn-dismiss" id="auro-pwa-dismiss-btn">Not now</button>
          <button type="button" class="auro-pwa-btn-install" id="auro-pwa-install-btn">Install</button>
        </div>
      `;
      document.body.appendChild(el);
      bannerEl = el;
      const installBtn = el.querySelector("#auro-pwa-install-btn");
      const dismissBtn = el.querySelector("#auro-pwa-dismiss-btn");
      if (installBtn) installBtn.addEventListener("click", triggerInstall);
      if (dismissBtn) dismissBtn.addEventListener("click", recordDismiss);
    }, 3000);
  }

  // If already running as installed standalone app, report once and never show prompts
  if (isStandaloneMode()) {
    reportInstallOnce("standalone");
    return;
  }

  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredPrompt = e;
    syncMenuButton();
    maybeShowBanner();
  });

  window.addEventListener("appinstalled", () => {
    deferredPrompt = null;
    hideBanner();
    syncMenuButton();
    reportInstallOnce("appinstalled");
  });

  // Re-sync menu button whenever common header re-renders on auth change
  const observer = new MutationObserver(() => {
    syncMenuButton();
  });
  function initObserver() {
    if (document.body) {
      observer.observe(document.body, { childList: true, subtree: true });
    }
    syncMenuButton();
    maybeShowBanner();
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initObserver);
  } else {
    initObserver();
  }
})();


