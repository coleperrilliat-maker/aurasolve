// Landing and comparison pages: swaps the demo poster for its muted clip when
// the visitor presses play, so no video bytes load before the click.
(function () {
  document.querySelectorAll(".page-demo-play[data-demo-video]").forEach(function (button) {
    const figure = button.closest(".page-demo");
    const picture = figure && figure.querySelector("picture");
    const img = picture && picture.querySelector("img");
    if (!img) return;
    button.hidden = false;
    button.addEventListener("click", function () {
      const video = document.createElement("video");
      video.muted = true;
      video.playsInline = true;
      video.controls = true;
      video.setAttribute("muted", "");
      video.setAttribute("playsinline", "");
      video.width = img.width;
      video.height = img.height;
      video.poster = img.currentSrc || img.src;
      video.setAttribute("aria-label", img.alt);
      video.src = button.dataset.demoVideo;
      picture.replaceWith(video);
      button.remove();
      figure.classList.add("is-playing");
      video.focus({preventScroll: true});
      video.play().catch(function () {});
      if (window.gtag) window.gtag("event", "demo_play", {demo: figure.dataset.demo || "", page_path: location.pathname});
    }, {once: true});
  });
})();
