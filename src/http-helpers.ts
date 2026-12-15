import { timingSafeEqual } from "node:crypto";
import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";

const MAX_RATE_KEYS = 10_000;

export const badRequest = (result: { readonly success: boolean }, c: Context) => {
  if (!result.success) return c.json({ error: "bad_request" }, 400);
};

export const bodyCap = (maxSize: number) =>
  bodyLimit({ maxSize, onError: (c) => c.json({ error: "bad_request" }, 400) });

export function sameTicket(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

export function encodingQuality(acceptEncoding: string | undefined, target: "br" | "gzip"): number {
  if (!acceptEncoding) return 0;
  let wildcard: number | null = null;
  for (const part of acceptEncoding.split(",")) {
    const [rawName, ...params] = part.trim().split(";");
    const name = rawName?.trim().toLowerCase();
    if (!name) continue;
    let q = 1;
    for (const p of params) {
      const [k, v] = p.split("=").map((s) => s.trim().toLowerCase());
      if (k === "q" && v !== undefined) {
        const parsed = Number(v);
        q = Number.isFinite(parsed) && parsed >= 0 && parsed <= 1 ? parsed : 0;
      }
    }
    if (name === target) return q;
    if (name === "*") wildcard = q;
  }
  return wildcard ?? 0;
}

export function parseOrigin(raw: string | undefined | null): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return u.origin;
  } catch {
    return null;
  }
}

export function parseOriginList(raw: string | undefined | null): string[] {
  const out: string[] = [];
  for (const part of raw?.split(",") ?? []) {
    const origin = parseOrigin(part.trim());
    if (origin && !out.includes(origin)) out.push(origin);
  }
  return out;
}

export function normalizeHostHeader(raw: string | undefined | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || /[/?#@\\\s]/.test(trimmed)) return null;
  try {
    const parsed = new URL(`http://${trimmed}`);
    if (parsed.pathname !== "/" || parsed.search || parsed.hash) return null;
    return parsed.hostname.toLowerCase();
  } catch {
    return null;
  }
}

export function hostFromOrigin(raw: string | undefined | null): string | null {
  if (!raw) return null;
  try {
    return new URL(raw).hostname.toLowerCase();
  } catch {
    return null;
  }
}

export function normalizeIp(raw: string): string {
  const trimmed = raw.trim().replace(/^\[|\]$/g, "");
  return trimmed.toLowerCase().startsWith("::ffff:") ? trimmed.slice(7) : trimmed;
}

function expandIpv6Groups(raw: string): string[] | null {
  const noZone = raw.split("%")[0] ?? raw;
  const halves = noZone.split("::");
  if (halves.length > 2) return null;
  if (halves.length === 1) {
    const groups = noZone.split(":");
    return groups.length === 8 && groups.every((g) => /^[0-9a-f]{1,4}$/i.test(g)) ? groups : null;
  }
  const left = halves[0] === "" ? [] : (halves[0] ?? "").split(":");
  const right = halves[1] === "" ? [] : (halves[1] ?? "").split(":");
  if (left.some((g) => !/^[0-9a-f]{1,4}$/i.test(g)) || right.some((g) => !/^[0-9a-f]{1,4}$/i.test(g))) {
    return null;
  }
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...Array<string>(missing).fill("0"), ...right];
}

export function rateLimitIpKey(raw: string): string {
  const ip = normalizeIp(raw).toLowerCase();
  if (!ip.includes(":")) return ip;
  const groups = expandIpv6Groups(ip);
  if (!groups) return ip.split("%")[0] ?? ip;
  return `${groups.slice(0, 4).map((g) => g.padStart(4, "0")).join(":")}::/64`;
}

