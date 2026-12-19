import { access, realpath, stat } from "node:fs/promises";
import { createReadStream } from "node:fs";
import path from "node:path";
import { Hono, type Context } from "hono";
import { createStreamBody } from "@hono/node-server/utils/stream";
import { getMimeType } from "hono/utils/mime";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import {
  badRequest,
  bodyCap,
  createRateLimiter,
  encodingQuality,
  extractHonoClientIp,
  hostFromOrigin,
  normalizeHostHeader,
  parseOrigin,
  rateLimitIpKey,
  sameTicket,
  type HeaderContext,
} from "./http-helpers.js";
import { createClientPatcher, type ClientPatcher, type WebClientProfile } from "./patches.js";
import { createWasmArtifactCache, ENGINE_PATCHES, type PrewarmTask } from "./wasm-artifact-cache.js";

export const CLIENT_FILES = ["local.html", "client.wasm", "manifest.json"] as const;
export const DEFAULT_MAX_ARTWORK_BYTES = 33_554_432;
export const DEFAULT_RELAY_PROXY_SECRET_HEADER = "x-gtavlc-relay-proxy-secret";
export const DEFAULT_RELAY_PROXY_IP_HEADER = "x-gtavlc-relay-proxy-ip";
const MAX_CONCURRENT_ARTWORK = 16;

const ClientCrashKindSchema = z.enum([
  "wasm_runtime_error",
  "engine_abort",
  "webgl_context_lost",
  "unclean_exit_jetsam",
  "window_error",
  "unhandled_rejection",
]);

const ClientCrashReportSchema = z.object({
  kind: ClientCrashKindSchema,
  message: z.string().trim().min(1).max(400),
  stack: z.string().max(1500).optional(),
  stage: z.string().max(64).optional(),
  frames: z.number().int().min(0).max(1_000_000_000).optional(),
  pageAgeSec: z.number().int().min(0).max(1_000_000).optional(),
  memMaxMb: z.number().int().min(0).max(8192).optional(),
  heapUsedMb: z.number().min(0).max(8192).optional(),
  streamMb: z.number().min(0).max(8192).optional(),
  chunkCacheMb: z.number().min(0).max(8192).optional(),
  nick: z.string().max(32).optional(),
  mobile: z.boolean().optional(),
  ios: z.boolean().optional(),
  gpu: z.string().max(120).optional(),
}).strict();

export type ClientCrashLogEntry = z.infer<typeof ClientCrashReportSchema> & {
  readonly msg: "client_crash";
  readonly ip: string;
  readonly ua: string;
};

