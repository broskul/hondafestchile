(() => {
  const HD = "/assets/sorteo-auto/ej8-hd.mp4";
  const MEDIUM = "/assets/sorteo-auto/ej8-media.mp4";
  const POSTER_URL = "/assets/sorteo-auto/ej8-poster.webp";
  const SEEN_KEY = "hfc-ej8-promo-seen";

  function fastConnection() {
    const link = navigator.connection;
    if (link?.saveData || /2g|3g/.test(link?.effectiveType)) return false;
    if (link?.downlink) return link.downlink >= 8;
    // Safari does not expose NetworkInformation. Reuse an actual same-origin transfer.
    return performance.getEntriesByType("resource").some(({ transferSize, responseStart, responseEnd }) =>
      transferSize > 50000 && responseEnd > responseStart &&
      transferSize * 8 / (responseEnd - responseStart) >= 8000);
  }
  let automaticOpenTimer;

  function hasSeenVideo() {
    try {
      return sessionStorage.getItem(SEEN_KEY) === "1";
    } catch {
      return false;
    }
  }

  function rememberVideo() {
    try {
      sessionStorage.setItem(SEEN_KEY, "1");
    } catch {
      // The video remains available when browser storage is disabled.
    }
  }

  function mountDialog() {
    const dialog = document.createElement("dialog");
    dialog.className = "promo-video-dialog";
    dialog.setAttribute("aria-labelledby", "promoVideoTitle");
    dialog.innerHTML = `
      <div class="promo-video-dialog-inner">
        <button class="promo-video-close" type="button" aria-label="Cerrar video promocional" data-promo-close>×</button>
        <div class="promo-video-stage">
          <video controls playsinline preload="none" poster="${POSTER_URL}" aria-label="Video promocional del Honda Fest Chile"></video>
          <button class="promo-video-start" type="button" data-promo-start hidden>▶ Reproducir con sonido</button>
        </div>
        <div class="promo-video-dialog-footer">
          <div><p>Honda Fest Chile 2026</p><h2 id="promoVideoTitle">Conoce el Honda del sorteo</h2></div>
          <button class="promo-video-sound" type="button" data-promo-sound>Silenciar</button>
        </div>
        <a class="promo-video-buy" href="/pases-especiales#niveles" data-promo-buy>Elegir mi Pase</a>
        <p class="promo-video-error" role="alert" hidden>No se pudo reproducir el video. <a href="${MEDIUM}" target="_blank" rel="noopener noreferrer">Abrir video</a>.</p>
      </div>`;
    document.body.append(dialog);

    const video = dialog.querySelector("video");
    const soundButton = dialog.querySelector("[data-promo-sound]");
    const startButton = dialog.querySelector("[data-promo-start]");
    const errorMessage = dialog.querySelector(".promo-video-error");
    let stallTimer;
    function clearStall() {
      clearTimeout(stallTimer);
    }

    function tryPlay() {
      video.play().catch((error) => {
        if (!dialog.open || error.name === "AbortError") return;
        if (error.name === "NotAllowedError") {
          startButton.hidden = false;
          soundButton.hidden = true;
        }
      });
    }

    function downgrade() {
      clearStall();
      if (!dialog.open || !video.src.endsWith(HD)) return;
      const position = video.currentTime;
      video.src = MEDIUM;
      if (position) video.currentTime = position;
      tryPlay();
    }

    video.addEventListener("waiting", () => {
      if (video.src.endsWith(HD) && !video.paused && !video.seeking) {
        clearStall();
        stallTimer = setTimeout(downgrade, 3200);
      }
    });
    for (const name of ["playing", "pause", "ended", "seeking"]) {
      video.addEventListener(name, clearStall);
    }

    function openDialog() {
      clearTimeout(automaticOpenTimer);
      if (dialog.open || document.querySelector("dialog[open]")) return;
      rememberVideo();
      errorMessage.hidden = true;
      video.muted = false;
      video.volume = 1;
      startButton.hidden = true;
      soundButton.hidden = false;
      soundButton.textContent = "Silenciar";
      video.src = fastConnection() ? HD : MEDIUM;
      video.load();
      dialog.showModal();
      document.body.classList.add("promo-video-open");
      tryPlay();
    }

    dialog.querySelector("[data-promo-close]").addEventListener("click", () => dialog.close());
    dialog.querySelector("[data-promo-buy]").addEventListener("click", (event) => {
      if (!/^\/pases-especiales(?:\.html)?\/?$/.test(window.location.pathname)) return;
      event.preventDefault();
      dialog.close();
      document.body.classList.remove("promo-video-open");
      window.location.hash = "niveles";
      requestAnimationFrame(() => document.querySelector("#niveles")?.scrollIntoView({ block: "start" }));
    });
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) dialog.close();
    });
    dialog.addEventListener("close", () => {
      clearStall();
      video.pause();
      video.removeAttribute("src");
      video.load();
      document.body.classList.remove("promo-video-open");
    });
    video.addEventListener("error", () => {
      if (video.src.endsWith(HD)) downgrade();
      else if (video.src) errorMessage.hidden = false;
    });
    video.addEventListener("play", () => {
      startButton.hidden = true;
      soundButton.hidden = false;
      soundButton.textContent = video.muted ? "Activar sonido" : "Silenciar";
    });
    video.addEventListener("pause", () => {
      if (dialog.open) soundButton.textContent = "Reproducir con sonido";
    });
    startButton.addEventListener("click", () => {
      video.muted = false;
      video.volume = 1;
      tryPlay();
    });
    soundButton.addEventListener("click", () => {
      if (video.paused) {
        video.muted = false;
        video.volume = 1;
        tryPlay();
        return;
      }
      video.muted = !video.muted;
      soundButton.textContent = video.muted ? "Activar sonido" : "Silenciar";
    });

    document.querySelectorAll("[data-promo-video-trigger]").forEach((button) => {
      button.addEventListener("click", openDialog);
    });
    if (!hasSeenVideo() && !location.hash && !location.search && !navigator.connection?.saveData &&
      !matchMedia("(prefers-reduced-motion: reduce)").matches) {
      automaticOpenTimer = setTimeout(() => {
        if (!document.hidden && window.scrollY < 50) openDialog();
      }, 3000);
      for (const name of ["pointerdown", "keydown", "scroll"]) {
        window.addEventListener(name, () => clearTimeout(automaticOpenTimer), { once: true, passive: true });
      }
    }
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mountDialog, { once: true });
  else mountDialog();
})();
