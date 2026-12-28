const demoVideo = document.getElementById("demo-video");
const demoButtons = [...document.querySelectorAll(".app-btn")];
if (demoVideo && demoButtons.length) {
  const demos = [
    {id: "forms", src: "demos/forms.mp4", poster: "demos/posters/forms.webp?v=1", label: "AuraSolve on Google Forms"},
    {id: "canvas", src: "demos/canvas.mp4", poster: "demos/posters/canvas.webp?v=1", label: "AuraSolve on Canvas"},
    {id: "pearson", src: "demos/pearson.mp4", poster: "demos/posters/pearson.webp?v=1", label: "AuraSolve on Pearson"},
  ];
  let index = 0;
  const show = next => {
    index = (next + demos.length) % demos.length;
    const demo = demos[index];
    demoButtons.forEach(button => {
      const on = button.dataset.demo === demo.id;
      button.classList.toggle("is-on", on);
      button.setAttribute("aria-selected", String(on));
    });
    demoVideo.setAttribute("aria-label", demo.label);
    if (demoVideo.getAttribute("poster") !== demo.poster) demoVideo.poster = demo.poster;
    if (demoVideo.getAttribute("src") !== demo.src) {
      demoVideo.src = demo.src;
      demoVideo.load();
    }
    demoVideo.play().catch(() => {});
  };
  demoButtons.forEach(button => button.addEventListener("click", () => {
    const next = demos.findIndex(demo => demo.id === button.dataset.demo);
    if (next < 0) return;
    demos[next].missing = false;
    show(next);
  }));
  const nextPlayable = from => {
    for (let hop = 1; hop <= demos.length; hop++) {
      const candidate = (from + hop) % demos.length;
      if (!demos[candidate].missing) return candidate;
    }
    return from;
  };
  demoVideo.addEventListener("ended", () => show(nextPlayable(index)));
  demoVideo.addEventListener("error", () => {
    if (demoVideo.error?.code === 1) return;
    demos[index].missing = true;
    const next = nextPlayable(index);
    if (next !== index) show(next);
  });
  // Warm the other clips in the background so tab switches feel instant.
  demos.slice(1).forEach(demo => {
    const warm = document.createElement("link");
    warm.rel = "prefetch";
    warm.as = "video";
    warm.href = demo.src;
    document.head.appendChild(warm);
  });
  show(0);
}

const sections = document.querySelectorAll("main > section:not(.hero)");
if (sections.length && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
  const reveal = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      entry.target.classList.add("is-in");
      reveal.unobserve(entry.target);
    }
  }, {threshold: 0.14, rootMargin: "0px 0px -6% 0px"});
  sections.forEach(section => {
    section.classList.add("rise");
    reveal.observe(section);
  });
}

const logoTrack = document.querySelector(".logo-track");
if (logoTrack) {
  logoTrack.append(...[...logoTrack.children].map(node => {
    const copy = node.cloneNode(true);
    copy.setAttribute("aria-hidden", "true");
    copy.querySelector("img")?.setAttribute("alt", "");
    return copy;
  }));
}

const promoBanner = document.getElementById("promo-banner");
const promoTimer = document.getElementById("promo-timer");
const promoClose = document.getElementById("promo-close");
if (promoBanner) {
  const CLOSED_KEY = "aura_promo_closed";
  const DEADLINE_KEY = "aura_promo_deadline_ms";
  const WINDOW_MS = (5 * 3600 + 47 * 60 + 19) * 1000;
  const closed = (() => {
    try { return sessionStorage.getItem(CLOSED_KEY) === "1"; } catch { return false; }
  })();
  const syncPromoHeight = () => {
    const h = promoBanner.hidden ? 0 : Math.ceil(promoBanner.getBoundingClientRect().height);
    document.documentElement.style.setProperty("--promo-h", `${h}px`);
  };
  if (closed) {
    promoBanner.hidden = true;
    syncPromoHeight();
  } else {
    syncPromoHeight();
    window.addEventListener("resize", syncPromoHeight, {passive: true});
    const readDeadline = () => {
      try {
        const saved = Number(localStorage.getItem(DEADLINE_KEY));
        if (Number.isFinite(saved) && saved > Date.now() + 1000) return saved;
        const fresh = Date.now() + WINDOW_MS;
        localStorage.setItem(DEADLINE_KEY, String(fresh));
        return fresh;
      } catch {
        return Date.now() + WINDOW_MS;
      }
    };
    let deadline = readDeadline();
    const renderTime = () => {
      let left = Math.max(0, Math.floor((deadline - Date.now()) / 1000));
      if (left <= 0) {
        deadline = Date.now() + WINDOW_MS;
        try { localStorage.setItem(DEADLINE_KEY, String(deadline)); } catch {}
        left = Math.floor(WINDOW_MS / 1000);
      }
      const h = String(Math.floor(left / 3600)).padStart(2, "0");
      const m = String(Math.floor((left % 3600) / 60)).padStart(2, "0");
      const s = String(left % 60).padStart(2, "0");
      const formatted = `${h}:${m}:${s}`;
      if (promoTimer) promoTimer.textContent = formatted;
      const modalTimer = document.getElementById("upm-timer");
      if (modalTimer) modalTimer.textContent = formatted;
    };
    renderTime();
    const tick = setInterval(renderTime, 1000);
    if (promoClose) {
      promoClose.addEventListener("click", () => {
        clearInterval(tick);
        promoBanner.hidden = true;
        syncPromoHeight();
        try { sessionStorage.setItem(CLOSED_KEY, "1"); } catch {}
      });
    }
  }
}

