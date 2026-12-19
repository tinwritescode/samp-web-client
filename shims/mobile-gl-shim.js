// Touch/iOS WebGL2 context shim: disable MSAA, backbuffer alpha blending, and framebuffer preservation before
// Emscripten acquires the context so Apple Metal TBDR avoids 2-4x tile memory and compositor blending overhead.
// Includes iOS/iPadOS detection so iPads in Desktop Mode / with trackpads still get safe Metal backbuffer attributes.
(() => {
  "use strict";
  if (globalThis.__gtavlcGlShim) return;
  globalThis.__gtavlcGlShim = 1;
  const isIos =
    typeof navigator === "object" &&
    navigator !== null &&
    (/iPhone|iPad|iPod/.test(navigator.userAgent || "") ||
      (navigator.platform === "MacIntel" && (navigator.maxTouchPoints || 0) > 1));
  const isCoarse = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
  if ((!isCoarse && !isIos) || typeof HTMLCanvasElement !== "function") {
    return;
  }
  const origGetContext = HTMLCanvasElement.prototype.getContext;
  if (typeof origGetContext !== "function") return;
  HTMLCanvasElement.prototype.getContext = function (type, attrs) {
    if (type === "webgl2" || type === "webgl") {
      attrs = Object.assign({}, attrs, {
        antialias: false,
        alpha: false,
        preserveDrawingBuffer: false,
        powerPreference: "low-power",
      });
    }
    return origGetContext.call(this, type, attrs);
  };
})();
