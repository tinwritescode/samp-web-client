import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { brotliCompress, brotliDecompress, constants } from "node:zlib";
import { CVS_WASM_HOOK_VERSION, patchWasmWithCvsSidecar } from "./wasm-cvs-hook.js";

const brotliCompressAsync = promisify(brotliCompress);
const brotliDecompressAsync = promisify(brotliDecompress);

export interface WasmBytePatch {
  readonly offset: number;
  readonly bytes: string;
  readonly replace: readonly number[];
}

export interface WasmPatchOptions {
  /** Append the Custom-Vehicle-Samp (CVS) WASM sidecar exports and pure-WASM PreRender/Render hooks. */
  readonly enableCvsVehicleHook?: boolean;
}

// Verified in-place patches found with `wasm-objdump -d` against the shipped engine builds:
// - StartRadio (`return; nop`): stops CAERadioTrackManager::StartRadio from fetching 930 MB of car radio Ogg.
// - Asyncify PMS allowlist bypass (`br 0; nop` over `global.get 16; i32.eqz` before `if` at 0x1990a7): matches
//   client.wasm's `br 0` at 0x13e185 so non-JSPI browsers (iOS < 27) do not reject 127.0.0.1:7777 as "not a PMS server".
// - Asyncify EnforceServerProofDeadline bypass (`return; nop` at 0x275063): matches client.wasm's `return` at 0x1e5d6e
//   so non-JSPI browsers are not disconnected 20 s after InitGame with "The connection could not be verified. Disconnecting.".
// - Low-memory CStreaming budget (`96 MB -> 64 MB` on `memMaxMB <= 500`, verified by 20-byte opcode signature around
//   `i32.const 128MB; i32.const 96MB; local.get 0; i32.const 500; i32.gt_u; select; end; i32.store`): cuts iOS/32-bit
//   streaming pressure by 32 MB to prevent WebKit Jetsam kills while leaving desktop (1024 MB -> 256 MB) and Android 64-bit
//   (512 MB -> 128 MB) completely untouched. Fail-safe no-op if bytes differ on a new engine build.
export const ENGINE_PATCHES = new Map<string, readonly WasmBytePatch[]>([
  ["client.wasm", [
    { offset: 0x13481d, bytes: "230041106b22062400410d41", replace: [0x0f, 0x01] },
    {
      offset: 0x650750,
      bytes: "41808080c0004180808030200041f4034b1b0b36",
      replace: [0x41, 0x80, 0x80, 0x80, 0xc0, 0x00, 0x41, 0x80, 0x80, 0x80, 0x20],
    },
  ]],
  ["client_asyncify.wasm", [
    { offset: 0x18cec4, bytes: "231041024604402311231128", replace: [0x0f, 0x01] },
    { offset: 0x1990a4, bytes: "231045044020010440201420", replace: [0x0c, 0x00, 0x01] },
    { offset: 0x275063, bytes: "231041024604402311231128", replace: [0x0f, 0x01] },
    {
      offset: 0x82c2e1,
      bytes: "41808080c0004180808030200041f4034b1b0b36",
      replace: [0x41, 0x80, 0x80, 0x80, 0xc0, 0x00, 0x41, 0x80, 0x80, 0x80, 0x20],
    },
  ]],
]);

function patchFingerprint(patches: readonly WasmBytePatch[], options?: WasmPatchOptions): string {
  const hash = createHash("sha256");
  for (const patch of patches) hash.update(`${patch.offset}:${patch.bytes}:${patch.replace.join(",")};`);
  if (options?.enableCvsVehicleHook) hash.update(`cvs:${CVS_WASM_HOOK_VERSION};`);
  return hash.digest("hex").slice(0, 8);
}

