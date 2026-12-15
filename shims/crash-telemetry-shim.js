// Client crash telemetry shim: forwards Emscripten onAbort, WebAssembly.RuntimeError, uncaught errors, and
// webglcontextlost to same-origin POST /api/client-crash (capped at 3 reports/session, ignoring intentional pagehide
// teardown via notsaPageClosing, clamping numbers to schema bounds, and redacting ticket/token secrets).
(() => {
  "use strict";
  if (globalThis.__gtavlcCrashLog) return;
  globalThis.__gtavlcCrashLog = 1;

  let sent = 0;
  let lastKey = "";
  let lastAt = 0;

  const secretRe = /\b(ticket|token)=[^&\s"'\\]+/gi;
  const clean = (s) => String(s || "").replace(secretRe, "$1=[redacted]");
  const isIos = () =>
    /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && (navigator.maxTouchPoints || 0) > 1);
  const clampInt = (v, hi) =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.min(hi, Math.round(v)) : undefined;
  const clampNum = (v, hi) =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.min(hi, Math.round(v * 10) / 10) : undefined;

  const getNick = () => {
    const n = globalThis.notsaLaunch?.nick || globalThis.notsaPlayTicket?.nick;
    if (typeof n === "string" && n) return n;
    try {
      return new URLSearchParams(location.search).get("nick") || "";
    } catch {
      return "";
    }
  };

  const send = (kind, rawMsg, rawStack) => {
    if (sent >= 3 || globalThis.notsaPageClosing) return;
    const msg = clean(rawMsg).trim().slice(0, 400);
    if (!msg || /ResizeObserver loop/i.test(msg)) return;
    const now = performance.now();
    const key = kind + ":" + msg;
    if (key === lastKey && now - lastAt < 5000) return;
    lastKey = key;
    lastAt = now;
    sent++;

    const hud = globalThis.notsaHud;
    const chunkCache = globalThis.notsaChunkCache;
    const payload = {
      kind,
      message: msg,
      pageAgeSec: clampInt(now / 1000, 1e6) ?? 0,
      mobile: typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches,
      ios: isIos(),
    };
    const st = clean(rawStack).trim().slice(0, 1500);
    if (st) payload.stack = st;
    if (typeof globalThis.notsaStage === "string" && globalThis.notsaStage) {
      payload.stage = clean(globalThis.notsaStage).slice(0, 64);
    }
    const frames = clampInt(globalThis.notsaFrames, 1e9);
    if (frames !== undefined) payload.frames = frames;
    const memMax = clampInt(globalThis.notsaMemoryMaxMB, 8192);
    if (memMax !== undefined) payload.memMaxMb = memMax;
    const heapUsed = clampNum(hud?.heapUsedMB, 8192);
    if (heapUsed !== undefined) payload.heapUsedMb = heapUsed;
    const streamMb = clampNum(hud?.streamingMB, 8192);
    if (streamMb !== undefined) payload.streamMb = streamMb;
    const cacheMb = clampNum(
      chunkCache && typeof chunkCache.bytes === "number" ? chunkCache.bytes / 1048576 : undefined,
      8192,
    );
    if (cacheMb !== undefined) payload.chunkCacheMb = cacheMb;
    const nick = getNick();
    if (nick) payload.nick = clean(nick).slice(0, 32);
    const gpu = globalThis.notsaGpuRenderer;
    if (typeof gpu === "string" && gpu) payload.gpu = clean(gpu).slice(0, 120);

    const body = JSON.stringify(payload);
    try {
      if (navigator.sendBeacon && navigator.sendBeacon("/api/client-crash", new Blob([body], { type: "application/json" }))) {
        return;
      }
    } catch {}
    try {
      if (typeof fetch === "function") {
        fetch("/api/client-crash", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body,
          keepalive: true,
        }).catch(() => {});
      }
    } catch {}
  };

  const isWasmErr = (e) => typeof WebAssembly !== "undefined" && e instanceof WebAssembly.RuntimeError;
  const prevAbort = globalThis.notsaSentryAbort;
  globalThis.notsaSentryAbort = (e) => {
    send("engine_abort", e?.message ?? e, e?.stack ?? new Error().stack);
    try {
      prevAbort?.(e);
    } catch {}
  };
  addEventListener("error", (ev) => {
    const err = ev?.error;
    send(isWasmErr(err) ? "wasm_runtime_error" : "window_error", err?.message ?? ev?.message ?? "window error", err?.stack);
  });
  addEventListener("unhandledrejection", (ev) => {
    const r = ev?.reason;
    send(isWasmErr(r) ? "wasm_runtime_error" : "unhandled_rejection", r?.message ?? r ?? "unhandled rejection", r?.stack);
  });
  addEventListener("webglcontextlost", () => send("webgl_context_lost", "WebGL context lost"), true);
})();
