export interface WasmBytePatch {
    readonly offset: number;
    readonly bytes: string;
    readonly replace: readonly number[];
}
export declare const ENGINE_PATCHES: Map<string, readonly WasmBytePatch[]>;
/** Strips trailing/embedded WebAssembly custom "name" debug sections (~1.2 MB) while preserving valid modules intact. */
export declare function stripWasmNameSection(engine: Buffer<ArrayBuffer>): Buffer<ArrayBuffer>;
/** Applies verified in-place binary patches and strips the debug name section. Unmatched builds are served as they are. */
export declare function patchEngineWasm(engine: Buffer<ArrayBuffer>, patches: readonly WasmBytePatch[]): Buffer<ArrayBuffer>;
export interface PatchedWasmAsset {
    readonly version: string;
    readonly br: Uint8Array<ArrayBuffer> | null;
    readonly brDone: Promise<void>;
    readRaw(): Promise<Uint8Array<ArrayBuffer>>;
}
export interface PatchedTextAsset {
    readonly version: string;
    readonly br: Uint8Array<ArrayBuffer> | null;
    readonly brDone: Promise<void>;
    readRaw(): Promise<Buffer<ArrayBuffer>>;
}
export type PrewarmTask = {
    readonly kind: "text";
    readonly rel: string;
    readonly patch: (raw: string) => string;
    readonly quality: number;
} | {
    readonly kind: "wasm";
    readonly rel: string;
    readonly patches: readonly WasmBytePatch[];
};
export interface WasmArtifactCache {
    getPatchedText(file: string, patch: (raw: string) => string, quality: number): Promise<PatchedTextAsset>;
    getPatchedWasm(file: string, patches: readonly WasmBytePatch[]): Promise<PatchedWasmAsset>;
    prewarm(root: string, tasks: readonly PrewarmTask[]): Promise<void>;
}
export declare function createWasmArtifactCache(options?: {
    readonly engineCacheDir?: string | null;
}): WasmArtifactCache;
