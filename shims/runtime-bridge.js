(() => {
  "use strict";
  if (globalThis.gtavlcRuntimeBridge) return;

  const isCoarsePointer = () =>
    typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;

  const isIosDevice = () =>
    /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && (navigator.maxTouchPoints || 0) > 1);

  const bridge = {
    version: 1,
    isCoarsePointer,
    isIosDevice,
    eco: {
      isActive: () => Boolean(globalThis.__gtavlcEco),
      setActive: (on) => {
        const next = Boolean(on);
        globalThis.__gtavlcEco = next;
        if (!next && typeof globalThis.__gtavlcWakeEcoSleep === "function") {
          try {
            globalThis.__gtavlcWakeEcoSleep();
          } catch {}
        }
        if (typeof CustomEvent === "function" && typeof document !== "undefined") {
          try {
            document.dispatchEvent(new CustomEvent("gtavlc:eco", { detail: { active: next } }));
          } catch {}
        }
      },
      wakeSleep: () => {
        if (typeof globalThis.__gtavlcWakeEcoSleep === "function") {
          try {
            globalThis.__gtavlcWakeEcoSleep();
          } catch {}
        }
      },
      registerController: (controller) => {
        globalThis.gtavlcEco = controller;
      },
    },
    clock: {
      now: () => (typeof globalThis.__gtavlcNow === "function" ? globalThis.__gtavlcNow() : performance.now()),
    },
    cef: {
      hasInput: () => Boolean(globalThis.notsaCef && globalThis.notsaCef.hasInput && globalThis.notsaCef.hasInput()),
      connect: (url) => {
        if (globalThis.notsaCef && typeof globalThis.notsaCef.connect === "function") {
          globalThis.notsaCef.connect(url);
        }
      },
    },
    pageUi: {
      hasKeyboard: () =>
        Boolean(globalThis.notsaPageUi && globalThis.notsaPageUi.hasKeyboard && globalThis.notsaPageUi.hasKeyboard()),
      chatCommand: (cmd) => {
        if (globalThis.notsaPageUi && typeof globalThis.notsaPageUi.chatCommand === "function") {
          globalThis.notsaPageUi.chatCommand(cmd);
          return true;
        }
        return false;
      },
    },
    touch: {
      getContext: () => globalThis.notsaTouchContext,
      getWidgetsMask: () => globalThis.notsaTouchWidgets | 0,
      pressKey: (key, code, keyCode) => {
        if (typeof globalThis.notsaTouchPressKey === "function") {
          globalThis.notsaTouchPressKey(key, code, keyCode);
          return true;
        }
        return false;
      },
    },
    client: {
      isOutOfGame: () => Boolean(globalThis.notsaClientOutOfGame),
      hasCursor: () => Boolean(globalThis.notsaClientCursor),
      isTextFieldFocused: () =>
        Boolean(globalThis.notsaTextField && globalThis.notsaTextField.focused && globalThis.notsaTextField.focused()),
      getAutoScaleFps: () =>
        globalThis.notsaAutoScale && globalThis.notsaAutoScale.fps > 0
          ? Math.round(globalThis.notsaAutoScale.fps)
          : 0,
      isPageClosing: () => Boolean(globalThis.notsaPageClosing),
      getRelaysMap: () => globalThis.Module?.sampRelays?.map ?? null,
    },
  };

  globalThis.gtavlcRuntimeBridge = bridge;
  if (typeof window !== "undefined") window.gtavlcRuntimeBridge = bridge;
})();
