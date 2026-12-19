export interface WasmBytePatch {
    readonly offset: number;
    readonly bytes: string;
    readonly replace: readonly number[];
}
export interface WasmPatchOptions {
    /** Append the Custom-Vehicle-Samp (CVS) WASM sidecar exports and pure-WASM PreRender/Render hooks. */
    readonly enableCvsVehicleHook?: boolean;
}
export declare const ENGINE_PATCHES: Map<string, readonly WasmBytePatch[]>;
/** Strips trailing/embedded WebAssembly custom "name" debug sections (~1.2 MB) while preserving valid modules intact. */
export declare function stripWasmNameSection(engine: Buffer<ArrayBuffer>): Buffer<ArrayBuffer>;
/** Applies verified in-place binary patches, strips the debug name section, and optionally appends the CVS sidecar hook. Unmatched builds are served as they are. */
export declare function patchEngineWasm(engine: Buffer<ArrayBuffer>, patches: readonly WasmBytePatch[], options?: WasmPatchOptions): Buffer<ArrayBuffer>;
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
    readonly variant?: string;
} | {
    readonly kind: "wasm";
    readonly rel: string;
    readonly patches: readonly WasmBytePatch[];
    readonly options?: WasmPatchOptions;
};
export interface WasmArtifactCache {
    getPatchedText(file: string, patch: (raw: string) => string, quality: number, variant?: string): Promise<PatchedTextAsset>;
    getPatchedWasm(file: string, patches: readonly WasmBytePatch[], options?: WasmPatchOptions): Promise<PatchedWasmAsset>;
    prewarm(root: string, tasks: readonly PrewarmTask[]): Promise<void>;
}
export declare function createWasmArtifactCache(options?: {
    readonly engineCacheDir?: string | null;
}): WasmArtifactCache;
