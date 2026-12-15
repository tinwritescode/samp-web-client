// Native Screen Wake Lock (when supported, without spawning a hidden <canvas>/<video> MediaStream pipeline on iOS WebKit)
// + clean WebSocket close (1000) on non-bfcache pagehide so intentional tab close immediately drops parked relay sockets.
(() => {
  "use strict";
  if (globalThis.__gtavlcWakeLock) return;

  let lock = null;
  let pendingLock = null;

  const requestLock = () => {
    if (document.hidden) return Promise.resolve(false);
    if (lock && !lock.released) return Promise.resolve(true);
    if (pendingLock) return pendingLock;
    const wl = navigator.wakeLock;
    if (!wl || typeof wl.request !== "function") return Promise.resolve(false);
    pendingLock = (async () => {
      try {
        const sentinel = await wl.request("screen");
        if (document.hidden) {
          try {
            sentinel.release?.();
          } catch {}
          return false;
        }
        lock = sentinel;
        sentinel.addEventListener?.("release", () => {
          if (lock === sentinel) lock = null;
        });
        return true;
      } catch {
        return false;
      }
    })().finally(() => {
      pendingLock = null;
    });
    return pendingLock;
  };

  const onGesture = () => {
    void requestLock();
  };
  for (const ev of ["pointerdown", "touchstart", "keydown"]) {
    addEventListener(ev, onGesture, { capture: true, passive: true });
  }
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) void requestLock();
  });
  addEventListener("pagehide", (ev) => {
    try {
      lock?.release?.();
    } catch {}
    lock = null;
    if (ev && ev.persisted) return;
    const relays = globalThis.gtavlcRuntimeBridge?.client?.getRelaysMap?.() ?? globalThis.Module?.sampRelays?.map;
    if (relays && typeof relays.forEach === "function") {
      relays.forEach((entry) => {
        try {
          if (entry.worker) entry.worker.postMessage({ type: "close", code: 1000 });
          else entry.ws?.close?.(1000);
        } catch {}
      });
    }
  });

  void requestLock();
  const wakeApi = {
    active: () => Boolean(lock && !lock.released),
    request: requestLock,
    markActive: () => {},
    isIdle: () => false,
    setIdle: () => {},
    idleMs: 0,
  };
  globalThis.__gtavlcWakeLock = wakeApi;
  if (globalThis.gtavlcRuntimeBridge) globalThis.gtavlcRuntimeBridge.wakeLock = wakeApi;
})();
