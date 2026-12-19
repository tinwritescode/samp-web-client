// Client crash telemetry shim: forwards Emscripten onAbort, WebAssembly.RuntimeError, uncaught errors,
// webglcontextlost, and prior-session iOS Jetsam unclean exits to same-origin POST /api/client-crash
// (capped at 3 reports/session, ignoring intentional pagehide teardown via notsaPageClosing, clamping
// numbers to schema bounds, and redacting ticket/token secrets).
(() => {
  "use strict";
  if (globalThis.__gtavlcCrashLog) return;
  globalThis.__gtavlcCrashLog = 1;

  const SESSION_KEY = "gtavlc.session";
  const TRAIL_KEY = "notsa.trail";
  const MAX_PRIOR_AGE_MS = 24 * 60 * 60 * 1000;

  let sent = 0;
  let lastKey = "";
  let lastAt = 0;
  let sessionEnded = false;

  const secretRe = /\b(ticket|token)=[^&\s"'\\]+/gi;
  const clean = (s) => String(s || "").replace(secretRe, "$1=[redacted]");
  const isIos = () =>
    typeof navigator === "object" &&
    navigator !== null &&
    (/iPhone|iPad|iPod/.test(navigator.userAgent || "") ||
      (navigator.platform === "MacIntel" && (navigator.maxTouchPoints || 0) > 1));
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

  const readJson = (key) => {
    try {
      if (typeof localStorage === "undefined") return null;
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  };

  const writeSession = (ended) => {
    try {
      if (typeof localStorage === "undefined") return;
      const hud = globalThis.notsaHud;
      const rec = {
        at: Date.now(),
        ended: Boolean(ended),
        hidden: typeof document !== "undefined" ? Boolean(document.hidden) : false,
        ios: isIos(),
        stage: typeof globalThis.notsaStage === "string" ? clean(globalThis.notsaStage).slice(0, 64) : undefined,
        frames: clampInt(globalThis.notsaFrames, 1e9),
        memMaxMb: clampInt(globalThis.notsaMemoryMaxMB, 8192),
        heapUsedMb: clampNum(hud?.heapUsedMB, 8192),
        streamMb: clampNum(hud?.streamingMB, 8192),
        gpu: typeof globalThis.notsaGpuRenderer === "string" ? clean(globalThis.notsaGpuRenderer).slice(0, 120) : undefined,
      };
      localStorage.setItem(SESSION_KEY, JSON.stringify(rec));
    } catch {}
  };

  const send = (kind, rawMsg, rawStack, overrides) => {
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
      pageAgeSec: clampInt(overrides?.pageAgeSec ?? now / 1000, 1e6) ?? 0,
      mobile: typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches,
      ios: overrides?.ios !== undefined ? Boolean(overrides.ios) : isIos(),
    };
    const st = clean(rawStack).trim().slice(0, 1500);
    if (st) payload.stack = st;
    const stage = overrides?.stage ?? globalThis.notsaStage;
    if (typeof stage === "string" && stage) {
      payload.stage = clean(stage).slice(0, 64);
    }
    const frames = clampInt(overrides?.frames ?? globalThis.notsaFrames, 1e9);
    if (frames !== undefined) payload.frames = frames;
    const memMax = clampInt(overrides?.memMaxMb ?? globalThis.notsaMemoryMaxMB, 8192);
    if (memMax !== undefined) payload.memMaxMb = memMax;
    const heapUsed = clampNum(overrides?.heapUsedMb ?? hud?.heapUsedMB, 8192);
    if (heapUsed !== undefined) payload.heapUsedMb = heapUsed;
    const streamMb = clampNum(overrides?.streamMb ?? hud?.streamingMB, 8192);
    if (streamMb !== undefined) payload.streamMb = streamMb;
    const cacheMb = clampNum(
      overrides?.chunkCacheMb ??
        (chunkCache && typeof chunkCache.bytes === "number" ? chunkCache.bytes / 1048576 : undefined),
      8192,
    );
    if (cacheMb !== undefined) payload.chunkCacheMb = cacheMb;
    const nick = getNick();
    if (nick) payload.nick = clean(nick).slice(0, 32);
    const gpu = overrides?.gpu ?? globalThis.notsaGpuRenderer;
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

  // Detect prior-session iOS Jetsam / silent tab kill before local.html overwrites notsa.trail.
  (() => {
    globalThis.__gtavlcJetsamHandled = 1;
    const prevSession = readJson(SESSION_KEY);
    const prevTrail = readJson(TRAIL_KEY);
    const prev =
      prevSession && typeof prevSession === "object" && prevSession.ended === false
        ? prevSession
        : prevTrail && typeof prevTrail === "object" && prevTrail.ended === false
          ? { at: prevTrail.at, ended: false, ios: isIos() }
          : null;
    if (
      prev &&
      typeof prev.at === "number" &&
      Date.now() - prev.at >= 0 &&
      Date.now() - prev.at <= MAX_PRIOR_AGE_MS &&
      (prev.ios || isIos())
    ) {
      const agoSec = Math.max(0, Math.round((Date.now() - prev.at) / 1000));
      const trailLines =
        prevTrail && !prevTrail.ended && Array.isArray(prevTrail.lines)
          ? prevTrail.lines.slice(-8).map((l) => clean(l).slice(0, 180))
          : [];
      const where = prev.hidden ? "background" : "foreground";
      const msg = `Prior iOS session ended uncleanly (${where}, ${agoSec}s ago, stage=${prev.stage || "?"}, frames=${prev.frames ?? "?"})`;
      const stack = trailLines.length ? trailLines.join("\n") : undefined;
      const report = () => {
        if (!globalThis.notsaPageClosing) {
          send("unclean_exit_jetsam", msg, stack, {
            pageAgeSec: 0,
            ios: true,
            stage: prev.stage,
            frames: prev.frames,
            memMaxMb: prev.memMaxMb,
            heapUsedMb: prev.heapUsedMb,
            streamMb: prev.streamMb,
            gpu: prev.gpu,
          });
        }
      };
      if (typeof setTimeout === "function") setTimeout(report, 1500);
      else report();
    }
    writeSession(false);
    const markEnded = () => {
      if (sessionEnded) return;
      sessionEnded = true;
      writeSession(true);
    };
    if (typeof addEventListener === "function") {
      addEventListener("pagehide", markEnded);
      addEventListener("beforeunload", markEnded);
      addEventListener("pageshow", (ev) => {
        if (ev?.persisted) {
          sessionEnded = false;
          writeSession(false);
        }
      });
    }
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("visibilitychange", () => {
        if (!sessionEnded) writeSession(false);
      });
    }
    if (typeof setInterval === "function") {
      setInterval(() => {
        if (!sessionEnded && !globalThis.notsaPageClosing && (typeof document === "undefined" || !document.hidden)) {
          writeSession(false);
        }
      }, 10000);
    }
  })();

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
