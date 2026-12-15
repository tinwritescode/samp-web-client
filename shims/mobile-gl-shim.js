// Touch/iOS WebGL2 context shim: disable MSAA, backbuffer alpha blending, and framebuffer preservation before
// Emscripten acquires the context so Apple Metal TBDR avoids 2-4x tile memory and compositor blending overhead.
(() => {
  "use strict";
  if (globalThis.__gtavlcGlShim) return;
  globalThis.__gtavlcGlShim = 1;
  if (
    typeof matchMedia !== "function" ||
    !matchMedia("(pointer: coarse)").matches ||
    typeof HTMLCanvasElement !== "function"
  ) {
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
