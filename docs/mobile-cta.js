/* "Send to my computer" next to Add to Chrome CTAs on phones and tablets.
   Desktop browsers return before touching the page. */
(function () {
  if (window.__auraMobileCta) return;
  window.__auraMobileCta = true;

  const STORE_LINK = 'a[href*="chromewebstore.google.com"]';
  // Same areas analytics.js uses for add_to_chrome_click link_location.
  const AREAS = ".hero, .topbar, .promo-banner, .install-bar, .post-install, .cta, .login-card, footer";
  const HOSTS = ".hero .actions, .cta .actions, .login-card .stack, .post-install, .inline-cta, .install-bar-inner";
  const HELPER = "Chrome extensions install on a computer.";
  const COPIED = "Link copied - open it on your computer";
  const LABEL = "Send to my computer";

  function fallbackDetect(nav) {
    const ua = String(nav.userAgent || "");
    if (/Android|iPhone|iPad|iPod/i.test(ua)) return true;
    return /Mac/.test(String(nav.platform || "") + " " + ua) && Number(nav.maxTouchPoints) > 1;
  }

  function isMobile(win) {
    const coarse = typeof win.matchMedia === "function" && win.matchMedia("(pointer: coarse)").matches;
    if (!coarse) return false;
    const detect = typeof win.auraCannotInstallExtension === "function" ? win.auraCannotInstallExtension : fallbackDetect;
    return detect(win.navigator || {});
  }

  function linkLocation(link) {
    const area = link.closest(AREAS);
    return link.dataset.linkLocation || (area ? area.className.split(" ")[0] : "page");
  }

  function shareUrl() {
    const canonical = document.querySelector('link[rel="canonical"]');
    if (canonical && /^https?:\/\//.test(canonical.href)) return canonical.href;
    return location.origin + location.pathname;
  }

  function track(method, where) {
    if (window.gtag) window.gtag("event", "mobile_save_link", {link_location: where, method: method, page_path: location.pathname});
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; }
    } catch {}
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.className = "mcta-offscreen";
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch {}
    area.remove();
    return ok;
  }

  async function send(button, status, where) {
    const url = shareUrl();
    if (typeof navigator.share === "function") {
      try {
        await navigator.share({title: document.title, url: url});
        track("share", where);
        return;
      } catch (error) {
        if (error && error.name === "AbortError") return;
      }
    }
    if (await copyText(url)) {
      track("copy", where);
      status.textContent = COPIED;
    } else {
      status.textContent = "Copy this link on your computer: " + url;
    }
    clearTimeout(button.__mctaTimer);
    button.__mctaTimer = setTimeout(() => { status.textContent = ""; }, 4000);
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function enhance(link) {
    const host = link.closest(HOSTS);
    if (!host || host.querySelector(".mcta-send")) return;
    const where = linkLocation(link);
    const compact = host.classList.contains("install-bar-inner");
    const button = el("button", "btn btn-ghost mcta-send" + (compact ? " btn-sm" : ""), LABEL);
    button.type = "button";
    const status = el("span", "mcta-status");
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    button.addEventListener("click", () => send(button, status, where));

    if (compact) {
      host.closest(".install-bar").classList.add("mcta-bar");
      link.after(button);
      host.after(status);
      return;
    }
    const block = el("div", "mcta");
    block.append(button, el("p", "mcta-helper", HELPER), status);
    if (host.matches(".actions")) host.after(block);
    else host.appendChild(block);
  }

  function loadCss() {
    return new Promise(resolve => {
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = "/mobile-cta.css?v=1";
      link.onload = () => resolve(true);
      link.onerror = () => resolve(false);
      document.head.appendChild(link);
    });
  }

  function run() {
    if (!isMobile(window)) return;
    const links = [...document.querySelectorAll(STORE_LINK)].filter(link => link.closest(HOSTS));
    if (!links.length) return;
    loadCss().then(styled => {
      if (!styled) return;
      document.documentElement.classList.add("mcta-on");
      links.forEach(enhance);
    });
  }

  window.auraMobileCta = {isMobile: isMobile, linkLocation: linkLocation, AREAS: AREAS, HOSTS: HOSTS};
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", run);
  else run();
})();
