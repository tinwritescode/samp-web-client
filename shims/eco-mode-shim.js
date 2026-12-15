// Standalone OLED Eco Mode ("Treo máy") overlay + globalThis.gtavlcEco controller.
// Blanks 3D WebGL draw calls, suspends OpenAL audio, and clamps engine frame sleep via gtavlcRuntimeBridge
// while keeping the SA-MP network session alive. Yields automatically if a mode HUD already registered gtavlcEco.
(() => {
  "use strict";
  if (globalThis.gtavlcEco || globalThis.__sampEcoShim) return;
  globalThis.__sampEcoShim = 1;

  const STYLE_ID = "samp-eco-mode-style";
  const CSS = `
#gtavlc-eco {
  position: fixed;
  inset: 0;
  z-index: 25;
  background: #000;
  color: #b8b2c4;
  display: none;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 14px;
  padding: max(20px, env(safe-area-inset-top)) max(20px, env(safe-area-inset-right))
           max(20px, env(safe-area-inset-bottom)) max(20px, env(safe-area-inset-left));
  text-align: center;
  font-family: "Be Vietnam Pro", system-ui, -apple-system, sans-serif;
  pointer-events: auto;
  touch-action: manipulation;
  user-select: none;
  -webkit-user-select: none;
}
#gtavlc-eco.on { display: flex; }
#gtavlc-eco .eco-title { font: 700 18px/1.2 "Be Vietnam Pro", system-ui, sans-serif; color: var(--days-flare, #d8b4fe); display: inline-flex; align-items: center; gap: 8px; }
#gtavlc-eco .eco-time { font: 700 14px/1.2 "Be Vietnam Pro", system-ui, sans-serif; color: #e5e0ee; font-variant-numeric: tabular-nums; }
#gtavlc-eco .eco-sub { max-width: 340px; font-size: 12.5px; line-height: 1.45; color: #8a8496; }
#gtavlc-eco .eco-wake { margin-top: 4px; height: 40px; padding: 0 18px; border-radius: 10px; border: 1.5px solid color-mix(in srgb, var(--days-flare, #d8b4fe) 45%, transparent); background: #161124; color: #f3e8ff; font: 700 13px/1 "Be Vietnam Pro", system-ui, sans-serif; cursor: pointer; }
`;

  let eco = false;
  let ecoAt = 0;
  let ecoTimer = 0;
  let ecoEl = null;
  let ecoTime = null;

  function ensureDom() {
    if (typeof document === "undefined") return null;
    if (!document.getElementById(STYLE_ID)) {
      const style = document.createElement("style");
      style.id = STYLE_ID;
      style.textContent = CSS;
      (document.head || document.documentElement)?.appendChild(style);
    }
    if (ecoEl && ecoEl.isConnected) return ecoEl;
    if (!document.body) return null;

    ecoEl = document.getElementById("gtavlc-eco");
    if (ecoEl) {
      ecoTime = ecoEl.querySelector(".eco-time");
      return ecoEl;
    }

    ecoEl = document.createElement("div");
    ecoEl.id = "gtavlc-eco";
    const title = document.createElement("div");
    title.className = "eco-title";
    title.textContent = "Chế độ treo máy";
    ecoTime = document.createElement("div");
    ecoTime.className = "eco-time";
    ecoTime.textContent = "Đã treo: 0 phút";
    const sub = document.createElement("div");
    sub.className = "eco-sub";
    sub.textContent = "Đã tắt vẽ 3D và âm thanh để tiết kiệm pin, giảm nóng máy. Game vẫn giữ kết nối SA-MP.";
    const wake = document.createElement("button");
    wake.type = "button";
    wake.className = "eco-wake";
    wake.textContent = "Chạm để quay lại game";
    ecoEl.append(title, ecoTime, sub, wake);

    ecoEl.onclick = () => {
      if (eco && Date.now() - ecoAt >= 400) setEco(false);
    };
    wake.onclick = (e) => {
      e?.stopPropagation?.();
      setEco(false);
    };
    document.body.appendChild(ecoEl);
    return ecoEl;
  }

  function syncEcoTime() {
    if (!eco || document.hidden || !ecoTime) return;
    const mins = Math.max(0, Math.floor((Date.now() - ecoAt) / 60000));
    ecoTime.textContent = `Đã treo: ${mins} phút`;
  }

  function setEco(next) {
    const on = Boolean(next);
    if (on === eco) return;
    eco = on;
    const node = ensureDom();
    if (node) node.classList.toggle("on", on);
    if (ecoTimer) {
      try {
        clearInterval(ecoTimer);
      } catch {}
      ecoTimer = 0;
    }
    if (on) {
      ecoAt = Date.now();
      if (ecoTime) ecoTime.textContent = "Đã treo: 0 phút";
      ecoTimer = setInterval(syncEcoTime, 15000);
    }
    const bridge = globalThis.gtavlcRuntimeBridge;
    if (bridge?.eco?.setActive) {
      bridge.eco.setActive(on);
    } else {
      globalThis.__gtavlcEco = on;
      if (!on) {
        try {
          globalThis.__gtavlcWakeEcoSleep?.();
        } catch {}
      }
      if (typeof CustomEvent === "function" && typeof document !== "undefined") {
        try {
          document.dispatchEvent(new CustomEvent("gtavlc:eco", { detail: { active: on } }));
        } catch {}
      }
    }
  }

  function registerIfUnclaimed() {
    if (globalThis.gtavlcEco) return;
    const ctrl = {
      active: () => eco,
      set: setEco,
      toggle: () => setEco(!eco),
    };
    globalThis.gtavlcEco = ctrl;
    globalThis.gtavlcRuntimeBridge?.eco?.registerController?.(ctrl);
  }

  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) syncEcoTime();
    });
    if (document.body) registerIfUnclaimed();
    else document.addEventListener("DOMContentLoaded", registerIfUnclaimed, { once: true });
  } else {
    registerIfUnclaimed();
  }
})();