const CRASH_SECRET_RE = /\b(ticket|token)=[^&\s"'\\]+/gi;

function redactCrashText(raw: string): string {
  return raw.replace(CRASH_SECRET_RE, "$1=[redacted]");
}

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

export async function isGameClientAvailable(gameDir: string | null): Promise<boolean> {
  if (gameDir === null) return false;
  return Promise.all(CLIENT_FILES.map((name) => access(path.join(gameDir, name)))).then(() => true, () => false);
}

/** The file in GAME_DIR a `/game-client/` path names: the client asks for versioned and packed paths of the same files. */
export function clientFileName(urlPath: string): string {
  const name = decodeURIComponent(urlPath.slice("/game-client/".length))
    .replace(/^b\/[^/]+\//, "")
    .replace(/^packs\/[^/]+\//, "");
  if (name === "") return "local.html";
  return name === "notsa-pack.json" ? "manifest.json" : name;
}

const IMMUTABLE_PACK_RE = /^(?:fonts\.json|(?:s|a|b|fonts)\/[A-Za-z0-9._/-]+)$/;
const SAFE_ARTWORK_MODEL_RE = /^\/([A-Za-z0-9][A-Za-z0-9._-]*\.(?:dff|txd))$/i;
const SAFE_CVS_FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.(?:dff|txd|ifp)$/i;
const SAFE_CVS_NICK_RE = /^[A-Za-z0-9_\[\]\(\)\$@\.=-]{1,32}$/;
const MOBILE_OR_IOS_UA_RE = /iPhone|iPad|iPod|Android|Mobile|CriOS|FxiOS/i;

function isMobileOrIosRequest(c: Context): boolean {
  const tier = (c.req.query("tier") ?? "").toLowerCase();
  if (tier === "ios" || tier === "mobile") return true;
  if (tier === "desktop") return false;
  return MOBILE_OR_IOS_UA_RE.test(c.req.header("user-agent") ?? "");
}

type ByteRangeResult =
  | { readonly kind: "range"; readonly start: number; readonly end: number }
  | { readonly kind: "unsatisfiable" }
  | null;

/** Parses a single RFC 9110 `Range: bytes=...` header. Multi-range or malformed headers return `null` (serve full 200). */
function parseSingleByteRange(header: string | undefined, fileSize: number): ByteRangeResult {
  if (!header) return null;
  const trimmed = header.trim();
  if (!/^bytes=/i.test(trimmed) || trimmed.includes(",")) return null;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(trimmed);
  if (!match) return null;
  const [, startStr, endStr] = match;
  if (!startStr && !endStr) return null;
  if (fileSize <= 0) return { kind: "unsatisfiable" };
  if (!startStr) {
    const suffix = Number(endStr);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return { kind: "unsatisfiable" };
    return { kind: "range", start: Math.max(0, fileSize - suffix), end: fileSize - 1 };
  }
  const start = Number(startStr);
  if (!Number.isSafeInteger(start) || start < 0 || start >= fileSize) return { kind: "unsatisfiable" };
  if (!endStr) return { kind: "range", start, end: fileSize - 1 };
  const rawEnd = Number(endStr);
  if (!Number.isSafeInteger(rawEnd) || rawEnd < start) return { kind: "unsatisfiable" };
  return { kind: "range", start, end: Math.min(fileSize - 1, rawEnd) };
}

/** Returns a safe relative path when `name` is an unpatched immutable pack eligible for CDN/R2 redirect, else null. */
function cdnPackPath(name: string): string | null {
  if (!IMMUTABLE_PACK_RE.test(name) || name.includes("\\") || name.includes("\0")) return null;
  const segments = name.split("/");
  if (segments.some((s) => s === "" || s === "." || s === "..")) return null;
  return name;
}

/** The CDN only allows CORS/hotlinks from the site origins: a page on any other domain must get the pack from this host. */
function cdnServesRequestHost(siteOrigins: readonly string[], requestHost: string | undefined): boolean {
  if (siteOrigins.length === 0) return true;
  const host = normalizeHostHeader(requestHost);
  return host !== null && siteOrigins.some((origin) => hostFromOrigin(origin) === host);
}

function buildPrewarmTasks(
  patcher: ClientPatcher,
  relayOrigin: string | null | undefined,
  enableCvsVehicleHook: boolean,
  stripCustomImgOnMobile: boolean,
): PrewarmTask[] {
  const wasmOpts = enableCvsVehicleHook ? { enableCvsVehicleHook: true } : undefined;
  const tasks: PrewarmTask[] = [
    { kind: "text", rel: "local.html", patch: (raw) => patcher.patchLauncherHtml(raw, { relayOrigin }), quality: 5 },
    { kind: "text", rel: "sampbridge.js", patch: (raw) => patcher.patchSampBridgeJs(raw), quality: 5 },
    { kind: "text", rel: "manifest.json", patch: (raw) => patcher.silenceRadioManifest(raw), quality: 5, variant: "desktop" },
    ...(stripCustomImgOnMobile
      ? [{
          kind: "text" as const,
          rel: "manifest.json",
          patch: (raw: string) => patcher.stripCustomImgManifest(patcher.silenceRadioManifest(raw)),
          quality: 5,
          variant: "mobile",
        }]
      : []),
    { kind: "text", rel: "client_asyncify.js", patch: (raw) => patcher.patchEngineJs(raw), quality: 6 },
  ];
  const asyncifyPatches = ENGINE_PATCHES.get("client_asyncify.wasm");
  if (asyncifyPatches) tasks.push({ kind: "wasm", rel: "client_asyncify.wasm", patches: asyncifyPatches, options: wasmOpts });
  tasks.push({ kind: "text", rel: "client.js", patch: (raw) => patcher.patchEngineJs(raw), quality: 6 });
  const jspiPatches = ENGINE_PATCHES.get("client.wasm");
  if (jspiPatches) tasks.push({ kind: "wasm", rel: "client.wasm", patches: jspiPatches, options: wasmOpts });
  return tasks;
}

/** Browser-client HTTP adapter: `/api/client-crash`, `/artwork` proxy, and `/game-client/*` patched static assets. */
export function createGameClientRoutes(options: GameClientOptions): Hono {
  const patcher =
    options.patcher ??
    (options.profile
      ? createClientPatcher(options.profile)
      : (() => {
          throw new Error("createGameClientRoutes requires either `patcher` or `profile`");
        })());

  const { gameDir, sampHost, sampPort, noStore } = options;
  const playTicket = options.playTicket ?? null;
  const maxArtworkBytes = options.maxArtworkBytes ?? DEFAULT_MAX_ARTWORK_BYTES;
  const proxySecretHeader = options.proxySecretHeader ?? DEFAULT_RELAY_PROXY_SECRET_HEADER;
  const proxyIpHeader = options.proxyIpHeader ?? DEFAULT_RELAY_PROXY_IP_HEADER;
  const assetsCdnOrigin = parseOrigin(options.assetsCdnOrigin);
  const artworkCdnOrigin = parseOrigin(options.artworkCdnOrigin);
  const cvsCdnOrigin = parseOrigin(options.cvsCdnOrigin);
  const enableCvs = Boolean(options.enableCustomVehicles ?? patcher.profile.enableCustomVehicles);
  const stripCustomImgOnMobile = options.stripCustomImgOnMobile !== false;
  const parsedSiteOrigin = parseOrigin(options.siteOrigin);
  const siteOrigins = parsedSiteOrigin ? [parsedSiteOrigin, ...(options.siteAltOrigins ?? [])] : [];
  const defaultArtworkCorsOrigin = parsedSiteOrigin ?? (process.env.NODE_ENV === "production" ? null : "*");
  /** Echoes the page's own origin when it is one of the site origins, so a second domain can read `/artwork` too. */
  const artworkCorsOrigin = (rawOrigin: string | undefined): string | null => {
    const origin = parseOrigin(rawOrigin);
    return origin && siteOrigins.includes(origin) ? origin : defaultArtworkCorsOrigin;
  };
  const checkPlayTicket =
    options.verifyPlayTicket ??
    (playTicket ? (got: string, _rawIp: string) => sameTicket(got, playTicket) : null);
  const resolveRelayUpstream = (c: HeaderContext): string | null | "not_configured" => {
    if (options.serviceRole !== "web") return null;
    const candidate = parseOrigin(options.relayHttpOrigin);
    if (candidate) {
      const reqHost = c.req.header("host")?.trim();
      const reqProto = c.req.header("x-forwarded-proto") === "https" ? "https" : "http";
      const selfOrigin = reqHost ? parseOrigin(`${reqProto}://${reqHost}`) : null;
      if (!selfOrigin || selfOrigin !== candidate) return candidate;
    }
    return "not_configured";
  };
  const buildUpstreamHeaders = (
    relayUpstream: string | null,
    rawIp: string,
    base: Record<string, string>,
  ): Record<string, string> => {
    const headers: Record<string, string> = { ...base };
    if (relayUpstream && options.internalBridgeSecret?.trim()) {
      const upUrl = new URL(relayUpstream);
      const upHost = upUrl.hostname.toLowerCase();
      const trustedTransport =
        upUrl.protocol === "https:" ||
        upHost === "localhost" ||
        upHost === "127.0.0.1" ||
        upHost === "[::1]" ||
        upHost.endsWith(".railway.internal");
      if (trustedTransport) {
        headers[proxySecretHeader] = options.internalBridgeSecret.trim();
        headers[proxyIpHeader] = rawIp;
      }
    }
    return headers;
  };
  const artworkAllowed = createRateLimiter({ max: 120, windowMs: 60_000 });
  const cvsAllowed = createRateLimiter({ max: 480, windowMs: 60_000 });
  const cvsFilesAllowed = createRateLimiter({ max: 360, windowMs: 60_000 });
  const crashReportAllowed = createRateLimiter({ max: 12, windowMs: 60_000 });
  const getClientIp = options.extractClientIp ?? extractHonoClientIp;
  const toIpKey = options.clientIpKey ?? rateLimitIpKey;
  const logClientCrash =
    options.onClientCrash ??
    ((entry: ClientCrashLogEntry) => {
      // Railway's JSON log parser treats `message` as an alias for `msg` and drops it when both exist.
      const { message, ...rest } = entry;
      process.stderr.write(`${JSON.stringify({ ...rest, errorMessage: message })}\n`);
    });
  let activeArtworkFetches = 0;
  const artifactCache = createWasmArtifactCache({ engineCacheDir: options.engineCacheDir });
  const resolvedRoot = gameDir ? realpath(gameDir).catch(() => null) : null;

  if (resolvedRoot) {
    void resolvedRoot.then((root) => {
      if (!root) return;
      return artifactCache.prewarm(root, buildPrewarmTasks(patcher, options.relayOrigin, enableCvs, stripCustomImgOnMobile));
    });
  }

  const app = new Hono()
    .post(
      "/api/client-crash",
      async (c, next) => {
        if (c.req.header("sec-fetch-site") === "cross-site") return c.text("Forbidden", 403);
        const rawOrigin = c.req.header("origin");
        if (parsedSiteOrigin) {
          const reqOrigin = parseOrigin(rawOrigin);
          if (!reqOrigin || !siteOrigins.includes(reqOrigin)) return c.text("Forbidden", 403);
        } else if (rawOrigin !== undefined) {
          const reqOrigin = parseOrigin(rawOrigin);
          const host = c.req.header("host");
          const selfOrigin = host
            ? parseOrigin(`${c.req.header("x-forwarded-proto") === "https" ? "https" : "http"}://${host}`)
            : null;
          if (!reqOrigin || !selfOrigin || reqOrigin !== selfOrigin) return c.text("Forbidden", 403);
        }
        if (!crashReportAllowed(toIpKey(getClientIp(c)))) return c.text("Too Many Requests", 429);
        await next();
      },
      bodyCap(8192),
      zValidator("json", ClientCrashReportSchema, badRequest),
      (c) => {
        const body = c.req.valid("json");
        logClientCrash({
          msg: "client_crash",
          ip: getClientIp(c),
          ua: (c.req.header("user-agent") ?? "").slice(0, 180),
          ...body,
          message: redactCrashText(body.message),
          ...(body.stack !== undefined ? { stack: redactCrashText(body.stack) } : {}),
          ...(body.stage !== undefined ? { stage: redactCrashText(body.stage) } : {}),
          ...(body.nick !== undefined ? { nick: redactCrashText(body.nick) } : {}),
          ...(body.gpu !== undefined ? { gpu: redactCrashText(body.gpu) } : {}),
        });
        return c.body(null, 204);
      },
    )
    .get(
      "/artwork",
      zValidator(
        "query",
        z.object({
          url: z.url(),
          max: z.coerce.number().int().positive().max(maxArtworkBytes),
          ticket: z.string().optional(),
        }),
        badRequest,
      ),
      async (c) => {
        const rawIp = getClientIp(c);
        const ip = toIpKey(rawIp);
        if (!artworkAllowed(ip)) return c.text("Too Many Requests", 429);
        const { url, max, ticket } = c.req.valid("query");
        if (checkPlayTicket && !checkPlayTicket(ticket ?? "", rawIp)) return c.text("Forbidden", 403);
        const parsed = new URL(url);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return c.json({ error: "bad_request" }, 400);
        const modelMatch = artworkCdnOrigin ? SAFE_ARTWORK_MODEL_RE.exec(parsed.pathname) : null;
        if (artworkCdnOrigin && modelMatch?.[1]) {
          const corsOrigin = artworkCorsOrigin(c.req.header("origin"));
          if (corsOrigin) c.header("access-control-allow-origin", corsOrigin);
          c.header("vary", "Origin");
          c.header("cross-origin-resource-policy", "cross-origin");
          c.header("cache-control", "public, max-age=3600");
          return c.redirect(`${artworkCdnOrigin}/artwork/${modelMatch[1]}`, 302);
        }
        if (activeArtworkFetches >= MAX_CONCURRENT_ARTWORK) return c.text("Service Unavailable", 503);
        const resolvedRelay = resolveRelayUpstream(c);
        if (resolvedRelay === "not_configured") return c.text("Not Found", 404);
        const relayUpstream = resolvedRelay;
        const target = relayUpstream
          ? new URL(`/artwork${new URL(c.req.url).search}`, relayUpstream)
          : (() => {
              const u = new URL(`http://${sampHost}:${sampPort}`);
              u.pathname = parsed.pathname;
              u.search = parsed.search;
              return u;
            })();
        const corsOrigin = artworkCorsOrigin(c.req.header("origin"));
        if (corsOrigin) c.header("access-control-allow-origin", corsOrigin);
        c.header("vary", "Origin");
        const upstreamHeaders = buildUpstreamHeaders(relayUpstream, rawIp, { "user-agent": "SAMP/0.3" });
        activeArtworkFetches += 1;
        let res: Response;
        try {
          res = await fetch(target, {
            headers: upstreamHeaders,
            redirect: relayUpstream ? "manual" : "error",
            signal: AbortSignal.timeout(10_000),
          });
        } catch {
          activeArtworkFetches -= 1;
          return c.body(null, 502);
        }
        if (relayUpstream && res.status >= 300 && res.status < 400) {
          activeArtworkFetches -= 1;
          void res.body?.cancel();
          const loc = res.headers.get("location");
          if (loc) {
            try {
              const locUrl = new URL(loc);
              if (locUrl.protocol === "https:" || locUrl.protocol === "http:") {
                c.header("cross-origin-resource-policy", "cross-origin");
                c.header("cache-control", "public, max-age=3600");
                return c.redirect(locUrl.toString(), 302);
              }
            } catch {
              // fall through to 502
            }
          }
          return c.body(null, 502);
        }
        if (!res.ok || !res.body) {
          activeArtworkFetches -= 1;
          void res.body?.cancel();
          return c.body(null, res.status === 404 ? 404 : 502);
        }
        let sent = 0;
        let released = false;
        const release = () => {
          if (!released) {
            released = true;
            activeArtworkFetches = Math.max(0, activeArtworkFetches - 1);
          }
        };
        const reader = res.body.getReader();
        const capped = new ReadableStream<Uint8Array>({
          async pull(controller) {
            try {
              const { done, value } = await reader.read();
              if (done) {
                release();
                controller.close();
                return;
              }
              sent += value.length;
              if (sent > max) {
                release();
                void reader.cancel();
                controller.error(new Error(`larger than ${max} bytes`));
                return;
              }
              controller.enqueue(value);
            } catch (error) {
              release();
              controller.error(error);
            }
          },
          cancel() {
            release();
            return reader.cancel();
          },
        });
        return c.body(capped, 200, { "content-type": "application/octet-stream" });
      },
    )
    .get("/game-client/*", async (c, next) => {
      if (!gameDir) return next();
      try {
        const name = clientFileName(c.req.path);
        const packPath =
          assetsCdnOrigin && cdnServesRequestHost(siteOrigins, c.req.header("host")) ? cdnPackPath(name) : null;
        if (packPath && assetsCdnOrigin) {
          c.header("cache-control", "public, max-age=31536000, immutable");
          return c.redirect(`${assetsCdnOrigin}/${packPath}`, 301);
        }
        const root = resolvedRoot ? await resolvedRoot : null;
        if (!root) return c.text("Not found", 404);
        const file = await realpath(path.resolve(root, name));
        const fileStat = await stat(file);
        if (!file.startsWith(root + path.sep) || !fileStat.isFile()) return c.text("Not found", 404);
        const isImmutable = name !== "local.html" && name !== "manifest.json" && name !== "sampbridge.js";
        c.header("cross-origin-opener-policy", "same-origin");
        c.header("cross-origin-embedder-policy", "require-corp");
        c.header("cache-control", isImmutable ? "public, max-age=31536000, immutable" : noStore);
        const acceptsBr = encodingQuality(c.req.header("accept-encoding"), "br") > 0;
        const servePatched = async (patch: (raw: string) => string, contentType: string, variant = "", vary = "accept-encoding") => {
          const asset = await artifactCache.getPatchedText(file, patch, isImmutable ? 6 : 5, variant);
          c.header("vary", vary);
          if (asset.br && acceptsBr) {
            return c.body(asset.br, 200, { "content-type": contentType, "content-encoding": "br" });
          }
          if (isImmutable && acceptsBr) c.header("cache-control", noStore);
          return c.body(await asset.readRaw(), 200, { "content-type": contentType });
        };
        if (name === "local.html") {
          return await servePatched(
            (raw) => patcher.patchLauncherHtml(raw, { relayOrigin: options.relayOrigin }),
            "text/html; charset=UTF-8",
          );
        }
        if (name === "sampbridge.js") {
          return await servePatched((raw) => patcher.patchSampBridgeJs(raw), "text/javascript");
        }
        if (name === "client.js" || name === "client_asyncify.js") {
          return await servePatched((raw) => patcher.patchEngineJs(raw), "text/javascript");
        }
        const enginePatches = ENGINE_PATCHES.get(name);
        if (enginePatches) {
          const asset = await artifactCache.getPatchedWasm(
            file,
            enginePatches,
            enableCvs ? { enableCvsVehicleHook: true } : undefined,
          );
          c.header("vary", "accept-encoding");
          if (asset.br && acceptsBr) {
            return c.body(asset.br, 200, { "content-type": "application/wasm", "content-encoding": "br" });
          }
          if (acceptsBr) c.header("cache-control", noStore);
          return c.body(await asset.readRaw(), 200, { "content-type": "application/wasm" });
        }
        if (name === "manifest.json") {
          const mobileStrip = stripCustomImgOnMobile && isMobileOrIosRequest(c) && c.req.query("customimg") !== "1";
          return await servePatched(
            (raw) => {
              const noRadio = patcher.silenceRadioManifest(raw);
              return mobileStrip ? patcher.stripCustomImgManifest(noRadio) : noRadio;
            },
            "application/json",
            mobileStrip ? "mobile" : "desktop",
            "accept-encoding, user-agent",
          );
        }
        const contentType = getMimeType(file) ?? "application/octet-stream";
        const byteRange = parseSingleByteRange(c.req.header("range"), fileStat.size);
        if (byteRange?.kind === "unsatisfiable") {
          return c.body(null, 416, {
            "content-range": `bytes */${fileStat.size}`,
            "accept-ranges": "bytes",
          });
        }
        if (byteRange?.kind === "range") {
          const { start, end } = byteRange;
          return c.body(createStreamBody(createReadStream(file, { start, end })), 206, {
            "content-type": contentType,
            "content-length": String(end - start + 1),
            "content-range": `bytes ${start}-${end}/${fileStat.size}`,
            "accept-ranges": "bytes",
          });
        }
        return c.body(createStreamBody(createReadStream(file)), 200, {
          "content-type": contentType,
          "content-length": String(fileStat.size),
          "accept-ranges": "bytes",
        });
      } catch {
        return c.text("Not found", 404);
      }
    });

  if (enableCvs) {
    const proxyCvsText = async (
      c: Context,
      upstreamPath: string,
      method: "GET" | "POST" = "GET",
      body?: string,
    ) => {
      const rawIp = getClientIp(c);
      if (!cvsAllowed(toIpKey(rawIp))) return c.text("Too Many Requests", 429);
      const ticket = c.req.query("ticket") ?? "";
      if (checkPlayTicket && !checkPlayTicket(ticket, rawIp)) return c.text("Forbidden", 403);
      const resolvedRelay = resolveRelayUpstream(c);
      if (resolvedRelay === "not_configured") return c.text("Not Found", 404);
      const relayUpstream = resolvedRelay;
      const target = relayUpstream
        ? new URL(`/cvs${upstreamPath}`, relayUpstream)
        : new URL(upstreamPath, `http://${sampHost}:${sampPort}`);
      const corsOrigin = artworkCorsOrigin(c.req.header("origin"));
      if (corsOrigin) c.header("access-control-allow-origin", corsOrigin);
      c.header("vary", "Origin");
      c.header("cache-control", noStore);
      const headers = buildUpstreamHeaders(relayUpstream, rawIp, {
        "user-agent": "SAMP-CVS-Web/1",
        ...(body !== undefined ? { "content-type": "text/plain" } : {}),
      });
      try {
        const res = await fetch(target, {
          method,
          headers,
          body,
          redirect: "error",
          signal: AbortSignal.timeout(5_000),
        });
        const text = await res.text();
        if (res.status === 404) return c.text("Not Found", 404);
        if (!res.ok) return c.body(null, 502);
        return c.text(text, 200);
      } catch {
        return c.body(null, 502);
      }
    };

    app
      .get("/cvs/connect", async (c) => {
        const n = c.req.query("n") ?? "";
        if (!SAFE_CVS_NICK_RE.test(n)) return c.text("Bad Request", 400);
        return await proxyCvsText(c, `/connect?n=${encodeURIComponent(n)}`);
      })
      .get("/cvs/manifest", async (c) => {
        if (isMobileOrIosRequest(c) && c.req.query("cvs") !== "1") {
          const rawIp = getClientIp(c);
          if (!cvsAllowed(toIpKey(rawIp))) return c.text("Too Many Requests", 429);
          const ticket = c.req.query("ticket") ?? "";
          if (checkPlayTicket && !checkPlayTicket(ticket, rawIp)) return c.text("Forbidden", 403);
          const corsOrigin = artworkCorsOrigin(c.req.header("origin"));
          if (corsOrigin) c.header("access-control-allow-origin", corsOrigin);
          c.header("vary", "Origin, User-Agent");
          c.header("cache-control", noStore);
          return c.text("", 200);
        }
        return await proxyCvsText(c, "/manifest");
      })
      .get("/cvs/vehicles", async (c) => {
        const n = c.req.query("n") ?? "";
        if (n && !SAFE_CVS_NICK_RE.test(n)) return c.text("Bad Request", 400);
        return await proxyCvsText(c, n ? `/vehicles?n=${encodeURIComponent(n)}` : "/vehicles");
      })
      .post("/cvs/progress", bodyCap(65_536), async (c) => {
        const n = c.req.query("n") ?? "";
        const phase = c.req.query("phase") ?? "3";
        if (!SAFE_CVS_NICK_RE.test(n) || !/^[0-9]{1,2}$/.test(phase)) return c.text("Bad Request", 400);
        const body = await c.req.text();
        return await proxyCvsText(c, `/progress?n=${encodeURIComponent(n)}&phase=${phase}`, "POST", body);
      })
      .get("/cvs/files/:name", async (c) => {
        const name = c.req.param("name");
        if (!SAFE_CVS_FILE_RE.test(name)) return c.text("Bad Request", 400);
        const rawIp = getClientIp(c);
        if (!cvsFilesAllowed(toIpKey(rawIp))) return c.text("Too Many Requests", 429);
        const ticket = c.req.query("ticket") ?? "";
        if (checkPlayTicket && !checkPlayTicket(ticket, rawIp)) return c.text("Forbidden", 403);
        const corsOrigin = artworkCorsOrigin(c.req.header("origin"));
        if (corsOrigin) c.header("access-control-allow-origin", corsOrigin);
        c.header("vary", "Origin");
        if (cvsCdnOrigin) {
          c.header("cross-origin-resource-policy", "cross-origin");
          c.header("cache-control", "public, max-age=3600");
          return c.redirect(`${cvsCdnOrigin}/cvs/files/${encodeURIComponent(name)}`, 302);
        }
        if (activeArtworkFetches >= MAX_CONCURRENT_ARTWORK) return c.text("Service Unavailable", 503);
        const resolvedRelay = resolveRelayUpstream(c);
        if (resolvedRelay === "not_configured") return c.text("Not Found", 404);
        const relayUpstream = resolvedRelay;
        const target = relayUpstream
          ? new URL(`/cvs/files/${encodeURIComponent(name)}`, relayUpstream)
          : new URL(`/files/${encodeURIComponent(name)}`, `http://${sampHost}:${sampPort}`);
        const headers = buildUpstreamHeaders(relayUpstream, rawIp, { "user-agent": "SAMP-CVS-Web/1" });
        activeArtworkFetches += 1;
        let res: Response;
        try {
          res = await fetch(target, { headers, redirect: "error", signal: AbortSignal.timeout(10_000) });
        } catch {
          activeArtworkFetches -= 1;
          return c.body(null, 502);
        }
        if (!res.ok || !res.body) {
          activeArtworkFetches -= 1;
          void res.body?.cancel();
          return c.body(null, res.status === 404 ? 404 : 502);
        }
        let sent = 0;
        let released = false;
        const release = () => {
          if (!released) {
            released = true;
            activeArtworkFetches = Math.max(0, activeArtworkFetches - 1);
          }
        };
        const reader = res.body.getReader();
        const capped = new ReadableStream<Uint8Array>({
          async pull(controller) {
            try {
              const { done, value } = await reader.read();
              if (done) {
                release();
                controller.close();
                return;
              }
              sent += value.length;
              if (sent > maxArtworkBytes) {
                release();
                void reader.cancel();
                controller.error(new Error(`larger than ${maxArtworkBytes} bytes`));
                return;
              }
              controller.enqueue(value);
            } catch (error) {
              release();
              controller.error(error);
            }
          },
          cancel() {
            release();
            return reader.cancel();
          },
        });
        c.header("cross-origin-resource-policy", "cross-origin");
        c.header("cache-control", "public, max-age=3600");
        return c.body(capped, 200, { "content-type": "application/octet-stream" });
      });
  }

  return app;
}
