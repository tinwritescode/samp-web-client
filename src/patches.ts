import { readFileSync } from "node:fs";
import path from "node:path";
import { cp1258 } from "./cp1258.js";

export type PatchReplacement = string | ((match: string, ...args: string[]) => string);

export interface TextPatchRule {
  readonly name: string;
  readonly pattern: string | RegExp;
  readonly replacement: PatchReplacement;
  readonly replaceAll?: boolean;
}

export interface PatchRuleMatch {
  readonly name: string;
  readonly matches: number;
}

export interface PatchApplyResult {
  readonly output: string;
  readonly counts: readonly PatchRuleMatch[];
  readonly unmatched: readonly string[];
}

export interface QuickMenuItem {
  readonly id: string;
  readonly label: string;
  readonly icon: "players" | "game" | "settings";
  /** JS expression for `onPress` inside sampbridge's menu builder (has `s` chatCommand, `t` bridge, `i` settings). */
  readonly onPressExpr: string;
}

export interface WebClientBrand {
  /** Document `<title>` and replacement for upstream brand text (e.g. "DayS Việt Nam", "GTAVLC"). */
  readonly name: string;
  /** HTML inside the boot `<h1 aria-label="...">...</h1>` (e.g. `Day<span class="mega">S</span>`). */
  readonly bootMarkHtml: string;
  /** Optional suffix appended to `<meta name="notsa-build">` (e.g. `-days-ui4`). */
  readonly buildIdSuffix?: string;
}

export interface WebClientProfile {
  readonly brand: WebClientBrand;
  /** Optional override for the launcher boot screen `<style>...</style>` block. */
  readonly bootThemeCss?: string;
  /** Extra HTML injected into `<head>` after the shared core shims (mode stylesheets, shims, voice client). */
  readonly extraHeadHtml?: (ctx: { readonly relayOrigin: string | null }) => string;
  /** Mode-specific items prepended to the in-game `☰` quick menu before Game menu / Settings / Players. */
  readonly quickMenuItems?: readonly QuickMenuItem[];
  /** Inline `crash-telemetry-shim.js` (default: `true`). */
  readonly enableCrashTelemetry?: boolean;
  /** Inline `desktop-chat-scale-shim.js` to fix tiny 0.8× desktop chat & add quick-menu scroll (default: `true`). */
  readonly enableDesktopChatScale?: boolean;
  /** Inline standalone `eco-mode-shim.js` OLED "Treo máy" overlay (default: `true`; set `false` if a mode HUD owns `#gtavlc-eco`). */
  readonly enableEcoOverlay?: boolean;
  /** Pre-connect browser CEF WebSocket early for server-side omp-cef on iOS < 27 (default: `false`). */
  readonly enableCefPreconnect?: boolean;
  /** Enable Custom-Vehicle-Samp (CVS) WASM sidecar hook + browser vehicle loader shim (default: `false`). */
  readonly enableCustomVehicles?: boolean;
  /** Strip upstream `cdn.samp.gg` preconnect and `notsa-sentry` meta tags (default: `true`). */
  readonly stripUpstreamTelemetry?: boolean;
  /** Extra CSS prepended before sampbridge's `.su-menu` passthrough rule. */
  readonly extraBridgeCss?: string;
  /** Extra declarative patch rules appended for this game mode. */
  readonly extraLauncherRules?: readonly TextPatchRule[];
  readonly extraSampBridgeRules?: readonly TextPatchRule[];
  readonly extraEngineJsRules?: readonly TextPatchRule[];
  /** Optional rule-name prefix in `extraSampBridgeRules` treated as atomic optional (falls back cleanly if upstream changes). */
  readonly optionalSampBridgeRulePrefix?: string;
}