/** Strips trailing/embedded WebAssembly custom "name" debug sections (~1.2 MB) while preserving valid modules intact. */
export function stripWasmNameSection(engine: Buffer<ArrayBuffer>): Buffer<ArrayBuffer> {
  if (
    engine.length < 8 ||
    engine[0] !== 0x00 ||
    engine[1] !== 0x61 ||
    engine[2] !== 0x73 ||
    engine[3] !== 0x6d ||
    engine[4] !== 0x01 ||
    engine[5] !== 0x00 ||
    engine[6] !== 0x00 ||
    engine[7] !== 0x00
  ) {
    return engine;
  }
  const readVarUint = (start: number): { value: number; next: number } | null => {
    let value = 0;
    let shift = 0;
    let pos = start;
    while (pos < engine.length && shift <= 28) {
      const byte = engine[pos++]!;
      value |= (byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) return { value: value >>> 0, next: pos };
      shift += 7;
    }
    return null;
  };
  const kept: Buffer[] = [engine.subarray(0, 8)];
  let stripped = false;
  let pos = 8;
  while (pos < engine.length) {
    const secStart = pos;
    const id = engine[pos++]!;
    const sizeInfo = readVarUint(pos);
    if (!sizeInfo) return engine;
    const payloadStart = sizeInfo.next;
    const secEnd = payloadStart + sizeInfo.value;
    if (secEnd > engine.length) return engine;
    let drop = false;
    if (id === 0) {
      const nameLen = readVarUint(payloadStart);
      if (nameLen && nameLen.next + nameLen.value <= secEnd) {
        const name = engine.toString("utf8", nameLen.next, nameLen.next + nameLen.value);
        if (name === "name") drop = true;
      }
    }
    if (drop) stripped = true;
    else kept.push(engine.subarray(secStart, secEnd));
    pos = secEnd;
  }
  return stripped ? Buffer.concat(kept) : engine;
}

/** Applies verified in-place binary patches, strips the debug name section, and optionally appends the CVS sidecar hook. Unmatched builds are served as they are. */
export function patchEngineWasm(
  engine: Buffer<ArrayBuffer>,
  patches: readonly WasmBytePatch[],
  options?: WasmPatchOptions,
): Buffer<ArrayBuffer> {
  for (const patch of patches) {
    const end = patch.offset + patch.bytes.length / 2;
    if (engine.length >= end && engine.toString("hex", patch.offset, end) === patch.bytes) {
      engine.set(patch.replace, patch.offset);
    }
  }
  const stripped = stripWasmNameSection(engine);
  if (options?.enableCvsVehicleHook) {
    return patchWasmWithCvsSidecar(stripped).wasm;
  }
  return stripped;
}

interface EngineCacheEntry {
  readonly version: string;
  body: Promise<Buffer<ArrayBuffer>> | null;
  readonly brDone: Promise<void>;
  br: Uint8Array<ArrayBuffer> | null;
}

interface PatchedTextCacheEntry {
  readonly version: string;
  readonly body: Promise<Buffer<ArrayBuffer>>;
  readonly brDone: Promise<void>;
  br: Uint8Array<ArrayBuffer> | null;
}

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

