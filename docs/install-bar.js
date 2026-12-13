/* Sticky Add to Chrome bar for server-rendered content pages (blog, landings, compare, hubs). */
(function () {
  const bar = document.getElementById("install-bar");
  if (!bar) return;

  const KEY = "aura_install_bar_dismissed";
  try {
    if (localStorage.getItem(KEY) === "1") return;
  } catch {}

  const close = document.getElementById("install-bar-close");
  const cta = document.querySelector(".post-cta, section.cta");
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
  let frame = 0;

  const syncPad = (on) => {
    document.body.classList.toggle("has-install-bar", on);
    if (!on) {
      document.documentElement.style.removeProperty("--install-bar-h");
      return;
    }
    const h = Math.ceil(bar.getBoundingClientRect().height);
    document.documentElement.style.setProperty("--install-bar-h", `${h}px`);
  };

  const shouldShow = () => {
    const pastFirstScreen = window.scrollY > Math.min(window.innerHeight * 0.9, 560);
    if (!pastFirstScreen) return false;
    if (!cta) return true;
    const rect = cta.getBoundingClientRect();
    const barH = Math.max(bar.getBoundingClientRect().height, 56);
    return rect.top > window.innerHeight - barH - 12;
  };

  const update = () => {
    const show = shouldShow();
    bar.classList.toggle("is-visible", show);
    bar.setAttribute("aria-hidden", show ? "false" : "true");
    syncPad(show);
  };

  const onScroll = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      update();
    });
  };

  if (close) {
    close.addEventListener("click", () => {
      try { localStorage.setItem(KEY, "1"); } catch {}
      bar.classList.remove("is-visible");
      bar.setAttribute("aria-hidden", "true");
      syncPad(false);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    });
  }

  if (reduceMotion) bar.classList.add("is-reduced-motion");
  window.addEventListener("scroll", onScroll, {passive: true});
  window.addEventListener("resize", onScroll, {passive: true});
  update();
})();
