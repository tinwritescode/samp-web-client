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
    readonly extraHeadHtml?: (ctx: {
        readonly relayOrigin: string | null;
    }) => string;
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
    patchLauncherHtml(html: string, options?: {
        readonly relayOrigin?: string | null;
    }): string;
    patchSampBridgeJs(js: string): string;
    patchEngineJs(js: string): string;
    silenceRadioManifest(json: string): string;
    stripCustomImgManifest(json: string): string;
}
/** Applies declarative text patch rules sequentially and records per-rule match counts for upstream upgrade diagnostics. */
export declare function applyPatchRules(source: string, rules: readonly TextPatchRule[]): PatchApplyResult;
/** Runs patch rules and throws if any expected rule failed to match (for upstream build validation). */
export declare function verifyPatchRules(source: string, rules: readonly TextPatchRule[], label: string): string;
/** Lazily reads a lintable shared browser shim from `@tinwritescode/samp-web-client/shims` and caches it in memory. */
export declare function loadSharedShim(filename: string): string;
/** Wraps a shared shim from this package in an inline `<script>` tag. */
export declare function inlineSharedShimTag(filename: string): string;
/** Helper to read and inline a mode-specific browser shim from a caller-provided directory. */
export declare function createShimLoader(shimsDir: string): {
    loadBrowserShim(filename: string): string;
    inlineShimTag(filename: string): string;
};
/**
 * A CEF iframe's page as a regex literal for the game page's scripts: `/cef/<page>/` on the CEF UI origin, or the same
 * path behind sampbridge's `/cefhttp/<host:port>` proxy (an http page on an https site).
 */