function isTrustedProxyIp(raw: string): boolean {
  const ip = normalizeIp(raw).toLowerCase();
  if (!ip) return false;
  if (ip === "127.0.0.1" || ip === "::1") return true;
  if (ip.startsWith("10.") || ip.startsWith("192.168.") || ip.startsWith("fc") || ip.startsWith("fd")) return true;
  if (ip.startsWith("172.")) {
    const second = Number(ip.split(".")[1]);
    if (second >= 16 && second <= 31) return true;
  }
  if (ip.startsWith("100.")) {
    const second = Number(ip.split(".")[1]);
    if (second >= 64 && second <= 127) return true;
  }
  return false;
}

const MAX_TRUSTED_PROXY_HOPS = 4;

function resolveTrustedProxyHops(env: NodeJS.ProcessEnv = process.env): number {
  const configured = env.TRUSTED_PROXY_HOPS?.trim();
  if (configured !== undefined && configured !== "" && /^\d+$/.test(configured)) {
    return Math.min(MAX_TRUSTED_PROXY_HOPS, Number(configured));
  }
  return env.RAILWAY_ENVIRONMENT?.trim() || env.RAILWAY_ENVIRONMENT_ID?.trim() ? 1 : 0;
}

export type HeaderContext = {
  readonly env: unknown;
  readonly req: { header: (name: string) => string | undefined };
};

function nodeReqRemoteAddress(env: unknown): string | undefined {
  if (typeof env !== "object" || env === null || !("incoming" in env)) return undefined;
  const incoming: unknown = env.incoming;
  if (typeof incoming !== "object" || incoming === null || !("socket" in incoming)) return undefined;
  const socket: unknown = incoming.socket;
  if (typeof socket !== "object" || socket === null || !("remoteAddress" in socket)) return undefined;
  return typeof socket.remoteAddress === "string" ? socket.remoteAddress : undefined;
}

export function extractHonoClientIp(c: HeaderContext): string {
  const direct = normalizeIp(nodeReqRemoteAddress(c.env) ?? "");
  const isPrivatePeer = !direct || isTrustedProxyIp(direct);
  if (!isPrivatePeer) return direct;
  if (process.env.TRUST_CLOUDFLARE === "1") {
    const cfIp = c.req.header("cf-connecting-ip")?.trim();
    if (cfIp) return normalizeIp(cfIp);
  }
  const xff = c.req.header("x-forwarded-for");
  if (xff) {
    const entries = xff.split(",").map(normalizeIp).filter(Boolean);
    const publicEntries = entries.filter((candidate) => !isTrustedProxyIp(candidate));
    if (publicEntries.length > 0) {
      const hops = resolveTrustedProxyHops(process.env);
      const idx = Math.max(0, publicEntries.length - 1 - hops);
      const picked = publicEntries[idx];
      if (picked) return picked;
    }
    const first = entries[0];
    if (first) return first;
  }
  const xReal = c.req.header("x-real-ip")?.trim();
  if (xReal) return normalizeIp(xReal);
  return direct || "unknown";
}

export function honoClientIpKey(c: HeaderContext): string {
  return rateLimitIpKey(extractHonoClientIp(c));
}

export function createRateLimiter({
  max,
  windowMs,
  maxKeys = MAX_RATE_KEYS,
}: {
  readonly max: number;
  readonly windowMs: number;
  readonly maxKeys?: number;
}) {
  const hits = new Map<string, number[]>();
  const timer = setInterval(() => {
    const cutoff = Date.now() - windowMs;
    for (const [key, list] of hits) {
      if ((list.at(-1) ?? 0) <= cutoff) hits.delete(key);
    }
  }, Math.min(windowMs, 60_000));
  timer.unref();

  return (key: string, now = Date.now()): boolean => {
    const cutoff = now - windowMs;
    const prev = hits.get(key);
    const recent = prev ? prev.filter((t) => t > cutoff) : [];
    if (recent.length >= max) {
      hits.set(key, recent);
      return false;
    }
    recent.push(now);
    hits.delete(key);
    while (hits.size >= Math.max(1, maxKeys)) {
      const oldest = hits.keys().next().value;
      if (oldest === undefined) break;
      hits.delete(oldest);
    }
    hits.set(key, recent);
    return true;
  };
}