export type PrewarmTask =
  | {
      readonly kind: "text";
      readonly rel: string;
      readonly patch: (raw: string) => string;
      readonly quality: number;
      readonly variant?: string;
    }
  | {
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

async function persistBrotliAndPrune(cacheDir: string, cacheFile: string, base: string, cacheName: string, br: Buffer): Promise<void> {
  try {
    await mkdir(cacheDir, { recursive: true });
    const tmpFile = `${cacheFile}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(tmpFile, br);
    await rename(tmpFile, cacheFile);
    const prefix = `${base}.`;
    const entries = await readdir(cacheDir).catch(() => [] as string[]);
    await Promise.all(
      entries
        .filter((f) => f.startsWith(prefix) && f.endsWith(".br") && f !== cacheName)
        .map((f) => rm(path.join(cacheDir, f), { force: true })),
    );
  } catch {
    // Read-only or unavailable cache dir: keep serving from memory.
  }
}

export function createWasmArtifactCache(options: { readonly engineCacheDir?: string | null } = {}): WasmArtifactCache {
  const engineCacheDir = options.engineCacheDir ? path.resolve(options.engineCacheDir) : null;
  const engines = new Map<string, EngineCacheEntry>();
  const textCache = new Map<string, PatchedTextCacheEntry>();

  async function loadPatchedText(
    file: string,
    patch: (raw: string) => string,
    quality: number,
    variant = "",
  ): Promise<PatchedTextCacheEntry> {
    const { mtimeMs, size } = await stat(file);
    const version = `${mtimeMs}-${size}`;
    const cacheKey = variant ? `${file}\0${variant}` : file;
    const cached = textCache.get(cacheKey);
    if (cached?.version === version) return cached;
    const body = readFile(file, "utf8").then((raw) => Buffer.from(patch(raw), "utf8"));
    let entry!: PatchedTextCacheEntry;
    const brDone = body
      .then((buf) =>
        brotliCompressAsync(buf, {
          params: { [constants.BROTLI_PARAM_QUALITY]: quality, [constants.BROTLI_PARAM_SIZE_HINT]: buf.length },
        }),
      )
      .then(
        (br) => {
          if (textCache.get(cacheKey) === entry) entry.br = new Uint8Array(br);
        },
        () => {
          if (textCache.get(cacheKey) === entry) textCache.delete(cacheKey);
        },
      );
    entry = { version, body, brDone, br: null };
    textCache.set(cacheKey, entry);
    return entry;
  }

  /** The patched engine, read once per file version and patch set. Its Brotli-11 copy (30% smaller than gzip, ~20 s to build)
   * is persisted atomically on disk when `engineCacheDir` is writable so restarts skip re-compressing and release raw RAM. */
  async function loadEngine(
    file: string,
    patches: readonly WasmBytePatch[],
    patchOptions?: WasmPatchOptions,
  ): Promise<EngineCacheEntry> {
    const { mtimeMs, size } = await stat(file);
    const version = `${Math.trunc(mtimeMs)}-${size}-${patchFingerprint(patches, patchOptions)}`;
    const cached = engines.get(file);
    if (cached?.version === version) return cached;

    const base = path.basename(file);
    const cacheName = `${base}.${version}.br`;
    const cacheFile = engineCacheDir ? path.join(engineCacheDir, cacheName) : null;
    if (cacheFile) {
      const diskBr = await readFile(cacheFile).catch(() => null);
      if (diskBr && diskBr.byteLength > 0) {
        const entry: EngineCacheEntry = { version, body: null, brDone: Promise.resolve(), br: new Uint8Array(diskBr) };
        engines.set(file, entry);
        return entry;
      }
    }

    const body = readFile(file).then((bytes) => patchEngineWasm(bytes, patches, patchOptions));
    let entry!: EngineCacheEntry;
    const brDone = body
      .then((buf) =>
        brotliCompressAsync(buf, {
          params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: buf.length },
        }),
      )
      .then(
        async (br) => {
          if (engines.get(file) !== entry) return;
          entry.br = new Uint8Array(br);
          // Release the 13-16 MB raw patched WASM buffer once the ~3 MB Brotli copy is ready.
          entry.body = null;
          if (engineCacheDir && cacheFile) {
            await persistBrotliAndPrune(engineCacheDir, cacheFile, base, cacheName, br);
          }
        },
        (error: unknown) => {
          if (engines.get(file) === entry) engines.delete(file);
          process.stderr.write(`${JSON.stringify({ msg: "engine failed", file, error: String(error) })}\n`);
        },
      );
    entry = { version, body, brDone, br: null };
    engines.set(file, entry);
    return entry;
  }

  return {
    async getPatchedText(file, patch, quality, variant) {
      const entry = await loadPatchedText(file, patch, quality, variant);
      return {
        version: entry.version,
        get br() {
          return entry.br;
        },
        brDone: entry.brDone,
        readRaw: () => entry.body,
      };
    },

    async getPatchedWasm(file, patches, patchOptions) {
      const entry = await loadEngine(file, patches, patchOptions);
      return {
        version: entry.version,
        get br() {
          return entry.br;
        },
        brDone: entry.brDone,
        async readRaw() {
          if (entry.body) return await entry.body;
          if (entry.br) return new Uint8Array(await brotliDecompressAsync(entry.br));
          return patchEngineWasm(await readFile(file), patches, patchOptions);
        },
      };
    },

    async prewarm(root, tasks) {
      for (const task of tasks) {
        try {
          const f = await realpath(path.resolve(root, task.rel));
          if (!f.startsWith(root + path.sep)) continue;
          if (task.kind === "text") {
            const entry = await loadPatchedText(f, task.patch, task.quality, task.variant);
            await entry.brDone;
          } else {
            const entry = await loadEngine(f, task.patches, task.options);
            await entry.brDone;
          }
        } catch {
          // Missing optional client file in minimal fixtures or partial deploys: skip silently.
        }
      }
    },
  };
}