export declare const cefPagePattern: (page: string) => string;
export declare const DEFAULT_BOOT_THEME = "<style>\n#boot{--boot-fg:#f6f0ff;--boot-muted:rgba(246,240,255,.7);--boot-faint:rgba(246,240,255,.42);--boot-from:#d8b4fe;--boot-to:#7c3aed;--boot-track:rgba(246,240,255,.12);background:radial-gradient(ellipse 80% 60% at 72% 48%,#3b0d6b,#12061f 60%,#07030d);place-items:stretch start;padding:0}\n#boot:before{content:\"\";position:absolute;left:72%;top:50%;width:44vmin;height:44vmin;margin:-44vmin 0 0 -22vmin;border-radius:50%;background:linear-gradient(180deg,#fdf4ff,#f0abfc 30%,#c026d3 62%,#6d28d9);-webkit-mask:linear-gradient(#000 52%,transparent 52% 56%,#000 56% 64%,transparent 64% 69%,#000 69% 76%,transparent 76% 82%,#000 82% 87%,transparent 87% 94%,#000 94%);mask:linear-gradient(#000 52%,transparent 52% 56%,#000 56% 64%,transparent 64% 69%,#000 69% 76%,transparent 76% 82%,#000 82% 87%,transparent 87% 94%,#000 94%);filter:drop-shadow(0 0 40px rgba(232,121,249,.55))}\n#boot:after{content:\"\";position:absolute;left:-60%;right:-60%;top:50%;height:70%;background-image:linear-gradient(rgba(232,121,249,.55) 1px,transparent 1px),linear-gradient(90deg,rgba(232,121,249,.55) 1px,transparent 1px);background-size:72px 72px;transform:perspective(420px) rotateX(64deg);transform-origin:50% 0;-webkit-mask:linear-gradient(transparent,#000 35%);mask:linear-gradient(transparent,#000 35%);animation:boot-grid 1.4s linear infinite;pointer-events:none}\n#boot .map{filter:grayscale(1) brightness(1.2);opacity:.12}\n#boot .shade{background:linear-gradient(180deg,transparent 46%,rgba(240,171,252,.22) 50%,transparent 54%)}\n#boot .shade:after{content:\"\";position:absolute;inset:0;background:repeating-linear-gradient(0deg,rgba(255,255,255,.03) 0 1px,transparent 1px 3px)}\n#boot .glow{left:72%;top:50%;width:90vmin;height:90vmin;margin:-45vmin 0 0 -45vmin;background:radial-gradient(circle,rgba(217,70,239,.3),transparent 60%)}\n#boot .legal{z-index:2;left:auto;right:max(16px,env(safe-area-inset-right));max-width:min(360px,40%);text-align:right}\n#boot .col{z-index:2;isolation:isolate;box-sizing:border-box;width:min(520px,100%);height:100%;justify-content:flex-end;align-items:stretch;gap:24px;padding:8vmin 104px 9vmin max(28px,6vmin)}\n#boot .col:before,#boot .col:after{content:\"\";position:absolute;inset:0;clip-path:polygon(0 0,100% 0,84% 100%,0 100%)}\n#boot .col:before{z-index:-2;right:-3px;background:linear-gradient(180deg,#f0abfc,#a855f7 45%,#22d3ee);filter:blur(.5px)}\n#boot .col:after{z-index:-1;background:linear-gradient(180deg,rgba(40,14,78,.82),rgba(14,6,28,.97) 60%);-webkit-backdrop-filter:blur(10px);backdrop-filter:blur(10px)}\n#boot .mark{font-size:clamp(52px,7.4vw,104px);line-height:.9;letter-spacing:-.03em;text-align:left;white-space:normal;color:#fff;text-shadow:0 0 18px rgba(240,171,252,.55),0 0 60px rgba(168,85,247,.45)}\n#boot .mark .mega{display:block;text-shadow:none;background:linear-gradient(90deg,#f0abfc,#c084fc,#818cf8,#22d3ee,#f0abfc);background-size:300% 100%;-webkit-background-clip:text;background-clip:text;filter:drop-shadow(0 0 22px rgba(192,132,252,.6));animation:boot-shine 5s linear infinite}\n#boot .status{gap:14px;filter:drop-shadow(0 0 10px rgba(192,132,252,.35))}\n#boot .stage span{color:var(--boot-from);font-weight:700}\n#boot .bar{height:12px;border-radius:0;clip-path:polygon(8px 0,100% 0,calc(100% - 8px) 100%,0 100%)}\n#boot .bar i{border-radius:0;box-shadow:none;background:linear-gradient(90deg,#7c3aed,#c084fc,#f0abfc)}\n#boot .steps{counter-reset:boot-step;flex-direction:column;justify-content:flex-start;gap:10px;margin:4px 0 0;font-size:11px;letter-spacing:.16em}\n#boot .steps li{counter-increment:boot-step;display:flex;align-items:center;gap:12px}\n#boot .steps li:before{content:counter(boot-step);display:grid;place-items:center;width:28px;height:22px;transform:skewX(-14deg);border:1px solid rgba(246,240,255,.24);font-size:11px;letter-spacing:0}\n#boot .steps li.done:before{background:rgba(192,132,252,.24);border-color:rgba(192,132,252,.45)}\n#boot .steps li.on:before{background:var(--boot-from);border-color:var(--boot-from);color:#1a0b33;animation:boot-pulse 1.3s ease-out infinite}\n#boot .hint{text-align:left}\n@keyframes boot-grid{to{background-position:0 72px}}\n@keyframes boot-shine{to{background-position:300% 0}}\n@keyframes boot-pulse{from{box-shadow:0 0 0 0 rgba(216,180,254,.7)}to{box-shadow:0 0 0 10px rgba(216,180,254,0)}}\n@media (max-height:520px){\n#boot .col{gap:12px;padding-top:16px;padding-bottom:16px}\n#boot .mark{font-size:clamp(30px,6vw,46px)}\n#boot .steps{flex-direction:row;gap:16px}\n}\n@media (max-width:600px){\n#boot{place-items:end stretch}\n#boot:before,#boot:after,#boot .shade,#boot .glow{top:30%}\n#boot:before{left:50%}\n#boot .col{width:100%;height:auto;gap:18px;padding:56px 20px max(24px,env(safe-area-inset-bottom))}\n#boot .col:before,#boot .col:after{clip-path:polygon(0 28px,100% 0,100% 100%,0 100%)}\n#boot .col:before{right:0;top:-3px}\n#boot .mark{font-size:clamp(44px,15vw,64px)}\n#boot .legal{top:max(14px,env(safe-area-inset-top));bottom:auto;left:16px;max-width:none;text-align:center}\n}\n@media (pointer:coarse){#bar,#hud{display:none}}\n@media (pointer:coarse){\n#boot{background:#120624;place-items:center;padding:max(16px,env(safe-area-inset-top)) max(16px,env(safe-area-inset-right)) max(16px,env(safe-area-inset-bottom)) max(16px,env(safe-area-inset-left))}\n#boot:before,#boot:after,#boot .col:before,#boot .col:after,#boot .bar:after{content:none;display:none;animation:none}\n#boot .map,#boot .shade,#boot .glow{display:none;animation:none}\n#boot .col{isolation:auto;width:min(440px,100%);height:auto;gap:14px;padding:20px;border:1px solid rgba(192,132,252,.28);border-radius:14px;background:#1b0c34}\n#boot .mark{font-size:clamp(30px,8vw,46px);text-shadow:none;opacity:1;animation:none}\n#boot .mark .mega{display:inline;color:var(--boot-from);background:none;-webkit-background-clip:border-box;background-clip:border-box;filter:none;animation:none}\n#boot .status{gap:10px;filter:none;opacity:1;animation:none}\n#boot .bar{height:8px;border-radius:999px;clip-path:none}\n#boot .bar i{border-radius:999px;background:var(--boot-from)}\n#boot .steps{flex-direction:row;flex-wrap:wrap;gap:12px}\n#boot .steps li:before{width:22px;height:20px;transform:none;border-radius:4px}\n#boot .steps li.on:before{animation:none}\n#boot .legal{top:auto;bottom:max(10px,env(safe-area-inset-bottom));left:16px;right:16px;max-width:none;text-align:center;opacity:1;animation:none}\n}\n@media (prefers-reduced-motion:reduce){#boot:after,#boot .mark .mega,#boot .steps li.on:before{animation:none}}\n</style>";
export declare const BASE_LAUNCHER_HTML_RULES: readonly TextPatchRule[];
export declare const BASE_SAMP_BRIDGE_RULES: readonly TextPatchRule[];
export declare const CEF_PRECONNECT_RULES: readonly TextPatchRule[];
export declare const CVS_ENGINE_JS_RULES: readonly TextPatchRule[];
export declare const BASE_ENGINE_JS_RULES: readonly TextPatchRule[];
export declare function silenceRadioManifest(json: string): string;
export declare function stripCustomImgManifest(json: string): string;
/** Creates a reusable browser-client patcher bound to a game-mode profile (DayS, GTAVLC, etc.). */
export declare function createClientPatcher(profile: WebClientProfile): ClientPatcher;
