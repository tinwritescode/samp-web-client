import { Hono } from "hono";
import { z } from "zod";
import { type HeaderContext } from "./http-helpers.js";
import { type ClientPatcher, type WebClientProfile } from "./patches.js";
export declare const CLIENT_FILES: readonly ["local.html", "client.wasm", "manifest.json"];
export declare const DEFAULT_MAX_ARTWORK_BYTES = 33554432;
export declare const DEFAULT_RELAY_PROXY_SECRET_HEADER = "x-gtavlc-relay-proxy-secret";
export declare const DEFAULT_RELAY_PROXY_IP_HEADER = "x-gtavlc-relay-proxy-ip";
declare const ClientCrashReportSchema: z.ZodObject<{
    kind: z.ZodEnum<{
        wasm_runtime_error: "wasm_runtime_error";
        engine_abort: "engine_abort";
        webgl_context_lost: "webgl_context_lost";
        unclean_exit_jetsam: "unclean_exit_jetsam";
        window_error: "window_error";
        unhandled_rejection: "unhandled_rejection";
    }>;
    message: z.ZodString;
    stack: z.ZodOptional<z.ZodString>;
    stage: z.ZodOptional<z.ZodString>;
    frames: z.ZodOptional<z.ZodNumber>;
    pageAgeSec: z.ZodOptional<z.ZodNumber>;
    memMaxMb: z.ZodOptional<z.ZodNumber>;
    heapUsedMb: z.ZodOptional<z.ZodNumber>;
    streamMb: z.ZodOptional<z.ZodNumber>;
    chunkCacheMb: z.ZodOptional<z.ZodNumber>;
    nick: z.ZodOptional<z.ZodString>;
    mobile: z.ZodOptional<z.ZodBoolean>;
    ios: z.ZodOptional<z.ZodBoolean>;
    gpu: z.ZodOptional<z.ZodString>;
}, z.core.$strict>;
export type ClientCrashLogEntry = z.infer<typeof ClientCrashReportSchema> & {
    readonly msg: "client_crash";
    readonly ip: string;
    readonly ua: string;
};
export interface GameClientOptions {
    readonly profile?: WebClientProfile;
    readonly patcher?: ClientPatcher;
    readonly gameDir: string | null;
    /** Writable directory for persisting pre-compressed WASM `.br` artifacts across container restarts. */
    readonly engineCacheDir?: string | null;
    /** Optional CDN/R2 origin to 301-redirect unpatched immutable packs (`s/`, `a/`, `b/`, `fonts/`). */
    readonly assetsCdnOrigin?: string | null;
    /** Optional CDN/R2 origin to 302-redirect custom `.dff`/`.txd` models (`/artwork`). */
    readonly artworkCdnOrigin?: string | null;
    /** Enable Custom-Vehicle-Samp (CVS) WASM sidecar hook + `/cvs/*` proxy routes (defaults to `profile.enableCustomVehicles ?? false`). */
    readonly enableCustomVehicles?: boolean;
    /** Zero out oversized `SAMP/custom.img` in `manifest.json` for iOS/mobile User-Agents so mobile clients fall back to vanilla models (default: `true`). */
    readonly stripCustomImgOnMobile?: boolean;
    /** Optional CDN/R2 origin to 302-redirect `/cvs/files/:name` (`.dff`/`.txd`/`.ifp`). */
    readonly cvsCdnOrigin?: string | null;
    readonly sampHost: string;
    readonly sampPort: number;
    readonly playTicket?: string | null;
    /** Optional verifier supporting short-lived HMAC-signed relay tickets in addition to static GAME_PASSWORD tickets. */
    readonly verifyPlayTicket?: (got: string, rawIp: string) => boolean;
    readonly noStore: string;
    readonly siteOrigin?: string | null;
    /** SITE_ALT_ORIGINS: second domains serving the same site, treated like `siteOrigin` for CDN, artwork CORS, and crash reports. */
    readonly siteAltOrigins?: readonly string[];
    /** RELAY_ORIGIN's relay as a ws(s) origin, passed to mode head hooks (e.g. voice client). */
    readonly relayOrigin?: string | null;
    /** Optional HTTP(S) origin of the game/relay service (for split SERVICE_ROLE=web /artwork fallback when no CDN redirect applies). */
    readonly relayHttpOrigin?: string | null;
    readonly serviceRole?: "all" | "web" | "game";
    readonly internalBridgeSecret?: string | null;
    readonly maxArtworkBytes?: number;
    readonly proxySecretHeader?: string;
    readonly proxyIpHeader?: string;
    /** Optional client IP extractor so callers share one proxy/XFF policy across all routes. */
    readonly extractClientIp?: (c: HeaderContext) => string;
    /** Optional rate-limit IP key mapper (defaults to `/64` IPv6 prefix collapse). */
    readonly clientIpKey?: (rawIp: string) => string;
    /** Optional sink for structured client crash reports (defaults to JSON lines on stderr). */
    readonly onClientCrash?: (entry: ClientCrashLogEntry) => void;
}
export declare function isGameClientAvailable(gameDir: string | null): Promise<boolean>;
/** The file in GAME_DIR a `/game-client/` path names: the client asks for versioned and packed paths of the same files. */
export declare function clientFileName(urlPath: string): string;
/** Browser-client HTTP adapter: `/api/client-crash`, `/artwork` proxy, and `/game-client/*` patched static assets. */
export declare function createGameClientRoutes(options: GameClientOptions): Hono;
export {};
