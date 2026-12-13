/* Google Analytics 4 for aurasolve.io (views, sign-ins). */
(function () {
  const MEASUREMENT_ID = "G-0KX4536S47";
  if (!MEASUREMENT_ID) return;
  if (window.gtag && window.__auraGaLoaded) return;
  window.__auraGaLoaded = true;

  window.dataLayer = window.dataLayer || [];
  function gtag(){ window.dataLayer.push(arguments); }
  window.gtag = gtag;

  const script = document.createElement("script");
  script.async = true;
  script.src = `https://www.googletagmanager.com/gtag/js?id=${MEASUREMENT_ID}`;
  document.head.appendChild(script);

  gtag("js", new Date());
  gtag("config", MEASUREMENT_ID, {
    anonymize_ip: true,
    send_page_view: true,
  });

  // Phones and tablets can't install Chrome extensions; desktop browsers (Chrome or not) return false.
  function cannotInstallExtension(nav) {
    nav = nav || {};
    if (nav.userAgentData && nav.userAgentData.mobile === true) return true;
    const ua = String(nav.userAgent || "");
    if (/Android|iPhone|iPad|iPod|Mobile/i.test(ua)) return true;
    return /Mac/.test(String(nav.platform || "") + " " + ua) && Number(nav.maxTouchPoints) > 1;
  }
  window.auraCannotInstallExtension = cannotInstallExtension;
  const installBlocked = cannotInstallExtension(window.navigator);

  let sheetScript = null;
  function loadInstallSheet() {
    if (sheetScript) return;
    sheetScript = document.createElement("script");
    sheetScript.async = true;
    sheetScript.src = "/mobile-install.js?v=1";
    sheetScript.onerror = function () {
      const pending = window.__auraMobileInstallPending;
      window.__auraMobileInstallPending = null;
      if (pending) window.location.href = pending.link.href;
    };
    document.head.appendChild(sheetScript);
  }
  function openInstallSheet(link, linkLocation) {
    if (window.auraMobileInstall) { window.auraMobileInstall.open(link, linkLocation); return; }
    window.__auraMobileInstallPending = {link: link, location: linkLocation};
    loadInstallSheet();
  }
  if (installBlocked) loadInstallSheet();

  document.addEventListener("click", function (event) {
    const link = event.target instanceof Element && event.target.closest('a[href*="chromewebstore.google.com"]');
    if (!link) return;
    const area = link.closest(".hero, .topbar, .promo-banner, .install-bar, .post-install, .cta, .login-card, footer");
    const linkLocation = link.dataset.linkLocation || (area ? area.className.split(" ")[0] : "page");
    if (installBlocked && !event.defaultPrevented && !link.hasAttribute("data-ami-anyway")) {
      event.preventDefault();
      openInstallSheet(link, linkLocation);
      return;
    }
    gtag("event", "add_to_chrome_click", {
      link_location: linkLocation,
      link_text: link.textContent.trim().slice(0, 60),
      page_path: location.pathname,
    });
  }, true);

  window.auraPosthogIdentify = function (email, props) {
    if (!email || !window.gtag) return;
    const clean = String(email).trim().toLowerCase();
    gtag("set", "user_properties", {
      email_domain: clean.includes("@") ? clean.split("@")[1] : undefined,
      ...(props && typeof props === "object" ? props : {}),
    });
    gtag("config", MEASUREMENT_ID, { user_id: clean });
  };

  window.auraPosthogSignedIn = function (email, method) {
    if (!email || !window.gtag) return;
    const clean = String(email).trim().toLowerCase();
    const how = String(method || "unknown");
    window.auraPosthogIdentify(clean, {
      last_login_method: how,
    });
    gtag("event", "login", {
      method: how,
    });
    gtag("event", "user_signed_in", {
      method: how,
    });
  };
})();
