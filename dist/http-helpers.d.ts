import type { Context } from "hono";
export declare const badRequest: (result: {
    readonly success: boolean;
}, c: Context) => (Response & import("hono").TypedResponse<{
    error: string;
}, 400, "json">) | undefined;
export declare const bodyCap: (maxSize: number) => import("hono").MiddlewareHandler;
export declare function sameTicket(a: string, b: string): boolean;
export declare function encodingQuality(acceptEncoding: string | undefined, target: "br" | "gzip"): number;
export declare function parseOrigin(raw: string | undefined | null): string | null;
export declare function parseOriginList(raw: string | undefined | null): string[];
export declare function normalizeHostHeader(raw: string | undefined | null): string | null;
export declare function hostFromOrigin(raw: string | undefined | null): string | null;
export declare function normalizeIp(raw: string): string;
export declare function rateLimitIpKey(raw: string): string;
export type HeaderContext = {
    readonly env: unknown;
    readonly req: {
        header: (name: string) => string | undefined;
    };
};
export declare function extractHonoClientIp(c: HeaderContext): string;
export declare function honoClientIpKey(c: HeaderContext): string;
export declare function createRateLimiter({ max, windowMs, maxKeys, }: {
    readonly max: number;
    readonly windowMs: number;
    readonly maxKeys?: number;
}): (key: string, now?: number) => boolean;
