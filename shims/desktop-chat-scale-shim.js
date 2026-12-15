// Desktop SA-MP chat readability & quick-menu breakout scroll shim.
// Upstream sampbridge.js scales desktop UI to 0.8 * 12px (9.6px). This restores readable desktop chat
// scaling (--gh-hud-zoom / --gh-chat-w) and horizontally scrollable quick menus across all game modes,
// while yielding zoom variable ownership if a mode-specific HUD (e.g. GTAVLC HUD v2) takes over.
(() => {
  "use strict";
  if (globalThis.__sampDesktopChatScale) return;
  globalThis.__sampDesktopChatScale = 1;

  const STYLE_ID = "samp-desktop-chat-scale";
  const CSS = `
body:not(.touch) .su-layer > .su-chat {
  left: calc(14px + var(--samp-inset-left, 0px) / var(--gh-hud-zoom, 1));
  top: calc(12px + var(--samp-inset-top, 0px) / var(--gh-hud-zoom, 1));
  width: var(--gh-chat-w, 640px);
  zoom: var(--gh-hud-zoom, 1);
}
body:not(.touch) .su-chat-lines {
  font-size: calc(var(--su-chat-font, 12px) + 1.5px);
  line-height: calc((var(--su-chat-font, 12px) + 1.5px) * 1.38);
  max-height: calc(var(--su-chat-lines, 10) * (var(--su-chat-font, 12px) + 1.5px) * 1.38);
}
body:not(.touch) .su-menu .samp-icon-box { width: 32px; height: 32px; }
body:not(.touch) .su-menu .samp-icon-box svg { width: 18px; height: 18px; }
.su-layer > .su-chat .su-menu.su-menu-open {
  width: max-content;
  max-width: calc((100vw - var(--game-left, 0px) - var(--game-right, 0px) - 28px) / var(--samp-scale, 1));
  pointer-events: auto;
}
body:not(.touch) .su-layer > .su-chat .su-menu.su-menu-open {
  max-width: calc((100vw - 36px) / var(--gh-hud-zoom, 1));
}
.su-layer > .su-chat .su-menu.su-menu-open .su-menu-items {
  min-width: 0;
  flex: 1 1 auto;
  max-width: 100%;
  overflow-x: auto;
  overflow-y: hidden;
  touch-action: pan-x;
  scrollbar-width: none;
  pointer-events: auto;
  padding-bottom: 2px;
}
.su-layer > .su-chat .su-menu.su-menu-open .su-menu-items::-webkit-scrollbar { display: none; }
@media (pointer: coarse) {
  body:not(.touch) .su-layer > .su-chat {
    left: calc(14px + var(--samp-inset-left, 0px) / var(--samp-scale, 1));
    top: calc(12px + var(--samp-inset-top, 0px) / var(--samp-scale, 1));
    width: min(640px, 70%);
    zoom: var(--samp-scale);
  }
  body:not(.touch) .su-layer > .su-chat .su-menu.su-menu-open {
    max-width: calc((100vw - var(--game-left, 0px) - var(--game-right, 0px) - 28px) / var(--samp-scale, 1));
  }
  body:not(.touch) .su-chat-lines {
    font-size: var(--su-chat-font);
    line-height: var(--su-chat-line);
    max-height: calc(var(--su-chat-lines, 10) * var(--su-chat-line));
  }
}
`;

  function ensureStyle() {
    if (typeof document === "undefined" || document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = CSS;
    (document.head || document.documentElement)?.appendChild(style);
  }

  let lastKey = "";
  function syncZoom() {
    const docEl = typeof document !== "undefined" ? document.documentElement : null;
    if (!docEl || !docEl.style) return;
    if (docEl.dataset && docEl.dataset.ghHudZoomOwner === "hud") return;
    const isTouch =
      (typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches) ||
      Boolean(document.body && document.body.classList && document.body.classList.contains("touch"));
    if (isTouch) {
      if (lastKey === "touch") return;
      lastKey = "touch";
      docEl.style.removeProperty("--gh-hud-zoom");
      docEl.style.removeProperty("--gh-chat-w");
      return;
    }
    const w = globalThis.innerWidth || 0;
    const h = globalThis.innerHeight || 0;
    if (!w || !h) return;
    const raw = Math.min(w / 1280, h / 720);
    const z = raw >= 1.08 ? Math.min(3, Math.round(raw * 20) / 20) : 1;
    const chatW = Math.max(300, Math.min(640, Math.round((w * 0.48) / Math.max(0.65, z))));
    const key = `${z}|${chatW}`;
    if (key === lastKey) return;
    lastKey = key;
    docEl.style.setProperty("--gh-hud-zoom", String(z));
    docEl.style.setProperty("--gh-chat-w", `${chatW}px`);
  }

  ensureStyle();
  syncZoom();
  if (typeof addEventListener === "function") {
    addEventListener("resize", syncZoom);
    addEventListener("orientationchange", syncZoom);
  }
  const watchBody = () => {
    ensureStyle();
    syncZoom();
    if (typeof MutationObserver === "function" && document.body) {
      new MutationObserver(syncZoom).observe(document.body, { attributes: true, attributeFilter: ["class"] });
    }
  };
  if (typeof document !== "undefined") {
    if (document.body) watchBody();
    else document.addEventListener("DOMContentLoaded", watchBody, { once: true });
  }
})();