export interface ClientPatcher {
  readonly profile: WebClientProfile;
  readonly launcherRules: readonly TextPatchRule[];
  readonly sampBridgeRules: readonly TextPatchRule[];
  readonly engineJsRules: readonly TextPatchRule[];
  patchLauncherHtml(html: string, options?: { readonly relayOrigin?: string | null }): string;
  patchSampBridgeJs(js: string): string;
  patchEngineJs(js: string): string;
  silenceRadioManifest(json: string): string;
  stripCustomImgManifest(json: string): string;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function countRuleMatches(source: string, rule: TextPatchRule): number {
  if (typeof rule.pattern === "string") {
    if (!rule.pattern) return 0;
    if (!rule.replaceAll) return source.includes(rule.pattern) ? 1 : 0;
    let count = 0;
    let pos = 0;
    while ((pos = source.indexOf(rule.pattern, pos)) !== -1) {
      count += 1;
      pos += rule.pattern.length;
    }
    return count;
  }
  const flags = rule.pattern.flags.includes("g") ? rule.pattern.flags : `${rule.pattern.flags}g`;
  const re = new RegExp(rule.pattern.source, flags);
  let count = 0;
  for (const _ of source.matchAll(re)) {
    count += 1;
    if (!rule.replaceAll && !rule.pattern.global) break;
  }
  return count;
}

/** Applies declarative text patch rules sequentially and records per-rule match counts for upstream upgrade diagnostics. */
export function applyPatchRules(source: string, rules: readonly TextPatchRule[]): PatchApplyResult {
  let out = source;
  const counts: PatchRuleMatch[] = [];
  const unmatched: string[] = [];
  for (const rule of rules) {
    const matches = countRuleMatches(out, rule);
    counts.push({ name: rule.name, matches });
    if (matches === 0) {
      unmatched.push(rule.name);
      continue;
    }
    if (typeof rule.pattern === "string" && rule.replaceAll) {
      if (typeof rule.replacement === "string") {
        out = out.replaceAll(rule.pattern, rule.replacement);
      } else {
        out = out.split(rule.pattern).join(rule.replacement(rule.pattern));
      }
    } else if (typeof rule.replacement === "string") {
      out = out.replace(rule.pattern, rule.replacement);
    } else {
      out = out.replace(rule.pattern, rule.replacement);
    }
  }
  return { output: out, counts, unmatched };
}

/** Runs patch rules and throws if any expected rule failed to match (for upstream build validation). */
export function verifyPatchRules(source: string, rules: readonly TextPatchRule[], label: string): string {
  const result = applyPatchRules(source, rules);
  if (result.unmatched.length > 0) {
    throw new Error(`${label} patch verification failed; unmatched rules: ${result.unmatched.join(", ")}`);
  }
  return result.output;
}

const SHARED_SHIMS_DIR = path.resolve(import.meta.dirname, "../shims");
const sharedShimCache = new Map<string, string>();

/** Lazily reads a lintable shared browser shim from `@tinwritescode/samp-web-client/shims` and caches it in memory. */
export function loadSharedShim(filename: string): string {
  const cached = sharedShimCache.get(filename);
  if (cached !== undefined) return cached;
  const source = readFileSync(path.join(SHARED_SHIMS_DIR, filename), "utf8").trim();
  sharedShimCache.set(filename, source);
  return source;
}

/** Wraps a shared shim from this package in an inline `<script>` tag. */
export function inlineSharedShimTag(filename: string): string {
  return `<script data-gtavlc-shim="${filename}">${loadSharedShim(filename)}</script>`;
}

/** Helper to read and inline a mode-specific browser shim from a caller-provided directory. */
export function createShimLoader(shimsDir: string): {
  loadBrowserShim(filename: string): string;
  inlineShimTag(filename: string): string;
} {
  const cache = new Map<string, string>();
  const loadBrowserShim = (filename: string): string => {
    const cached = cache.get(filename);
    if (cached !== undefined) return cached;
    const source = readFileSync(path.join(shimsDir, filename), "utf8").trim();
    cache.set(filename, source);
    return source;
  };
  return {
    loadBrowserShim,
    inlineShimTag: (filename: string) => `<script data-gtavlc-shim="${filename}">${loadBrowserShim(filename)}</script>`,
  };
}

/**
 * A CEF iframe's page as a regex literal for the game page's scripts: `/cef/<page>/` on the CEF UI origin, or the same
 * path behind sampbridge's `/cefhttp/<host:port>` proxy (an http page on an https site).
 */
export const cefPagePattern = (page: string): string => String.raw`/^(?:\/cefhttp\/[^/]+)?\/cef\/${page}\//`;

// The client's boot screen restyled: a purple synthwave scene (striped sun on the horizon, a moving perspective grid)
// behind a full-height side panel with a glowing slanted edge on wide screens, a bottom sheet on phones. CSS only,
// appended after the client's own styles so these rules win; the markup stays the client's.
export const DEFAULT_BOOT_THEME = `<style>
#boot{--boot-fg:#f6f0ff;--boot-muted:rgba(246,240,255,.7);--boot-faint:rgba(246,240,255,.42);--boot-from:#d8b4fe;--boot-to:#7c3aed;--boot-track:rgba(246,240,255,.12);background:radial-gradient(ellipse 80% 60% at 72% 48%,#3b0d6b,#12061f 60%,#07030d);place-items:stretch start;padding:0}
#boot:before{content:"";position:absolute;left:72%;top:50%;width:44vmin;height:44vmin;margin:-44vmin 0 0 -22vmin;border-radius:50%;background:linear-gradient(180deg,#fdf4ff,#f0abfc 30%,#c026d3 62%,#6d28d9);-webkit-mask:linear-gradient(#000 52%,transparent 52% 56%,#000 56% 64%,transparent 64% 69%,#000 69% 76%,transparent 76% 82%,#000 82% 87%,transparent 87% 94%,#000 94%);mask:linear-gradient(#000 52%,transparent 52% 56%,#000 56% 64%,transparent 64% 69%,#000 69% 76%,transparent 76% 82%,#000 82% 87%,transparent 87% 94%,#000 94%);filter:drop-shadow(0 0 40px rgba(232,121,249,.55))}
#boot:after{content:"";position:absolute;left:-60%;right:-60%;top:50%;height:70%;background-image:linear-gradient(rgba(232,121,249,.55) 1px,transparent 1px),linear-gradient(90deg,rgba(232,121,249,.55) 1px,transparent 1px);background-size:72px 72px;transform:perspective(420px) rotateX(64deg);transform-origin:50% 0;-webkit-mask:linear-gradient(transparent,#000 35%);mask:linear-gradient(transparent,#000 35%);animation:boot-grid 1.4s linear infinite;pointer-events:none}
#boot .map{filter:grayscale(1) brightness(1.2);opacity:.12}
#boot .shade{background:linear-gradient(180deg,transparent 46%,rgba(240,171,252,.22) 50%,transparent 54%)}
#boot .shade:after{content:"";position:absolute;inset:0;background:repeating-linear-gradient(0deg,rgba(255,255,255,.03) 0 1px,transparent 1px 3px)}
#boot .glow{left:72%;top:50%;width:90vmin;height:90vmin;margin:-45vmin 0 0 -45vmin;background:radial-gradient(circle,rgba(217,70,239,.3),transparent 60%)}
#boot .legal{z-index:2;left:auto;right:max(16px,env(safe-area-inset-right));max-width:min(360px,40%);text-align:right}
#boot .col{z-index:2;isolation:isolate;box-sizing:border-box;width:min(520px,100%);height:100%;justify-content:flex-end;align-items:stretch;gap:24px;padding:8vmin 104px 9vmin max(28px,6vmin)}
#boot .col:before,#boot .col:after{content:"";position:absolute;inset:0;clip-path:polygon(0 0,100% 0,84% 100%,0 100%)}
#boot .col:before{z-index:-2;right:-3px;background:linear-gradient(180deg,#f0abfc,#a855f7 45%,#22d3ee);filter:blur(.5px)}
#boot .col:after{z-index:-1;background:linear-gradient(180deg,rgba(40,14,78,.82),rgba(14,6,28,.97) 60%);-webkit-backdrop-filter:blur(10px);backdrop-filter:blur(10px)}
#boot .mark{font-size:clamp(52px,7.4vw,104px);line-height:.9;letter-spacing:-.03em;text-align:left;white-space:normal;color:#fff;text-shadow:0 0 18px rgba(240,171,252,.55),0 0 60px rgba(168,85,247,.45)}
#boot .mark .mega{display:block;text-shadow:none;background:linear-gradient(90deg,#f0abfc,#c084fc,#818cf8,#22d3ee,#f0abfc);background-size:300% 100%;-webkit-background-clip:text;background-clip:text;filter:drop-shadow(0 0 22px rgba(192,132,252,.6));animation:boot-shine 5s linear infinite}
#boot .status{gap:14px;filter:drop-shadow(0 0 10px rgba(192,132,252,.35))}
#boot .stage span{color:var(--boot-from);font-weight:700}
#boot .bar{height:12px;border-radius:0;clip-path:polygon(8px 0,100% 0,calc(100% - 8px) 100%,0 100%)}
#boot .bar i{border-radius:0;box-shadow:none;background:linear-gradient(90deg,#7c3aed,#c084fc,#f0abfc)}
#boot .steps{counter-reset:boot-step;flex-direction:column;justify-content:flex-start;gap:10px;margin:4px 0 0;font-size:11px;letter-spacing:.16em}
#boot .steps li{counter-increment:boot-step;display:flex;align-items:center;gap:12px}
#boot .steps li:before{content:counter(boot-step);display:grid;place-items:center;width:28px;height:22px;transform:skewX(-14deg);border:1px solid rgba(246,240,255,.24);font-size:11px;letter-spacing:0}
#boot .steps li.done:before{background:rgba(192,132,252,.24);border-color:rgba(192,132,252,.45)}
#boot .steps li.on:before{background:var(--boot-from);border-color:var(--boot-from);color:#1a0b33;animation:boot-pulse 1.3s ease-out infinite}
#boot .hint{text-align:left}
@keyframes boot-grid{to{background-position:0 72px}}
@keyframes boot-shine{to{background-position:300% 0}}
@keyframes boot-pulse{from{box-shadow:0 0 0 0 rgba(216,180,254,.7)}to{box-shadow:0 0 0 10px rgba(216,180,254,0)}}
@media (max-height:520px){
#boot .col{gap:12px;padding-top:16px;padding-bottom:16px}
#boot .mark{font-size:clamp(30px,6vw,46px)}
#boot .steps{flex-direction:row;gap:16px}
}
@media (max-width:600px){
#boot{place-items:end stretch}
#boot:before,#boot:after,#boot .shade,#boot .glow{top:30%}
#boot:before{left:50%}
#boot .col{width:100%;height:auto;gap:18px;padding:56px 20px max(24px,env(safe-area-inset-bottom))}
#boot .col:before,#boot .col:after{clip-path:polygon(0 28px,100% 0,100% 100%,0 100%)}
#boot .col:before{right:0;top:-3px}
#boot .mark{font-size:clamp(44px,15vw,64px)}
#boot .legal{top:max(14px,env(safe-area-inset-top));bottom:auto;left:16px;max-width:none;text-align:center}
}
@media (pointer:coarse){#bar,#hud{display:none}}
@media (pointer:coarse){
#boot{background:#120624;place-items:center;padding:max(16px,env(safe-area-inset-top)) max(16px,env(safe-area-inset-right)) max(16px,env(safe-area-inset-bottom)) max(16px,env(safe-area-inset-left))}
#boot:before,#boot:after,#boot .col:before,#boot .col:after,#boot .bar:after{content:none;display:none;animation:none}
#boot .map,#boot .shade,#boot .glow{display:none;animation:none}
#boot .col{isolation:auto;width:min(440px,100%);height:auto;gap:14px;padding:20px;border:1px solid rgba(192,132,252,.28);border-radius:14px;background:#1b0c34}
#boot .mark{font-size:clamp(30px,8vw,46px);text-shadow:none;opacity:1;animation:none}
#boot .mark .mega{display:inline;color:var(--boot-from);background:none;-webkit-background-clip:border-box;background-clip:border-box;filter:none;animation:none}
#boot .status{gap:10px;filter:none;opacity:1;animation:none}
#boot .bar{height:8px;border-radius:999px;clip-path:none}
#boot .bar i{border-radius:999px;background:var(--boot-from)}
#boot .steps{flex-direction:row;flex-wrap:wrap;gap:12px}
#boot .steps li:before{width:22px;height:20px;transform:none;border-radius:4px}
#boot .steps li.on:before{animation:none}
#boot .legal{top:auto;bottom:max(10px,env(safe-area-inset-bottom));left:16px;right:16px;max-width:none;text-align:center;opacity:1;animation:none}
}
@media (prefers-reduced-motion:reduce){#boot:after,#boot .mark .mega,#boot .steps li.on:before{animation:none}}
</style>`;

const ROTATE_PROMPT_VI = "Xoay ngang thiết bị để chơi.";
const HEAD_MARKER = "<!--gtavlc-head-->";
const LEGACY_HEAD_START = "<style>\n#boot{--boot-fg:#f6f0ff;";
const LEGACY_HEAD_END = '<script async src="/posthog.js"></script>';

// Shared inline iOS/iPadOS detection expressions (covers iPhone/iPad/iPod and iPadOS Desktop Mode where
// navigator.platform === "MacIntel" with maxTouchPoints > 1 and `(pointer: coarse)` may be false).
const IS_IOS_EXPR =
  '(/iPhone|iPad|iPod/.test(navigator.userAgent)||navigator.platform==="MacIntel"&&(navigator.maxTouchPoints||0)>1)';
const IS_IOS_SAFE_EXPR =
  '(typeof navigator<"u"&&(/iPhone|iPad|iPod/.test(navigator.userAgent||"")||navigator.platform==="MacIntel"&&(navigator.maxTouchPoints||0)>1))';
const IS_TOUCH_OR_IOS_EXPR = `(matchMedia("(pointer: coarse)").matches||${IS_IOS_EXPR})`;
const IS_TOUCH_OR_IOS_SAFE_EXPR = `((typeof matchMedia==="function"&&matchMedia("(pointer: coarse)").matches)||${IS_IOS_SAFE_EXPR})`;

// Replaces any prior injected head block (marked or legacy synced local.html) so re-patching never duplicates overlays.
function replaceLauncherHead(html: string, injection: string): string {
  const headEnd = html.indexOf("</head>");
  if (headEnd === -1) return html;
  const head = html.slice(0, headEnd);
  let cut = headEnd;
  const markerIdx = head.indexOf(HEAD_MARKER);
  if (markerIdx !== -1) cut = markerIdx;
  if (head.endsWith(LEGACY_HEAD_END)) {
    const legacyIdx = head.indexOf(LEGACY_HEAD_START);
    if (legacyIdx !== -1 && legacyIdx < cut) cut = legacyIdx;
  }
  return `${html.slice(0, cut)}${HEAD_MARKER}${injection}${html.slice(headEnd)}`;
}

export const BASE_LAUNCHER_HTML_RULES: readonly TextPatchRule[] = [
  { name: "notsa-cdn-meta", pattern: /(<meta name="notsa-cdn" content=")[^"]*/, replacement: "$1/game-client" },
  {
    name: "default-codepage-1258",
    pattern: /if\(e>=874&&e<=1258\)return e;(?!return 1258;)/,
    replacement: "if(e>=874&&e<=1258)return e;return 1258;",
  },
  {
    name: "pageui-always-enabled",
    pattern: 'enabled:e==="1"||e!=="0"&&matchMedia("(pointer: coarse)").matches',
    replacement: 'enabled:e!=="0"',
  },
  {
    name: "chat-input-cp1258",
    pattern: "return{text:U.value,caret:s?e:n,anchor:s?n:e}",
    replacement: `const v=${cp1258};return{text:v(U.value),caret:v(U.value.slice(0,s?e:n)).length,anchor:v(U.value.slice(0,s?n:e)).length}`,
  },
  {
    name: "cef-pointerlock-esc-guard",
    pattern: "s=-1e9,rt()||globalThis.notsaClientCursor||",
    replacement: "s=-1e9,rt()||globalThis.notsaCef?.hasInput()||globalThis.notsaClientCursor||",
  },
  {
    name: "rotate-prompt-html",
    pattern: '<div id="rotate">Turn your device to landscape to play.</div>',
    replacement: `<div id="rotate">${ROTATE_PROMPT_VI}</div>`,
  },
  {
    name: "rotate-prompt-js",
    pattern: 'B("Obróć urządzenie poziomo, aby grać.","Turn your device to landscape to play.")',
    replacement: JSON.stringify(ROTATE_PROMPT_VI),
  },
  {
    name: "zoom-canvas-kick",
    pattern: '!M([T,E])&&!M(g)||(clearInterval(L),document.body.classList.add("running"))',
    replacement:
      '!M([T,E])&&!M(g)?y||globalThis.notsaSizeAsked||!(globalThis.notsaFrames>0)||(globalThis.notsaSizeAsked=globalThis.notsaResizeRequest=g=[T-2,E]):(clearInterval(L),document.body.classList.add("running"))',
  },
  {
    name: "hide-radio-zone",
    pattern: /data-zone="radio" style="(?!display:none;)/,
    replacement: 'data-zone="radio" style="display:none;',
  },
  {
    name: "ios-audio-session-resume",
    pattern:
      'for(const c of["pointerdown","keydown","touchend"])window.addEventListener(c,b=>{if(b.isTrusted)for(const S of at)S.state==="suspended"&&S.resume().catch(()=>{})},{capture:!0,passive:!0})',
    replacement:
      'for(const c of["pointerdown","keydown","touchend","click"])window.addEventListener(c,b=>{if(!b.isTrusted||globalThis.__gtavlcEco)return;try{const a=navigator.audioSession;if(a&&a.type==="auto")a.type="playback"}catch{}for(const S of at)S.state!=="running"&&S.state!=="closed"&&S.resume().catch(()=>{})},{capture:!0,passive:!0})',
  },
  {
    name: "mobile-prefetch-cap",
    pattern: /async function va\(e\)\{if\(!Ae\|\|q\.get\("prefetch"\)==="0"\)return;const n=16,s=(?:2|16|matchMedia\("\(pointer: coarse\)"\)\.matches\?2:16);/,
    replacement: `async function va(e){if(!Ae||q.get("prefetch")==="0"||(${IS_IOS_EXPR}&&q.get("prefetch")!=="1"))return;const n=16,s=matchMedia("(pointer: coarse)").matches?2:16;`,
  },
  {
    name: "ios-lowmem-and-chunk-cap",
    pattern:
      'Ft=q.get("lowmem")==="1"||q.get("lowmem")!=="0"&&(matchMedia("(pointer: coarse)").matches||(navigator.deviceMemory||8)<=4),Le=q.get("mem32")==="1"||q.get("mem32")!=="0"&&(/Android/.test(navigator.userAgent)&&(performance.memory?.jsHeapSizeLimit??1/0)<=1100*1048576||/Windows NT/.test(navigator.userAgent)&&!/Win64/.test(navigator.userAgent)),Ta=(Le?24:Ft?48:192)*1024*1024',
    replacement: `Ft=q.get("lowmem")==="1"||q.get("lowmem")!=="0"&&(${IS_TOUCH_OR_IOS_EXPR}||(navigator.deviceMemory||8)<=4),Le=q.get("mem32")==="1"||q.get("mem32")!=="0"&&(/Android/.test(navigator.userAgent)&&(performance.memory?.jsHeapSizeLimit??1/0)<=1100*1048576||/Windows NT/.test(navigator.userAgent)&&!/Win64/.test(navigator.userAgent)),Ta=(${IS_IOS_EXPR}?20:Le?24:Ft?48:192)*1024*1024`,
  },
  {
    name: "ios-wasm-memory-cap",
    pattern: 'const s=Le?128:256,o=Number(q.get("memmax"))||(Le?192:Ft?512:1024);',
    replacement: `const _ios=${IS_IOS_EXPR},s=Le||_ios?128:256,o=Number(q.get("memmax"))||(Le?192:_ios?384:Ft?512:1024);`,
  },
  {
    name: "ios-sequential-bundle-mount",
    pattern: "await Promise.all(Array.from({length:Le?1:ce.bundles.length},A))",
    replacement: `await Promise.all(Array.from({length:Le||${IS_IOS_EXPR}?1:ce.bundles.length},A))`,
  },
  {
    name: "mobile-disable-neighbour-storm",
    pattern:
      "const F=Promise.all($.map(I=>c(I,!0))),w=16,m=$[0]-$[0]%w;for(let I=m;I<m+w&&I*de<o;I++)f.has(I)||c(I,!1).catch(()=>{});",
    replacement: `const F=Promise.all($.map(I=>c(I,!0))),w=Ft||Le||${IS_IOS_EXPR}?1:16,m=$[0]-$[0]%w;if(w>1)for(let I=m;I<m+w&&I*de<o;I++)f.has(I)||c(I,!1).catch(()=>{});`,
  },
  {
    name: "fix-bg-worker-gzip-cache-corruption",
    pattern:
      'const b=k(A?c.body.pipeThrough(new DecompressionStream("gzip")):c.body);return await p.put(f,new Response(b.stream)),b.length()}catch(b){if(!A)throw b;const S=await fetch(v,{priority:"low"});if(!S.ok)throw h(S.status);const T=new Uint8Array(await S.arrayBuffer());return await p.put(f,new Response(T)),T.length}',
    replacement:
      'const b=k(A?c.body.pipeThrough(new DecompressionStream("gzip")):c.body);return await p.put(f,new Response(b.stream)),b.length()}catch(b){if(!A)throw b;const S=await fetch(v,{priority:"low"});if(!S.ok)throw h(S.status);const _r=new Uint8Array(await S.arrayBuffer()),T=_r[0]===31&&_r[1]===139?new Uint8Array(await new Response(new Blob([_r]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer()):_r;return await p.put(f,new Response(T)),T.length}',
  },
  {
    name: "fix-webgl-probe-context-leak-1",
    pattern:
      'const M=document.createElement("canvas").getContext("webgl2");return M?Math.min(M.getParameter(M.MAX_RENDERBUFFER_SIZE),M.getParameter(M.MAX_VIEWPORT_DIMS)[0]):4096',
    replacement:
      'const M=document.createElement("canvas").getContext("webgl2");if(!M)return 4096;const _mx=Math.min(M.getParameter(M.MAX_RENDERBUFFER_SIZE),M.getParameter(M.MAX_VIEWPORT_DIMS)[0]);M.getExtension("WEBGL_lose_context")?.loseContext();return _mx',
  },
  {
    name: "fix-webgl-probe-context-leak-2",
    pattern:
      'l=/swiftshader|llvmpipe|softpipe|software|basic render/i.test(n)||!!t&&!document.createElement("canvas").getContext("webgl2",{failIfMajorPerformanceCaveat:!0})&&!document.createElement("canvas").getContext("webgl",{failIfMajorPerformanceCaveat:!0}),t?.getExtension("WEBGL_lose_context")?.loseContext()',
    replacement:
      'l=/swiftshader|llvmpipe|softpipe|software|basic render/i.test(n)||!!t&&(()=>{const _c=document.createElement("canvas"),_g=_c.getContext("webgl2",{failIfMajorPerformanceCaveat:!0})||_c.getContext("webgl",{failIfMajorPerformanceCaveat:!0});_g?.getExtension("WEBGL_lose_context")?.loseContext();return!_g})(),t?.getExtension("WEBGL_lose_context")?.loseContext()',
  },
  {
    name: "webglcontextlost-stop-engine",
    pattern:
      'N.addEventListener("webglcontextlost",()=>{if(y||globalThis.notsaPageClosing)return;y=!0,globalThis.notsaGlLost=!0;',
    replacement:
      'N.addEventListener("webglcontextlost",()=>{if(y||globalThis.notsaPageClosing)return;y=!0,globalThis.notsaGlLost=!0,globalThis.notsaEngineDied?.();',
  },
  {
    name: "ios-mobilequality-flag",
    pattern:
      '(n.get("mobilequality")==="1"||n.get("mobilequality")!=="0"&&matchMedia("(pointer: coarse)").matches)&&e.push("--mobilequality")',
    replacement: `(n.get("mobilequality")==="1"||n.get("mobilequality")!=="0"&&${IS_TOUCH_OR_IOS_EXPR})&&e.push("--mobilequality")`,
  },
  {
    name: "ios-skip-custom-img",
    pattern:
      'ce.streams.map(n=>e==="etc2"&&n.etc2?{...n,...n.etc2}:n).map(n=>({path:n.path,size:n.size,hash:n.hash,pack:n.stream,audio:n.audio,group:n.group}))',
    replacement: `ce.streams.map(n=>e==="etc2"&&n.etc2?{...n,...n.etc2}:n).map(n=>({path:n.path,size:(${IS_TOUCH_OR_IOS_EXPR}&&q.get("customimg")!=="1"&&String(n.path||"").toLowerCase()==="samp/custom.img")?0:n.size,hash:n.hash,pack:n.stream,audio:n.audio,group:n.group}))`,
  },
  {
    name: "ios-forward-custom-img-optin",
    pattern: 'const Sn=ue==="/game"?"/SAAssets":ue+"/notsa-pack.json"',
    replacement: 'const Sn=(ue==="/game"?"/SAAssets":ue+"/notsa-pack.json")+(q.get("customimg")==="1"?"?customimg=1":"")',
  },
  {
    name: "safe-area-memoize",
    pattern: 'globalThis.notsaSafeArea=()=>{const e=getComputedStyle(Qt),n=s=>parseFloat(e["padding"+s])||0;return{top:n("Top"),right:n("Right"),bottom:n("Bottom"),left:n("Left")}};',
    replacement:
      'globalThis.notsaSafeArea=(()=>{let _sa=null;addEventListener("resize",()=>{_sa=null});addEventListener("orientationchange",()=>{_sa=null});return()=>{if(_sa)return _sa;const e=getComputedStyle(Qt),n=s=>parseFloat(e["padding"+s])||0;return _sa={top:n("Top"),right:n("Right"),bottom:n("Bottom"),left:n("Left")}}})();',
  },
  {
    name: "drop-log-beacon",
    pattern:
      /const At=\(\)=>\{if\(Eo=performance\.now\(\),!\$t\.length\)return;const e=\$t\.join\(`\r?\n`\)\+`\r?\n`;\$t=\[\],Ie\|\|navigator\.sendBeacon\("\/log\?session="\+na,e\)\};setInterval\(At,1e3\),window\.addEventListener\("pagehide",At\);/,
    replacement: "const At=()=>{};",
  },
  {
    name: "gate-hidden-log-scroll",
    pattern: 'Ue.removeChild(Ue.firstChild);Ue.scrollTop=Ue.scrollHeight,$t.push(((performance.now()-To)/1e3).toFixed(3).padStart(9)+" "+e),globalThis.notsaTrail?.(e),globalThis.notsaGpuMark?.(e),performance.now()-Eo>250&&At()',
    replacement: 'Ue.removeChild(Ue.firstChild);document.body.classList.contains("logs-open")&&(Ue.scrollTop=Ue.scrollHeight),globalThis.notsaTrail?.(e),globalThis.notsaGpuMark?.(e)',
  },
  {
    name: "eco-sleep-clamp",
    pattern: "globalThis.notsaSleepUpTo=e=>new Promise(n=>{const s=So(n),o=setTimeout(s,e);xo(()=>{clearTimeout(o),s()})})",
    replacement:
      "globalThis.notsaSleepUpTo=e=>new Promise(n=>{const d=globalThis.__gtavlcEco?Math.max(e,200):e;let done=0;const f=()=>{if(done)return;done=1;if(globalThis.__gtavlcWakeEcoSleep===f)globalThis.__gtavlcWakeEcoSleep=null;clearTimeout(o);n()};const o=setTimeout(f,d);if(globalThis.__gtavlcEco)globalThis.__gtavlcWakeEcoSleep=f})",
  },
  {
    name: "gate-webgl-proto-wrap-1",
    pattern: /(?<!if\(le\("profile"\)\|\|q\.get\("hud"\)==="1"\))for\(const k of\[globalThis\.WebGL2RenderingContext\?\.prototype,globalThis\.WebGLRenderingContext\?\.prototype\]\)if\(k\)for\(const c of/,
    replacement: 'if(le("profile")||q.get("hud")==="1")for(const k of[globalThis.WebGL2RenderingContext?.prototype,globalThis.WebGLRenderingContext?.prototype])if(k)for(const c of',
  },
  {
    name: "gate-webgl-proto-wrap-2",
    pattern: /(?<!if\(le\("profile"\)\|\|q\.get\("hud"\)==="1"\))for\(const k of\[globalThis\.WebGL2RenderingContext\?\.prototype,globalThis\.WebGLRenderingContext\?\.prototype\]\)\{if\(!k\)continue;/,
    replacement: 'if(le("profile")||q.get("hud")==="1")for(const k of[globalThis.WebGL2RenderingContext?.prototype,globalThis.WebGLRenderingContext?.prototype]){if(!k)continue;',
  },
  {
    name: "gate-audio-proto-wrap",
    pattern: "if(globalThis.BaseAudioContext){",
    replacement: 'if((le("profile")||q.get("hud")==="1")&&globalThis.BaseAudioContext){',
  },
  {
    name: "gate-gpu-sampler-raf",
    pattern: "requestAnimationFrame(p)};requestAnimationFrame(p);",
    replacement: 'requestAnimationFrame(p)};(le("profile")||q.get("hud")==="1")&&requestAnimationFrame(p);',
  },
  {
    name: "gate-mobile-dom-mem-scan",
    pattern: 'setInterval(aa,matchMedia("(pointer: coarse)").matches||(navigator.deviceMemory||8)<=4?5e3:3e4);',
    replacement: 'setInterval(()=>{(le("profile")||q.get("hud")==="1"||document.body.classList.contains("logs-open"))&&aa()},3e4);',
  },
  {
    name: "gate-uam-gc-probe",
    pattern: "let ra=0;setInterval(async()=>{if(!(!performance.measureUserAgentSpecificMemory||!crossOriginIsolated))",
    replacement: 'let ra=0;setInterval(async()=>{if((le("profile")||q.get("hud")==="1"||document.body.classList.contains("logs-open"))&&performance.measureUserAgentSpecificMemory&&crossOriginIsolated)',
  },
  {
    name: "pause-net-poll-hidden-eco",
    pattern: /const e=document\.getElementById\("net"\),n=e\.lastElementChild,s=400;setInterval\(\(\)=>\{(?!if\(document\.hidden\|\|globalThis\.__gtavlcEco\)return;)/,
    replacement: 'const e=document.getElementById("net"),n=e.lastElementChild,s=400;setInterval(()=>{if(document.hidden||globalThis.__gtavlcEco)return;',
  },
  {
    name: "mobile-low-power-gpu",
    pattern: 'powerPreference:"high-performance"',
    replacement: `powerPreference:${IS_TOUCH_OR_IOS_EXPR}?"low-power":"high-performance"`,
  },
  {
    name: "memoize-weapon-rect",
    pattern: 'const l=globalThis.notsaWeaponIcon,d=!t&&!!l&&(se()&2)!==0;if(nt.classList.toggle("on",d),d){const u=Be.getBoundingClientRect(),x=u.width/Be.width,P=u.height/Be.height,R=2*je();nt.style.left=u.left+l[0]*x-R+"px",nt.style.top=u.top+l[1]*P-R+"px",nt.style.width=l[2]*x+2*R+"px",nt.style.height=l[3]*P+2*R+"px"}',
    replacement:
      'const l=globalThis.notsaWeaponIcon,d=!t&&!!l&&(se()&2)!==0;if(nt.classList.toggle("on",d),d){const _k=`${l[0]},${l[1]},${l[2]},${l[3]},${Be.width},${Be.height},${innerWidth},${innerHeight},${document.body.classList.contains("fill-screen")}`;if(nt._wk!==_k){nt._wk=_k;const u=Be.getBoundingClientRect(),x=u.width/Be.width,P=u.height/Be.height,R=2*je();nt.style.left=u.left+l[0]*x-R+"px",nt.style.top=u.top+l[1]*P-R+"px",nt.style.width=l[2]*x+2*R+"px",nt.style.height=l[3]*P+2*R+"px"}}',
  },
  {
    name: "touch-hud-poll-rate",
    pattern: 'let Jt="";const io=()=>{if(requestAnimationFrame(io),Ns(),Xn||Kn(),!H.active)return;',
    replacement: 'let Jt="";const io=()=>{if(setTimeout(io,document.hidden||globalThis.__gtavlcEco?500:H.active?50:250),Ns(),Xn||Kn(),!H.active)return;',
  },
  { name: "touch-hud-poll-start", pattern: "Jt=d}};requestAnimationFrame(io);", replacement: "Jt=d}};io();" },
  {
    name: "mobile-backbuffer-cap",
    pattern: 'k=!f&&matchMedia("(pointer: coarse)").matches?15e5:1/0',
    replacement: `k=f?1/0:${IS_IOS_EXPR}?5e5:matchMedia("(pointer: coarse)").matches?6e5:1/0`,
  },
  {
    name: "autoscale-after-cap",
    pattern: "let C=Math.round(O.width*M*v*b),$=Math.round(O.height*M*v*b);const F=Math.min(1,c/C,c/$,Math.sqrt(k/(C*$)));",
    replacement: "let C=Math.round(O.width*M*v),$=Math.round(O.height*M*v);const F=Math.min(1,c/C,c/$,Math.sqrt(k/(C*$)))*b;",
  },
  {
    name: "autoscale-live-fps-threshold",
    pattern: "fe<F&&z.step<$.length-1?(z.step<z.ceiling&&(z.ceiling=z.step+1),W={from:z.step,fps:fe},be(z.step+1,`${fe.toFixed(0)} fps`)):fe>w&&z.step>z.ceiling?++H>=3&&be(z.step-1,`${fe.toFixed(0)} fps held`):H=0",
    replacement:
      `if(globalThis.__gtavlcEco){H=0}else{const _tf=(()=>{const _f=q.get("fpslimit")||(()=>{try{return localStorage.getItem("notsa.fps")}catch{return null}})()||(${IS_TOUCH_OR_IOS_EXPR}?"30":"60");const _n=Number(_f);return _n>0&&_n<60?_n:60})(),_F=Math.round(_tf*.75),_w=Math.max(_F+2,_tf-2);fe<_F&&z.step<$.length-1?(z.step<z.ceiling&&(z.ceiling=z.step+1),W={from:z.step,fps:fe},be(z.step+1,\`\${fe.toFixed(0)} fps\`)):fe>_w&&z.step>z.ceiling?++H>=3&&be(z.step-1,\`\${fe.toFixed(0)} fps held\`):H=0}`,
  },
  {
    name: "drop-missing-boot-assets",
    pattern: 'o.style.setProperty("--boot-map",`url("${i("map.webp")}")`);try{for(const[L,M]of r)document.fonts.add(new FontFace("Outfit",`url("${i(L)}") format("woff2")`,{weight:"400 800",unicodeRange:M}))}catch{}',
    replacement: "",
  },
  {
    name: "touch-yes-button-on-foot",
    pattern: '{id:"yes",w:X.YES,at:[390,424],size:"small",bit:16384,icon:"hud_check",label:"Yes"}',
    replacement: '{id:"yes",w:X.YES,at:[390,424],size:"small",bit:16384,icon:"hud_check",label:"Y",when:()=>(globalThis.notsaTouchWidgets>>X.YES&1)===1||(globalThis.notsaTouchWidgets>>X.JUMP&1)===1}',
  },
  {
    name: "mobile-steer-bezel-anchor",
    pattern: 'Y={id:t.pointerId,x:Math.max(d.left+l,Math.min(d.left+d.width-l,t.clientX)),y:Math.max(l,Math.min(d.height-d.bottomInset-l,t.clientY)),since:performance.now(),lastX:t.clientX,lastY:t.clientY,startX:t.clientX,flick:0},ie.style.left=Y.x+"px",ie.style.top=Y.y+"px"',
    replacement: 'Y={id:t.pointerId,x:t.clientX,y:t.clientY,since:performance.now(),lastX:t.clientX,lastY:t.clientY,startX:t.clientX,flick:0},ie.style.left=Math.max(d.left+l,Math.min(d.left+d.width-l,t.clientX))+"px",ie.style.top=Math.max(l,Math.min(d.height-d.bottomInset-l,t.clientY))+"px"',
  },
  {
    name: "mobile-steer-window-release",
    pattern: /for\(const t of\["pointerup","pointercancel","lostpointercapture"\]\)W\.addEventListener\(t,zs,!0\);(?!for\(const t of\["pointerup","pointercancel"\]\)window\.addEventListener)/,
    replacement: 'for(const t of["pointerup","pointercancel","lostpointercapture"])W.addEventListener(t,zs,!0);for(const t of["pointerup","pointercancel"])window.addEventListener(t,a=>{(Y&&a.pointerId===Y.id||oe.has(a.pointerId)||re.has(a.pointerId)||_e.has(a.pointerId))&&zs(a)},!0);',
  },
  {
    name: "mobile-steer-zero-idle",
    pattern: "let Mt=function(){if(H.stickX=ke.x,H.stickY=ke.y,St()===1){",
    replacement: "let Mt=function(){if(!Y&&(ke.x=0,ke.y=0),H.stickX=ke.x,H.stickY=ke.y,!(se()&8)&&(H.tilt=0),St()===1){",
  },
  {
    name: "mobile-tilt-deadzone",
    pattern: 'const bs=t=>{const a=G("tilt",0),l=t.accelerationIncludingGravity;if(!a||!l||l.x===null){H.tilt=0;return}const d=screen.orientation?.angle??window.orientation|0,x=-(d===90?l.y:d===270||d===-90?-l.y:l.x);H.tilt=Math.abs(x)<=.05?0:Math.max(-1,Math.min(1,x/(a===1?11:7)))}',
    replacement: 'const bs=t=>{const a=G("tilt",0),l=t.accelerationIncludingGravity;if(!a||!(se()&8)||!l||l.x===null){H.tilt=0;return}const d=screen.orientation?.angle??window.orientation|0,x=-(d===90?l.y:d===270||d===-90?-l.y:l.x);H.tilt=Math.abs(x)<=.85?0:Math.max(-1,Math.min(1,(x-Math.sign(x)*.85)/(a===1?11:7)))}',
  },
];

export const BASE_SAMP_BRIDGE_RULES: readonly TextPatchRule[] = [
  {
    name: "drop-loose-gtaweap3-font",
    pattern: "@font-face{font-family:GTAWEAPON3;src:url('${globalThis.notsaGameUrl??\"/game\"}/gtaweap3.ttf')}",
    replacement: "",
  },
  {
    name: "be-vietnam-pro-fontface",
    pattern: ":root{--samp-scale:1;",
    replacement: '@font-face{font-family:"Be Vietnam Pro";font-weight:700;font-display:swap;src:url(/assets/fonts/be-vietnam-pro-700.woff2) format("woff2")}:root{--samp-scale:1;',
  },
  {
    name: "be-vietnam-pro-stack",
    pattern: "--samp-font:700 15px/1.4 Arial,",
    replacement: '--samp-font:700 15px/1.4 "Be Vietnam Pro",Arial,',
  },
  {
    name: "nfc-decode-incoming",
    pattern: "return e.decode(n)}function Ie(",
    replacement: 'return e.decode(n).normalize("NFC")}function Ie(',
  },
  {
    name: "cp1258-encode-outgoing",
    pattern: "l=a=>{r.push(a),e?.(a)}",
    replacement: `l=a=>{typeof a.text=="string"&&(a.text=(${cp1258})(a.text)),r.push(a),e?.(a)}`,
  },
  {
    name: "mobile-30fps-settings-default",
    pattern: 'function he(){let n="auto";try{n=(localStorage.getItem(ie)??"auto").toLowerCase()}catch{}',
    replacement: `function he(){let n="auto";try{n=(localStorage.getItem(ie)??(${IS_TOUCH_OR_IOS_SAFE_EXPR}?"30":"60")).toLowerCase()}catch{}`,
  },
];

export const CEF_PRECONNECT_RULES: readonly TextPatchRule[] = [
  {
    name: "cef-preconnect-helper",
    pattern: /if\(globalThis\.notsaRelayBlocked\)return r\.map\.set\(t,\{ws:null,rx:\[\],tx:\[\],state:3\}\),t;const ([a-z])=\(o,l\)=>\{/,
    replacement: (_m: string, closeFn: string) =>
      `if(globalThis.notsaRelayBlocked)return r.map.set(t,{ws:null,rx:[],tx:[],state:3}),t;const _cefPre=()=>{if(/[?&]proto=/.test(n))return;const _u=/[?&]resume=/.test(n)?n.replace(/([?&])resume=([^&]*)/,"$1proto=cef&game=$2"):n+(n.includes("?")?"&":"?")+"proto=cef";setTimeout(()=>{const _e=r.map.get(t);if(!_e||(_e.worker?Atomics.load(_e.ctl,0):_e.state)!==1)return;globalThis.notsaCef?.connect(_u)},100)};const ${closeFn}=(o,l)=>{`,
  },
  {
    name: "cef-preconnect-worker-open-signal",
    pattern: "ws.onopen = () => { Atomics.store(ctl, 0, 1); for (const d of pending)",
    replacement: "ws.onopen = () => { Atomics.store(ctl, 0, 1); postMessage({ type: 'open' }); for (const d of pending)",
  },
  {
    name: "cef-preconnect-worker-dispatch",
    pattern: /u\.onmessage=([a-z])=>\{\1\.data\.type==="closed"&&([a-z])\(\1\.data\.code,\1\.data\.reason\)\};/,
    replacement: (_m: string, evVar: string, closeFn: string) =>
      `u.onmessage=${evVar}=>{${evVar}.data.type==="open"?_cefPre():${evVar}.data.type==="closed"&&${closeFn}(${evVar}.data.code,${evVar}.data.reason)};`,
  },
  {
    name: "cef-preconnect-fallback-ws",
    pattern: /([a-z])\.ws\.onopen=\(\)=>\{\1\.state=1;for\(const o of \1\.tx\)\1\.ws\.send\(o\);\1\.tx=\[\]\},/,
    replacement: (_m: string, entryVar: string) =>
      `${entryVar}.ws.onopen=()=>{${entryVar}.state=1;for(const o of ${entryVar}.tx)${entryVar}.ws.send(o);${entryVar}.tx=[];_cefPre()},`,
  },
];

export const CVS_ENGINE_JS_RULES: readonly TextPatchRule[] = [
  {
    name: "expose-wasm-cvs-bridge",
    pattern: "wasmExports=o.exports,wasmExports=Asyncify.instrumentWasmExports(wasmExports),assignWasmExports(wasmExports),wasmExports",
    replacement:
      'wasmExports=o.exports,wasmExports=Asyncify.instrumentWasmExports(wasmExports),assignWasmExports(wasmExports),globalThis.__gtavlcWasm=(()=>{const _isReading=()=>Boolean(globalThis.notsaWait&&typeof globalThis.notsaWait.what==="string"&&globalThis.notsaWait.what.startsWith("read "));const _isFrameIdle=()=>!globalThis.notsaEngineDead&&!_isReading()&&(typeof Asyncify==="undefined"||(!Asyncify.state&&(!Asyncify.currData||/^(?:frame |animation frame)/.test(globalThis.notsaWait?.what||""))));return{rawExports:o.exports,exports:wasmExports,getU8:()=>HEAPU8,getU16:()=>HEAPU16,getU32:()=>HEAPU32,getF32:()=>HEAPF32,isIdle:_isFrameIdle,isFrameIdle:_isFrameIdle,isReading:_isReading}})(),wasmExports',
  },
];

export const BASE_ENGINE_JS_RULES: readonly TextPatchRule[] = [
  {
    name: "ios-touch-screen-main",
    pattern: 'function IsTouchScreenMain(){try{return matchMedia("(pointer: coarse)").matches?1:0}catch{return 0}}',
    replacement: `function IsTouchScreenMain(){try{return ${IS_TOUCH_OR_IOS_SAFE_EXPR}?1:0}catch{return 0}}`,
  },
  {
    name: "mobile-openal-equalpower-panner",
    pattern: 't&&t.panner&&(t.panner.panningModel="HRTF")',
    replacement: 't&&t.panner&&(t.panner.panningModel=(typeof IsTouchScreenMain==="function"&&IsTouchScreenMain())?"equalpower":"HRTF")',
  },
  {
    name: "mobile-openal-equalpower-global",
    pattern: 'r.panningModel=e.context.hrtf?"HRTF":"equalpower"',
    replacement: 'r.panningModel=e.context.hrtf&&!(typeof IsTouchScreenMain==="function"&&IsTouchScreenMain())?"HRTF":"equalpower"',
  },
  {
    name: "samp-font-scratch-canvas-init",
    pattern: 'const y=new OffscreenCanvas(16,16).getContext("2d");',
    replacement:
      'const y=(()=>{if(typeof document<"u"){const _c=globalThis.__sampFontMeasureCanvas||(globalThis.__sampFontMeasureCanvas=document.createElement("canvas"));_c.width=16;_c.height=16;return _c.getContext("2d")}return new OffscreenCanvas(16,16).getContext("2d")})();',
  },
  {
    name: "samp-font-scratch-canvas-glyphs",
    pattern: /([a-zA-Z_$][\w$]*)=new OffscreenCanvas\(Math\.max\(1,([a-zA-Z_$][\w$]*)\),Math\.max\(1,([a-zA-Z_$][\w$]*)\.cell\)\)/,
    replacement:
      '$1=(()=>{const _w=Math.max(1,$2),_h=Math.max(1,$3.cell);if(typeof document<"u"){const _c=globalThis.__sampFontGlyphCanvas||(globalThis.__sampFontGlyphCanvas=document.createElement("canvas"));_c.width=_w;_c.height=_h;return _c}return new OffscreenCanvas(_w,_h)})()',
  },
  {
    name: "safari-3d-text-combining-marks",
    pattern: "h[y]={ch:S.ch,left:A,w:Math.max(1,A+Math.ceil(S.right*m*v)+1),adv:Math.round(S.adv*m*v)}",
    replacement: "h[y]=S.adv>0&&/^\\p{M}$/u.test(S.ch)?{ch:S.ch,dx:-S.adv*m,left:A,w:A+1,adv:0}:{ch:S.ch,dx:0,left:A,w:Math.max(1,A+Math.ceil(S.right*m*v)+1),adv:Math.round(S.adv*m*v)}",
  },
  { name: "safari-3d-text-filltext-dx", pattern: ".fillText(g.ch,0,0)", replacement: ".fillText(g.ch,g.dx,0)" },
  {
    name: "default-fps-cap",
    pattern: 'return localStorage.removeItem("notsa.vsync"),localStorage.removeItem("notsa.fpslimit"),t===null?0:(stringToUTF8(t,e,r),1)',
    replacement: 'return localStorage.removeItem("notsa.vsync"),localStorage.removeItem("notsa.fpslimit"),t===null&&!new URLSearchParams(location.search).get("fpslimit")&&(t=IsTouchScreenMain()?"30":"60"),t===null?0:(stringToUTF8(t,e,r),1)',
  },
  {
    name: "monotonic-clock-clamp",
    pattern: "_emscripten_get_now=()=>performance.now()",
    replacement: "_emscripten_get_now=(()=>{let _l=performance.now(),_o=0;return globalThis.__gtavlcNow=()=>{const _n=performance.now(),_d=_n-_l;_l=_n;if(_d>2500)_o+=_d-100;return _n-_o}})()",
  },
  {
    name: "drop-frame-pace-spin-1",
    pattern: "for(let n=e;n>2.5;n=r-performance.now())await notsaUntilPageGone(notsaSleepUpTo(n-1.5));for(;performance.now()<r;)await notsaUntilPageGone(notsaTurn());",
    replacement: "for(let n=e;n>2;n=r-performance.now())await notsaUntilPageGone(notsaSleepUpTo(n));",
  },
  {
    name: "drop-frame-pace-spin-2",
    pattern: "let t=e-performance.now();const n=globalThis.notsaWait={what:`frame pace ${t.toFixed(1)} ms`,since:performance.now()};if(r){for(;t>5;)await notsaUntilPageGone(notsaSleepUpTo(t-4)),t=e-performance.now();for(;performance.now()<e;)await notsaUntilPageGone(notsaTurn())}else for(;t>1;t=e-performance.now())await notsaUntilPageGone(notsaSleepUpTo(t));",
    replacement: "const _now=()=>globalThis.__gtavlcNow?globalThis.__gtavlcNow():performance.now();let t=e-_now();const n=globalThis.notsaWait={what:`frame pace ${t.toFixed(1)} ms`,since:performance.now()};for(;t>2;t=e-_now())await notsaUntilPageGone(notsaSleepUpTo(t));",
  },
  {
    name: "drop-frame-pace-spin-3",
    pattern: "let t=e-performance.now();if(r){for(;t>5;)await notsaUntilPageGone(notsaSleepUpTo(t-4)),t=e-performance.now();for(;performance.now()<e;)await notsaUntilPageGone(notsaTurn())}else for(;t>1;t=e-performance.now())await notsaUntilPageGone(notsaSleepUpTo(t));",
    replacement: "const _now=()=>globalThis.__gtavlcNow?globalThis.__gtavlcNow():performance.now();let t=e-_now();for(;t>2;t=e-_now())await notsaUntilPageGone(notsaSleepUpTo(t));",
  },
  {
    name: "finite-hz-probe",
    pattern: /n=document\.hidden\?0:o,requestAnimationFrame\(([a-z])\)\};requestAnimationFrame\(\1\)/,
    replacement: 'n=document.hidden?0:o;++e._c<120&&(t.length<40||!e.hz)?requestAnimationFrame($1):e._r=0};const _rp=()=>{if(!document.hidden&&!e._r){e._r=1;e._c=0;t.length=0;n=0;requestAnimationFrame($1)}};addEventListener("resize",_rp);document.addEventListener("visibilitychange",_rp);e._r=1;e._c=0;requestAnimationFrame($1)',
  },
  {
    name: "raknet-touch-interval-worker",
    pattern: 'postMessage(0); }, 5);"',
    replacement: 'postMessage(0); }, "+(IsTouchScreenMain()?16:5)+");"',
  },
  {
    name: "raknet-touch-interval-main",
    pattern: "setInterval(()=>{ABORT||_resamp_web_pump_rakpeers()},5)",
    replacement: "setInterval(()=>{ABORT||_resamp_web_pump_rakpeers()},IsTouchScreenMain()?16:5)",
  },
  {
    name: "openal-mobile-queue-interval",
    pattern: "AL={QUEUE_INTERVAL:25,QUEUE_LOOKAHEAD:.1,",
    replacement: `AL={QUEUE_INTERVAL:${IS_TOUCH_OR_IOS_SAFE_EXPR}?50:25,QUEUE_LOOKAHEAD:${IS_TOUCH_OR_IOS_SAFE_EXPR}?.16:.1,`,
  },
  {
    name: "openal-schedule-context-guard",
    pattern: 'scheduleContextAudio:e=>{if(!(MainLoop.timingMode===1&&document.visibilityState!="visible"))for(var r in e.sources)AL.scheduleSourceAudio(e.sources[r])}',
    replacement: 'scheduleContextAudio:e=>{if(document.hidden||globalThis.__gtavlcEco||e.audioCtx?.state!=="running")return;for(var r in e.sources)AL.scheduleSourceAudio(e.sources[r])}',
  },
  {
    name: "openal-schedule-source-guard",
    pattern: 'scheduleSourceAudio:(e,r)=>{if(!(MainLoop.timingMode===1&&document.visibilityState!="visible")&&e.state===4114){',
    replacement: 'scheduleSourceAudio:(e,r)=>{if(!document.hidden&&!globalThis.__gtavlcEco&&e.context?.audioCtx?.state==="running"&&e.state===4114){',
  },
  {
    name: "openal-visibility-eco-sync",
    pattern: /(?:if\(typeof document<"u"\)\{const _syncAl=.{0,1200}?\})?var u=\{deviceId:e,id:AL\.newId\(\),attrs:n,audioCtx:l,/,
    replacement: 'if(typeof document<"u"){const _syncAl=()=>{if(l.state==="closed")return;if(document.hidden||globalThis.__gtavlcEco)l.suspend?.().catch?.(()=>{});else if(l.state!=="running")l.resume?.().catch?.(()=>{})};document.addEventListener("visibilitychange",_syncAl);document.addEventListener("gtavlc:eco",_syncAl);document.addEventListener("gtavlc:audio-resume",_syncAl);if(typeof window<"u")for(const _ev of["pointerdown","touchend","click","keydown"])window.addEventListener(_ev,()=>{if(!document.hidden&&!globalThis.__gtavlcEco&&l.state!=="running"&&l.state!=="closed")l.resume?.().catch?.(()=>{})},{capture:!0,passive:!0});l.addEventListener?.("statechange",()=>{if(l.state==="running"&&!document.hidden&&!globalThis.__gtavlcEco&&typeof u<"u")AL.scheduleContextAudio?.(u)})}var u={deviceId:e,id:AL.newId(),attrs:n,audioCtx:l,',
  },
  {
    name: "sab-ring-bulk-copy-write",
    pattern: "for (let i = 0; i < len; i++) data[(p + i) & (N - 1)] = d[i];",
    replacement: "const f = Math.min(len, N - p); data.set(d.subarray(0, f), p); if (f < len) data.set(d.subarray(f), 0);",
  },
  {
    name: "sab-ring-bulk-copy-read",
    pattern: /for\(let p=0;p<m;p\+\+\)HEAPU8\[r\+p\]=l\[([a-z])\+p&c\];/,
    replacement: "const _f=Math.min(m,n.N-$1);HEAPU8.set(l.subarray($1,$1+_f),r);if(_f<m)HEAPU8.set(l.subarray(0,m-_f),r+_f);",
  },
  {
    name: "webgl2-register-context",
    pattern: "registerContext:(e,r)=>{var t=GL.getNewId(GL.contexts),n={handle:t,attributes:r,version:r.majorVersion,GLctx:e};",
    replacement: 'registerContext:(e,r)=>{var t=GL.getNewId(GL.contexts),n={handle:t,attributes:r,version:r.majorVersion,GLctx:e};e._sc=GL._rc();GL._wireCtx(e);e.canvas?.addEventListener?.("webglcontextrestored",()=>{e._sc=GL._rc()});',
  },
  {
    name: "webgl2-state-cache-and-eco",
    pattern: "GL={counter:1,",
    replacement: 'GL={_rc:()=>({prog:-1,vao:-1,at:33984,t2d:new Int32Array(32).fill(-1),cap:Object.create(null),dm:-1,df:-1,cf:-1,ff:-1,bs:-1,bd:-1,bsa:-1,bda:-1,vx:NaN,vy:NaN,vw:NaN,vh:NaN,sx:NaN,sy:NaN,sw:NaN,sh:NaN,cm:-1,fbD:0,fbR:0,eqR:-1,eqA:-1}),_noop:()=>{},_ecoCtxs:[],_applyEco:(e,on)=>{const ms=["drawArrays","drawElements","drawArraysInstanced","drawElementsInstanced","drawRangeElements","clear","blitFramebuffer"];if(on){if(e._ecoOrig)return;const o=Object.create(null);for(const m of ms)if(typeof e[m]==="function"){o[m]=e[m];e[m]=GL._noop}e._ecoOrig=o}else if(e._ecoOrig){for(const m in e._ecoOrig)e[m]=e._ecoOrig[m];e._ecoOrig=null}},_wireCtx:e=>{if(e._wired)return;e._wired=1;if(typeof e.bindFramebuffer==="function"){const bf=e.bindFramebuffer.bind(e);e.bindFramebuffer=(t,fb)=>{const n=fb??null,s=e._sc;if(s){if(t===36160){if(s.fbD===n&&s.fbR===n)return;s.fbD=s.fbR=n}else if(t===36009){if(s.fbD===n)return;s.fbD=n}else if(t===36008){if(s.fbR===n)return;s.fbR=n}}return bf(t,n)}}if(typeof e.deleteFramebuffer==="function"){const df=e.deleteFramebuffer.bind(e);e.deleteFramebuffer=fb=>{const n=fb??null,s=e._sc;if(s){if(s.fbD===n)s.fbD=0;if(s.fbR===n)s.fbR=0}return df(fb)}}if(typeof e.blendEquation==="function"){const be=e.blendEquation.bind(e);e.blendEquation=m=>{const s=e._sc;if(s){if(s.eqR===m&&s.eqA===m)return;s.eqR=s.eqA=m}return be(m)}}if(typeof e.blendEquationSeparate==="function"){const bes=e.blendEquationSeparate.bind(e);e.blendEquationSeparate=(r,a)=>{const s=e._sc;if(s){if(s.eqR===r&&s.eqA===a)return;s.eqR=r;s.eqA=a}return bes(r,a)}}GL._ecoCtxs.push(e);if(globalThis.__gtavlcEco)GL._applyEco(e,!0);if(!GL._ecoWired&&typeof document<"u"){GL._ecoWired=1;document.addEventListener("gtavlc:eco",()=>{const on=!!globalThis.__gtavlcEco;for(const c of GL._ecoCtxs)GL._applyEco(c,on)})}},counter:1,',
  },
  {
    name: "gl-active-texture-cache",
    pattern: "_emscripten_glActiveTexture=e=>GLctx.activeTexture(e)",
    replacement: "_emscripten_glActiveTexture=e=>{var s=GLctx._sc;if(s){if(s.at===e)return;s.at=e}GLctx.activeTexture(e)}",
  },
  {
    name: "gl-bind-texture-cache",
    pattern: "_emscripten_glBindTexture=(e,r)=>{GLctx.bindTexture(e,GL.textures[r])}",
    replacement: "_emscripten_glBindTexture=(e,r)=>{var s=GLctx._sc;if(s&&e===3553){var u=s.at-33984;if(u>=0&&u<32){if(s.t2d[u]===r)return;s.t2d[u]=r}}GLctx.bindTexture(e,GL.textures[r])}",
  },
  {
    name: "gl-bind-vao-cache",
    pattern: "_emscripten_glBindVertexArray=e=>{GLctx.bindVertexArray(GL.vaos[e])}",
    replacement: "_emscripten_glBindVertexArray=e=>{var s=GLctx._sc;if(s){if(s.vao===e)return;s.vao=e}GLctx.bindVertexArray(GL.vaos[e])}",
  },
  {
    name: "gl-use-program-cache",
    pattern: "_emscripten_glUseProgram=e=>{e=GL.programs[e],GLctx.useProgram(e),GLctx.currentProgram=e}",
    replacement: "_emscripten_glUseProgram=e=>{var s=GLctx._sc;if(s){if(s.prog===e)return;s.prog=e}e=GL.programs[e],GLctx.useProgram(e),GLctx.currentProgram=e}",
  },
  {
    name: "gl-enable-cache",
    pattern: "_emscripten_glEnable=e=>GLctx.enable(e)",
    replacement: "_emscripten_glEnable=e=>{var s=GLctx._sc;if(s){if(s.cap[e]===1)return;s.cap[e]=1}GLctx.enable(e)}",
  },
  {
    name: "gl-disable-cache",
    pattern: "_emscripten_glDisable=e=>GLctx.disable(e)",
    replacement: "_emscripten_glDisable=e=>{var s=GLctx._sc;if(s){if(s.cap[e]===0)return;s.cap[e]=0}GLctx.disable(e)}",
  },
  {
    name: "gl-depth-mask-cache",
    pattern: "_emscripten_glDepthMask=e=>{GLctx.depthMask(!!e)}",
    replacement: "_emscripten_glDepthMask=e=>{var v=e?1:0,s=GLctx._sc;if(s){if(s.dm===v)return;s.dm=v}GLctx.depthMask(!!v)}",
  },
  {
    name: "gl-depth-func-cache",
    pattern: "_emscripten_glDepthFunc=e=>GLctx.depthFunc(e)",
    replacement: "_emscripten_glDepthFunc=e=>{var s=GLctx._sc;if(s){if(s.df===e)return;s.df=e}GLctx.depthFunc(e)}",
  },
  {
    name: "gl-cull-face-cache",
    pattern: "_emscripten_glCullFace=e=>GLctx.cullFace(e)",
    replacement: "_emscripten_glCullFace=e=>{var s=GLctx._sc;if(s){if(s.cf===e)return;s.cf=e}GLctx.cullFace(e)}",
  },
  {
    name: "gl-front-face-cache",
    pattern: "_emscripten_glFrontFace=e=>GLctx.frontFace(e)",
    replacement: "_emscripten_glFrontFace=e=>{var s=GLctx._sc;if(s){if(s.ff===e)return;s.ff=e}GLctx.frontFace(e)}",
  },
  {
    name: "gl-blend-func-cache",
    pattern: "_emscripten_glBlendFunc=(e,r)=>GLctx.blendFunc(e,r)",
    replacement: "_emscripten_glBlendFunc=(e,r)=>{var s=GLctx._sc;if(s){if(s.bs===e&&s.bd===r&&s.bsa===e&&s.bda===r)return;s.bs=s.bsa=e;s.bd=s.bda=r}GLctx.blendFunc(e,r)}",
  },
  {
    name: "gl-blend-func-separate-cache",
    pattern: "_emscripten_glBlendFuncSeparate=(e,r,t,n)=>GLctx.blendFuncSeparate(e,r,t,n)",
    replacement: "_emscripten_glBlendFuncSeparate=(e,r,t,n)=>{var s=GLctx._sc;if(s){if(s.bs===e&&s.bd===r&&s.bsa===t&&s.bda===n)return;s.bs=e;s.bd=r;s.bsa=t;s.bda=n}GLctx.blendFuncSeparate(e,r,t,n)}",
  },
  {
    name: "gl-viewport-cache",
    pattern: "_emscripten_glViewport=(e,r,t,n)=>GLctx.viewport(e,r,t,n)",
    replacement: "_emscripten_glViewport=(e,r,t,n)=>{var s=GLctx._sc;if(s){if(s.vx===e&&s.vy===r&&s.vw===t&&s.vh===n)return;s.vx=e;s.vy=r;s.vw=t;s.vh=n}GLctx.viewport(e,r,t,n)}",
  },
  {
    name: "gl-viewport-fullscreen-invalidate",
    pattern: "e.GLctxObject&&e.GLctxObject.GLctx.viewport(",
    replacement: "e.GLctxObject&&(e.GLctxObject.GLctx._sc&&(e.GLctxObject.GLctx._sc.vx=NaN),e.GLctxObject.GLctx).viewport(",
    replaceAll: true,
  },
  {
    name: "gl-scissor-cache",
    pattern: "_emscripten_glScissor=(e,r,t,n)=>GLctx.scissor(e,r,t,n)",
    replacement: "_emscripten_glScissor=(e,r,t,n)=>{var s=GLctx._sc;if(s){if(s.sx===e&&s.sy===r&&s.sw===t&&s.sh===n)return;s.sx=e;s.sy=r;s.sw=t;s.sh=n}GLctx.scissor(e,r,t,n)}",
  },
  {
    name: "gl-color-mask-cache",
    pattern: "_emscripten_glColorMask=(e,r,t,n)=>{GLctx.colorMask(!!e,!!r,!!t,!!n)}",
    replacement: "_emscripten_glColorMask=(e,r,t,n)=>{var m=(e?1:0)|(r?2:0)|(t?4:0)|(n?8:0),s=GLctx._sc;if(s){if(s.cm===m)return;s.cm=m}GLctx.colorMask(!!e,!!r,!!t,!!n)}",
  },
  {
    name: "gl-mobile-anisotropy-cap",
    pattern: "_emscripten_glTexParameterf=(e,r,t)=>GLctx.texParameterf(e,r,t)",
    replacement: '_emscripten_glTexParameterf=(e,r,t)=>{if(r===34046&&t>2&&typeof IsTouchScreenMain=="function"&&IsTouchScreenMain())t=2;GLctx.texParameterf(e,r,t)}',
  },
  {
    name: "gl-delete-texture-invalidate",
    pattern: /(GLctx\.deleteTexture\([a-z]\),[a-z]\.name=0,GL\.textures\[n\]=null)/,
    replacement: "$1,GLctx._sc?.t2d.fill(-1)",
  },
  {
    name: "gl-delete-program-invalidate",
    pattern: "GLctx.deleteProgram(r),r.name=0,GL.programs[e]=null",
    replacement: "GLctx.deleteProgram(r),r.name=0,GL.programs[e]=null,GLctx._sc&&GLctx._sc.prog===e&&(GLctx._sc.prog=-1)",
  },
  {
    name: "gl-delete-vao-invalidate",
    pattern: "GLctx.deleteVertexArray(GL.vaos[n]),GL.vaos[n]=null",
    replacement: "GLctx.deleteVertexArray(GL.vaos[n]),GL.vaos[n]=null,GLctx._sc&&GLctx._sc.vao===n&&(GLctx._sc.vao=-1)",
  },
  {
    name: "disable-audioplugin-default",
    pattern: 'function audioplugin_js_enabled(){if(Module.sampAudioPlugin===!1)return 0;try{return new URLSearchParams(location.search).get("audioplugin")==="0"?0:1}catch{return 1}}',
    replacement: 'function audioplugin_js_enabled(){try{return new URLSearchParams(location.search).get("audioplugin")==="1"?1:0}catch{return 0}}',
  },
  {
    name: "mobile-samp-font-boost",
    pattern: /globalThis\.sampFontSetup=\(([a-zA-Z_$][\w$]*),([a-zA-Z_$][\w$]*),([a-zA-Z_$][\w$]*),([a-zA-Z_$][\w$]*),([a-zA-Z_$][\w$]*)\)=>\{(?!if\(typeof globalThis\.matchMedia)/,
    replacement: (_m: string, face: string, h: string, w: string, weight: string, italic: string) =>
      `globalThis.sampFontSetup=(${face},${h},${w},${weight},${italic})=>{if(typeof globalThis.matchMedia==="function"&&(globalThis.matchMedia("(pointer:coarse)").matches||globalThis.innerHeight<540)){const _a=Math.abs(${h})||16,_s=Math.min(38,Math.max(19,Math.round(_a*1.55)));${h}=${h}<0?-_s:_s;if(${w}>0)${w}=Math.round(${w}*(_s/_a));${weight}=Math.max(700,${weight}||400);}`,
  },
];

// Car radio stations are ~930 MB of Ogg the client fetches and decodes when a player enters a car,
// which stutters the game: served empty, the client reads nothing and the radio stays silent.
export function silenceRadioManifest(json: string): string {
  const manifest: unknown = JSON.parse(json, (_key, value: unknown) =>
    typeof value === "object" && value !== null && "group" in value && value.group === "radio"
      ? { ...value, size: 0 }
      : value,
  );
  return JSON.stringify(manifest);
}

// Oversized SAMP/custom.img mod packs (e.g. 15-24 MB starter-bike DFFs and 2000px NPOT TXDs)
// exhaust mobile/iOS CStreaming & WebGL memory budgets; zeroing its size falls back cleanly to vanilla models.
export function stripCustomImgManifest(json: string): string {
  const manifest: unknown = JSON.parse(json, (_key, value: unknown) =>
    typeof value === "object" &&
    value !== null &&
    "path" in value &&
    typeof value.path === "string" &&
    value.path.toLowerCase() === "samp/custom.img"
      ? { ...value, size: 0 }
      : value,
  );
  return JSON.stringify(manifest);
}

function buildQuickMenuReplacement(items: readonly QuickMenuItem[]): string {
  const entries = items.map(
    (item) => `{id:${JSON.stringify(item.id)},label:${JSON.stringify(item.label)},icon:K.${item.icon},onPress:${item.onPressExpr}}`,
  );
  const stock = [
    '{id:"game",label:"Game menu",icon:K.game,onPress:()=>t.gameMenu()}',
    '{id:"settings",label:"Settings",icon:K.settings,onPress:i}',
    '{id:"players",label:"Players",icon:K.players,onPress:()=>t.players()}',
    "...t.serverItems()",
  ];
  return `o=()=>e.menu.set([${[...entries, ...stock].join(",")}]);`;
}

function buildBrandRules(brand: WebClientBrand): TextPatchRule[] {
  const suffix = brand.buildIdSuffix ?? "";
  const buildIdPattern = suffix
    ? new RegExp(`(<meta name="notsa-build" content="[^"]*?)(?:-radio-off-tones(?:-cool\\d+)?)*(?:${escapeRegex(suffix)})*"`)
    : /(<meta name="notsa-build" content="[^"]*?)(?:-radio-off-tones(?:-cool\d+)?)*"/;
  return [
    { name: "title-brand", pattern: "<title>SA-MP</title>", replacement: `<title>${brand.name}</title>` },
    {
      name: "boot-h1-brand",
      pattern: /aria-label="Polski Mega Serwer">[\s\S]*?<\/h1>/,
      replacement: `aria-label="${brand.name}">${brand.bootMarkHtml}</h1>`,
    },
    { name: "brand-text-replace", pattern: "Polski Mega Serwer", replacement: brand.name, replaceAll: true },
    {
      name: "build-id-suffix",
      pattern: buildIdPattern,
      replacement: `$1-radio-off-tones-cool14${suffix}"`,
    },
  ];
}

function buildHeadInjection(profile: WebClientProfile, relayOrigin: string | null): string {
  const parts: string[] = [
    profile.bootThemeCss ?? DEFAULT_BOOT_THEME,
    inlineSharedShimTag("runtime-bridge.js"),
    inlineSharedShimTag("mobile-gl-shim.js"),
  ];
  if (profile.enableCrashTelemetry !== false) {
    parts.push(inlineSharedShimTag("crash-telemetry-shim.js"));
  }
  parts.push(inlineSharedShimTag("wake-lock-shim.js"));
  if (profile.enableDesktopChatScale !== false) {
    parts.push(inlineSharedShimTag("desktop-chat-scale-shim.js"));
  }
  if (profile.enableEcoOverlay !== false) {
    parts.push(inlineSharedShimTag("eco-mode-shim.js"));
  }
  if (profile.enableCustomVehicles) {
    parts.push(inlineSharedShimTag("cvs-vehicle-shim.js"));
  }
  const extra = profile.extraHeadHtml?.({ relayOrigin }) ?? "";
  if (extra) parts.push(extra);
  return parts.join("");
}

/** Creates a reusable browser-client patcher bound to a game-mode profile (DayS, GTAVLC, etc.). */
export function createClientPatcher(profile: WebClientProfile): ClientPatcher {
  const launcherRules: readonly TextPatchRule[] = [
    ...BASE_LAUNCHER_HTML_RULES,
    ...buildBrandRules(profile.brand),
    ...(profile.extraLauncherRules ?? []),
  ];

  const passthroughBase =
    ".su-layer>.su-chat{pointer-events:none}.su-chat-view,.su-chat-input,.gh-chat-tabs,.su-menu .samp-icon-box,.su-menu-item{pointer-events:auto}.su-menu{display:flex;align-items:flex-start;gap:6px;margin-top:6px;pointer-events:none}";
  const sampBridgeRules: readonly TextPatchRule[] = [
    ...BASE_SAMP_BRIDGE_RULES,
    ...(profile.quickMenuItems && profile.quickMenuItems.length > 0
      ? [
          {
            name: "quick-menu-shortcuts",
            pattern:
              'o=()=>e.menu.set([{id:"game",label:"Game menu",icon:K.game,onPress:()=>t.gameMenu()},{id:"settings",label:"Settings",icon:K.settings,onPress:i},{id:"players",label:"Players",icon:K.players,onPress:()=>t.players()},...t.serverItems()]);',
            replacement: buildQuickMenuReplacement(profile.quickMenuItems),
          },
        ]
      : []),
    {
      name: "chat-menu-passthrough-css",
      pattern: ".su-menu{display:flex;align-items:flex-start;gap:6px;margin-top:6px}",
      replacement: `${profile.extraBridgeCss ?? ""}${passthroughBase}`,
    },
    ...(profile.extraSampBridgeRules ?? []),
  ];

  const engineJsRules: readonly TextPatchRule[] = [
    ...BASE_ENGINE_JS_RULES,
    ...(profile.enableCefPreconnect ? CEF_PRECONNECT_RULES : []),
    ...(profile.enableCustomVehicles ? CVS_ENGINE_JS_RULES : []),
    ...(profile.extraEngineJsRules ?? []),
  ];

  const optionalPrefix = profile.optionalSampBridgeRulePrefix;

  return {
    profile,
    launcherRules,
    sampBridgeRules,
    engineJsRules,

    patchLauncherHtml(html, { relayOrigin = null } = {}) {
      const cleaned =
        profile.stripUpstreamTelemetry === false
          ? html
          : html
              .replace(/<link rel="preconnect" href="https:\/\/cdn\.samp\.gg" crossorigin>/, "")
              .replace(/<meta name="notsa-sentry" content="[^"]*">/, "");
      const withHead = replaceLauncherHead(cleaned, buildHeadInjection(profile, relayOrigin));
      return applyPatchRules(withHead, launcherRules).output;
    },

    patchSampBridgeJs(js) {
      const patched = applyPatchRules(js, sampBridgeRules);
      if (optionalPrefix) {
        const isOptional = (name: string) => name.startsWith(optionalPrefix);
        if (patched.counts.some(({ name, matches }) => isOptional(name) && matches !== 1)) {
          return applyPatchRules(js, sampBridgeRules.filter(({ name }) => !isOptional(name))).output;
        }
      }
      return patched.output;
    },

    patchEngineJs(js) {
      return applyPatchRules(js, engineJsRules).output;
    },

    silenceRadioManifest,
    stripCustomImgManifest,
  };
}