const upgradeModal = document.getElementById("upgrade-modal");
if (upgradeModal) {
  const closeBtn = document.getElementById("upm-close");
  const freeLink = document.getElementById("upm-free-link");
  const modalTimer = document.getElementById("upm-timer");
  const DEFAULT_FREE_URL = "https://chromewebstore.google.com/detail/aurasolve/fmmkeamfcjpnmjcbgmmofejajeeogncm";
  const DEADLINE_KEY = "aura_promo_deadline_ms";
  const WINDOW_MS = (5 * 3600 + 47 * 60 + 19) * 1000;
  let modalTick = null;

  const updateModalTimer = () => {
    if (!modalTimer) return;
    let deadline = Date.now() + WINDOW_MS;
    try {
      const saved = Number(localStorage.getItem(DEADLINE_KEY));
      if (Number.isFinite(saved) && saved > Date.now() + 1000) deadline = saved;
      else localStorage.setItem(DEADLINE_KEY, String(deadline));
    } catch {}
    const left = Math.max(0, Math.floor((deadline - Date.now()) / 1000));
    const h = String(Math.floor(left / 3600)).padStart(2, "0");
    const m = String(Math.floor((left % 3600) / 60)).padStart(2, "0");
    const s = String(left % 60).padStart(2, "0");
    modalTimer.textContent = `${h}:${m}:${s}`;
  };

  const openModal = (fallbackHref, openInNewTab) => {
    if (freeLink) {
      freeLink.href = fallbackHref || DEFAULT_FREE_URL;
      if (openInNewTab) {
        freeLink.target = "_blank";
        freeLink.rel = "noopener";
      } else {
        freeLink.removeAttribute("target");
        freeLink.removeAttribute("rel");
      }
    }
    updateModalTimer();
    clearInterval(modalTick);
    modalTick = setInterval(updateModalTimer, 1000);
    upgradeModal.hidden = false;
    document.body.classList.add("upm-open");
    closeBtn?.focus();
  };

  const closeModal = () => {
    upgradeModal.hidden = true;
    document.body.classList.remove("upm-open");
    clearInterval(modalTick);
    modalTick = null;
  };

  closeBtn?.addEventListener("click", closeModal);
  upgradeModal.addEventListener("click", event => {
    if (event.target === upgradeModal) closeModal();
  });
  window.addEventListener("keydown", event => {
    if (event.key === "Escape" && !upgradeModal.hidden) closeModal();
  });
  freeLink?.addEventListener("click", () => {
    closeModal();
  });

  const triggerSelector = '[data-start], .btn-chrome, .promo-link, .cta a[href*="chromewebstore.google.com"]';
  document.addEventListener("click", event => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (document.documentElement.dataset.auraPaid === "1") return;
    const link = event.target instanceof Element && event.target.closest(triggerSelector);
    if (!link || upgradeModal.contains(link)) return;
    const href = link.getAttribute("href") || "";
    if (href === "/account") return;
    event.preventDefault();
    const isExternal = /^https?:\/\//i.test(href);
    openModal(href || DEFAULT_FREE_URL, isExternal);
  });
}
