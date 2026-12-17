export declare const CVS_WASM_HOOK_VERSION = "cvs-v1";
/** Verified ABI constants for shipped `client.wasm` (JSPI) and `client_asyncify.wasm` (Asyncify). */
export declare const CVS_WASM_ABI: {
    readonly buildId: "c1057c341248";
    readonly expectedTypeCount: 349;
    readonly expectedImportCount: 462;
    readonly expectedImportedFuncCount: 461;
    readonly expectedJspiFuncCount: 11432;
    readonly expectedAsyncifyFuncCount: 11436;
    readonly expectedTableMin: 9429;
    readonly expectedTableMax: 9429;
    readonly hookPreRenderTableIdx: 9429;
    readonly hookRenderTableIdx: 9430;
    readonly typeFpcast16: 0;
    readonly typeI32ToVoid: 1;
    readonly typeI32ToI32: 3;
    readonly typeI32I32ToI32: 4;
    readonly typeI32I32I32ToI32: 7;
    readonly typeVoidToI32: 11;
    readonly fnFree: 461;
    readonly fnMalloc: 472;
    readonly fnFindTxdSlot: 628;
    readonly fnAddTxdSlot: 699;
    readonly fnReadClump: 1253;
    readonly fnFrameUpdateObjects: 3840;
    readonly fnLoadTxd: 4170;
    readonly fnVehicleDeleteRw: 9312;
    readonly addrVehiclePoolPtr: 12010644;
    readonly addrModelInfoPtrsPtr: 15895364;
    readonly addrVehStructPoolPtr: 15895444;
    readonly addrTxdPoolPtr: 15894540;
    readonly addrStoredTxdPtr: 15894548;
    readonly addrRwEngineInstance: 16250708;
    readonly addrTxdPluginOffset: 15909696;
    readonly addrStreamMemoryVtable: 14444600;
    readonly addrLoadingVehModelInfoPtr: 15895380;
    readonly addrSavedAtomicReadCbPtr: 15888268;
    readonly addrAtomicReadCbSlot: 14758096;
    readonly tableIdxLoadVehicleObjectCb: 3443;
    readonly addrFrameNodeNameOffset: 13138524;
    readonly vehiclePoolStride: 2584;
    readonly offEntityPlacement: 4;
    readonly offEntityMatrix: 20;
    readonly offEntityRwObject: 24;
    readonly offEntityModelIndex: 34;
    readonly offMatrixPos: 48;
    readonly modelInfoSize: 776;
    readonly offMiRefCount: 8;
    readonly offMiTxdIndex: 10;
    readonly offMi2dCount: 13;
    readonly offMi2dIndex: 14;
    readonly offMiClump: 28;
    readonly offMiPlate: 36;
    readonly offMiVehStruct: 92;
    readonly offMiZeroBegin: 96;
    readonly offMiZeroEnd: 688;
    readonly offMiRemap: 762;
    readonly offMiAnimBlock: 772;
    readonly vtSetModelIndex: 6;
    readonly vtDeleteRw: 9;
    readonly vtSetClump: 17;
    readonly vtPreRender: 18;
    readonly vtRender: 19;
    readonly stateSize: 2576;
    readonly stateMaxVtables: 32;
    readonly stateMaxBound: 128;
    readonly stateOffVtables: 16;
    readonly stateOffBound: 528;
    readonly offFrameModellingPos: 64;
    readonly offFrameChild: 152;
    readonly offFrameNext: 156;
};
export type CvsWasmPatchResult = {
    readonly kind: "patched";
    readonly variant: "jspi" | "asyncify";
    readonly stateGlobalIdx: number;
    readonly hookPreRenderTableIdx: number;
    readonly hookRenderTableIdx: number;
    readonly wasm: Buffer<ArrayBuffer>;
} | {
    readonly kind: "skipped";
    readonly reason: string;
    readonly wasm: Buffer<ArrayBuffer>;
};
/**
 * Augments a verified production `client.wasm` or `client_asyncify.wasm` binary with the
 * Custom-Vehicle-Samp (CVS) sidecar exports and pure-WASM `PreRender`/`Render` vtable hooks.
 *
 * Returns `{ kind: "skipped", wasm: engine }` without modifying any bytes if the binary does
 * not match the verified build fingerprints or is already patched.
 */
export declare function patchWasmWithCvsSidecar(engine: Buffer<ArrayBuffer>): CvsWasmPatchResult;
