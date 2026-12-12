/* "Continue on your computer" sheet for Chrome Web Store links on phones and tablets.
   Loaded by analytics.js only on devices that cannot install Chrome extensions. */
(function () {
  if (window.auraMobileInstall) return;
  const INSTALL_URL = "https://aurasolve.io/install";
  const track = (name, params) => { if (window.gtag) window.gtag("event", name, params); };

  let cssReady = null;
  function loadCss() {
    if (cssReady) return cssReady;
    cssReady = new Promise(resolve => {
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = "/mobile-install.css?v=1";
      link.onload = () => resolve(true);
      link.onerror = () => resolve(false);
      document.head.appendChild(link);
      setTimeout(() => resolve(false), 4000);
    });
    return cssReady;
  }
  loadCss();

  let root = null;
  let state = null;

  function el(tag, attrs, text) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs || {})) node.setAttribute(key, value);
    if (text) node.textContent = text;
    return node;
  }

  function build() {
    root = el("div", {class: "ami-root", hidden: ""});
    const backdrop = el("div", {class: "ami-backdrop", "data-ami-close": ""});
    const sheet = el("div", {class: "ami-sheet", role: "dialog", "aria-modal": "true", "aria-labelledby": "ami-title", "aria-describedby": "ami-desc", tabindex: "-1"});
    const close = el("button", {type: "button", class: "ami-close", "aria-label": "Close", "data-ami-close": ""}, "\u00d7");
    const title = el("h2", {id: "ami-title", class: "ami-title"}, "Continue on your computer");
    const desc = el("p", {id: "ami-desc", class: "ami-desc"}, "AuraSolve is a Chrome extension. It works in Chrome on a laptop or desktop computer, not on phones or tablets. Send yourself the link to install it there.");
    const url = el("input", {class: "ami-url", type: "text", readonly: "", value: INSTALL_URL, "aria-label": "Install link"});
    const actions = el("div", {class: "ami-actions"});
    const copy = el("button", {type: "button", class: "ami-btn ami-primary", "data-ami-copy": ""}, "Copy link");
    actions.appendChild(copy);
    if (typeof navigator.share === "function") actions.appendChild(el("button", {type: "button", class: "ami-btn", "data-ami-share": ""}, "Share"));
    const status = el("p", {class: "ami-status", role: "status", "aria-live": "polite"});
    const anyway = el("a", {class: "ami-anyway", "data-ami-anyway": "", target: "_blank", rel: "noopener"}, "Open Chrome Web Store anyway");
    sheet.append(close, title, desc, url, actions, status, anyway);
    root.append(backdrop, sheet);
    document.body.appendChild(root);

    root.addEventListener("click", event => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      if (target.closest("[data-ami-close]")) hide();
      else if (target.closest("[data-ami-copy]")) copyLink();
      else if (target.closest("[data-ami-share]")) shareLink();
      else if (target.closest("[data-ami-anyway]")) setTimeout(hide, 0);
    });
    root.addEventListener("keydown", event => {
      if (event.key === "Escape") { event.preventDefault(); hide(); return; }
      if (event.key !== "Tab") return;
      const focusable = [...sheet.querySelectorAll("button, a[href], input")].filter(node => !node.hidden && node.offsetParent !== null);
      if (!focusable.length) return;
      const first = focusable[0], last = focusable[focusable.length - 1];
      if (event.shiftKey && (document.activeElement === first || document.activeElement === sheet)) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    });
  }

  function params() {
    return {page_path: location.pathname, link_location: state ? state.location : "page"};
  }

  function setStatus(text) {
    root.querySelector(".ami-status").textContent = text;
  }

  function legacyCopy() {
    const input = root.querySelector(".ami-url");
    input.focus();
    input.setSelectionRange(0, input.value.length);
    try { return document.execCommand("copy"); } catch { return false; }
  }

  async function copyLink() {
    const button = root.querySelector("[data-ami-copy]");
    let ok = false;
    try {
      if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(INSTALL_URL); ok = true; }
    } catch {}
    if (!ok) ok = legacyCopy();
    track("mobile_install_copy_link", {...params(), copied: ok});
    if (ok) {
      button.textContent = "Copied";
      button.classList.add("ami-done");
      setStatus("Link copied.");
      clearTimeout(copyLink.timer);
      copyLink.timer = setTimeout(() => { button.textContent = "Copy link"; button.classList.remove("ami-done"); }, 2500);
    } else {
      const input = root.querySelector(".ami-url");
      input.focus();
      input.setSelectionRange(0, input.value.length);
      setStatus("Couldn't copy automatically. The link is selected above; copy it from there.");
    }
  }

  async function shareLink() {
    track("mobile_install_share", params());
    try {
      await navigator.share({title: "AuraSolve", text: "Install AuraSolve in Chrome on your computer:", url: INSTALL_URL});
    } catch {}
  }

  function show(link, location) {
    if (!root) build();
    if (state) hide(true);
    state = {link, location, returnFocus: document.activeElement};
    const anyway = root.querySelector("[data-ami-anyway]");
    anyway.href = link.href;
    anyway.dataset.linkLocation = location;
    root.querySelector("[data-ami-copy]").textContent = "Copy link";
    setStatus("");
    track("mobile_install_sheet_open", params());
    loadCss().then(styled => {
      if (!state || !styled) {
        if (state && !styled) { state = null; window.location.href = link.href; }
        return;
      }
      root.hidden = false;
      document.documentElement.classList.add("ami-open");
      requestAnimationFrame(() => {
        root.classList.add("ami-visible");
        root.querySelector(".ami-sheet").focus();
      });
    });
  }

  function hide(silent) {
    if (!root || !state) return;
    const back = state.returnFocus;
    state = null;
    root.classList.remove("ami-visible");
    root.hidden = true;
    document.documentElement.classList.remove("ami-open");
    if (!silent && back && typeof back.focus === "function") back.focus();
  }

  window.auraMobileInstall = {open: show, close: hide};
  const pending = window.__auraMobileInstallPending;
  window.__auraMobileInstallPending = null;
  if (pending) show(pending.link, pending.location);
})();
