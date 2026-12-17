// Pure-TypeScript WebAssembly binary sidecar patcher for Custom-Vehicle-Samp (CVS) on the
// shipped SA-MP WebGL engine builds (`client.wasm` JSPI and `client_asyncify.wasm` Asyncify).
//
// Instead of decompiling and rebuilding 11,432 C++ functions, this patcher leaves all original
// functions untouched and appends:
//   - 1 mutable i32 global (`g_cvs_state_ptr`) holding a linear-memory `CvsHookState*`
//   - 6 tiny helper/hook functions (`cvs_set_state`, `cvs_get_state`, `cvs_vcall1`, `cvs_vcall2`,
//     `cvs_hook_prerender`, `cvs_hook_render`)
//   - 2 indirect table entries at indices 9429 and 9430 for vtable hooking of `PreRender`/`Render`
//   - 11 exports exposing verified internal GTA:SA / RenderWare functions + the 6 sidecar helpers
//
// Fail-closed: if the input WASM does not match the verified build fingerprints, it is returned
// untouched with `{ kind: "skipped" }` so upstream engine updates never cause breaking changes.
const WASM_MAGIC = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
const SECTION_TYPE = 1;
const SECTION_IMPORT = 2;
const SECTION_FUNCTION = 3;
const SECTION_TABLE = 4;
const SECTION_GLOBAL = 6;
const SECTION_EXPORT = 7;
const SECTION_ELEMENT = 9;
const SECTION_CODE = 10;
export const CVS_WASM_HOOK_VERSION = "cvs-v1";
/** Verified ABI constants for shipped `client.wasm` (JSPI) and `client_asyncify.wasm` (Asyncify). */
export const CVS_WASM_ABI = {
    buildId: "c1057c341248",
    expectedTypeCount: 349,
    expectedImportCount: 462,
    expectedImportedFuncCount: 461,
    expectedJspiFuncCount: 11432,
    expectedAsyncifyFuncCount: 11436,
    expectedTableMin: 9429,
    expectedTableMax: 9429,
    // New indirect table slots appended by `patchWasmWithCvsSidecar`:
    hookPreRenderTableIdx: 9429,
    hookRenderTableIdx: 9430,
    // Existing WASM Type section indices (identical in both JSPI and Asyncify builds):
    typeFpcast16: 0, // (i64 x 16) -> i64
    typeI32ToVoid: 1, // (i32) -> nil
    typeI32ToI32: 3, // (i32) -> i32
    typeI32I32ToI32: 4, // (i32, i32) -> i32
    typeI32I32I32ToI32: 7, // (i32, i32, i32) -> i32
    typeVoidToI32: 11, // () -> i32
    // Verified existing internal function indices (identical in both builds):
    fnFree: 461, // emscripten_builtin_free(void*)
    fnMalloc: 472, // emscripten_builtin_malloc(size_t)
    fnFindTxdSlot: 628, // CTxdStore::FindTxdSlot(char const*)
    fnAddTxdSlot: 699, // CTxdStore::AddTxdSlot(char const*)
    fnReadClump: 1253, // rw::Clump::streamRead(rw::Stream*)
    fnFrameUpdateObjects: 3840, // RwFrameUpdateObjects(rw::Frame*)
    fnLoadTxd: 4170, // CTxdStore::LoadTxd(int, rw::Stream*)
    fnVehicleDeleteRw: 9312, // byn$fpcast-emu$CVehicle::DeleteRwObject()
    // Verified linear memory global addresses (identical in both builds):
    addrVehiclePoolPtr: 0x00b74494, // CPools::ms_pVehiclePool (CPool<CVehicle>*)
    addrModelInfoPtrsPtr: 0x00f28b44, // CModelInfo::ms_modelInfoPtrs (CBaseModelInfo**)
    addrVehStructPoolPtr: 0x00f28b94, // &CVehicleModelInfo::ms_pVehicleStructPool (double deref)
    addrTxdPoolPtr: 0x00f2880c, // &CTxdStore::ms_pTxdPool (double deref)
    addrStoredTxdPtr: 0x00f28814, // &CTxdStore::ms_pStoredTxd (single deref -> RwTexDictionary**)
    addrRwEngineInstance: 0x00f7f754, // RwEngineInstance
    addrTxdPluginOffset: 0x00f2c340, // txDict plugin offset inside RwEngineInstance (+4 = current)
    addrStreamMemoryVtable: 0x00dc6838, // rw::StreamMemory vtable
    addrLoadingVehModelInfoPtr: 0x00f28b54, // &CFileLoader::gLoadingVehicleModelInfo
    addrSavedAtomicReadCbPtr: 0x00f26f8c, // &saved AtomicReadCB
    addrAtomicReadCbSlot: 0x00e130d0, // RwChunkAtomicReadCB slot
    tableIdxLoadVehicleObjectCb: 3443, // CFileLoader::LoadVehicleObjectCB table index
    addrFrameNodeNameOffset: 0x00c87a5c, // NodeName plugin offset inside RwFrame
    // Verified 32-bit C++ struct sizes & offsets (1:1 with gta-reversed VALIDATE_SIZE):
    vehiclePoolStride: 0xa18,
    offEntityPlacement: 0x04,
    offEntityMatrix: 0x14,
    offEntityRwObject: 0x18,
    offEntityModelIndex: 0x22,
    offMatrixPos: 0x30,
    modelInfoSize: 0x308,
    offMiRefCount: 0x08,
    offMiTxdIndex: 0x0a,
    offMi2dCount: 0x0d,
    offMi2dIndex: 0x0e,
    offMiClump: 0x1c,
    offMiPlate: 0x24,
    offMiVehStruct: 0x5c,
    offMiZeroBegin: 0x60,
    offMiZeroEnd: 0x2b0,
    offMiRemap: 0x2fa,
    offMiAnimBlock: 0x304,
    // Verified Itanium C++ ABI vtable slot indices (+1 vs Win32 MSVC due to D1/D0 dtors):
    vtSetModelIndex: 6,
    vtDeleteRw: 9,
    vtSetClump: 17,
    vtPreRender: 18,
    vtRender: 19,
    // CvsHookState linear memory layout shared between JS shim and pure-WASM hooks:
    stateSize: 2576,
    stateMaxVtables: 32,
    stateMaxBound: 128,
    stateOffVtables: 16,
    stateOffBound: 528,
    // RwFrame layout (librw):
    offFrameModellingPos: 0x40,
    offFrameChild: 0x98,
    offFrameNext: 0x9c,
};
function readUleb(buf, start) {
    let value = 0;
    let shift = 0;
    let pos = start;
    while (pos < buf.length && shift <= 28) {
        const byte = buf[pos++];
        value |= (byte & 0x7f) << shift;
        if ((byte & 0x80) === 0)
            return { value: value >>> 0, next: pos };
        shift += 7;
    }
    return null;
}
function encodeUleb(value) {
    const out = [];
    let v = value >>> 0;
    do {
        let byte = v & 0x7f;
        v >>>= 7;
        if (v !== 0)
            byte |= 0x80;
        out.push(byte);
    } while (v !== 0);
    return out;
}
function encodeSleb(value) {
    const out = [];
    let v = value | 0;
    let more = true;
    while (more) {
        let byte = v & 0x7f;
        v >>= 7;
        if ((v === 0 && (byte & 0x40) === 0) || (v === -1 && (byte & 0x40) !== 0)) {
            more = false;
        }
        else {
            byte |= 0x80;
        }
        out.push(byte);
    }
    return out;
}
function encodeSection(id, payload) {
    return Buffer.concat([Buffer.from([id, ...encodeUleb(payload.length)]), payload]);
}
function encodeExport(name, kind, index) {
    const nameBytes = Buffer.from(name, "utf8");
    return Buffer.concat([Buffer.from(encodeUleb(nameBytes.length)), nameBytes, Buffer.from([kind, ...encodeUleb(index)])]);
}
function encodeFunctionBody(locals, instructions) {
    const body = [...encodeUleb(locals.length)];
    for (const [count, valType] of locals) {
        body.push(...encodeUleb(count), valType);
    }
    body.push(...instructions, 0x0b);
    return Buffer.concat([Buffer.from(encodeUleb(body.length)), Buffer.from(body)]);
}
function parseSections(engine) {
    if (engine.length < 8 || !engine.subarray(0, 8).equals(WASM_MAGIC))
        return null;
    const sections = [];
    let pos = 8;
    while (pos < engine.length) {
        const id = engine[pos++];
        const sizeInfo = readUleb(engine, pos);
        if (!sizeInfo)
            return null;
        const end = sizeInfo.next + sizeInfo.value;
        if (end > engine.length)
            return null;
        sections.push({ id, payload: engine.subarray(sizeInfo.next, end) });
        pos = end;
    }
    return sections;
}
function readSectionVecCount(payload) {
    const info = readUleb(payload, 0);
    if (!info)
        return null;
    return { count: info.value, bodyStart: info.next };
}
function checkTypeSignature(typePayload, targetIdx, expectedParams, expectedResults) {
    const vec = readSectionVecCount(typePayload);
    if (!vec || targetIdx >= vec.count)
        return false;
    let pos = vec.bodyStart;
    for (let i = 0; i <= targetIdx; i++) {
        if (pos >= typePayload.length || typePayload[pos++] !== 0x60)
            return false;
        const pCount = readUleb(typePayload, pos);
        if (!pCount)
            return false;
        const pStart = pCount.next;
        const pEnd = pStart + pCount.value;
        const rCount = readUleb(typePayload, pEnd);
        if (!rCount)
            return false;
        const rStart = rCount.next;
        const rEnd = rStart + rCount.value;
        if (rEnd > typePayload.length)
            return false;
        if (i === targetIdx) {
            if (pCount.value !== expectedParams.length || rCount.value !== expectedResults.length)
                return false;
            for (let k = 0; k < expectedParams.length; k++) {
                if (typePayload[pStart + k] !== expectedParams[k])
                    return false;
            }
            for (let k = 0; k < expectedResults.length; k++) {
                if (typePayload[rStart + k] !== expectedResults[k])
                    return false;
            }
            return true;
        }
        pos = rEnd;
    }
    return false;
}
function readExportNames(exportPayload) {
    const vec = readSectionVecCount(exportPayload);
    if (!vec)
        return null;
    const names = new Set();
    let pos = vec.bodyStart;
    for (let i = 0; i < vec.count; i++) {
        const nLen = readUleb(exportPayload, pos);
        if (!nLen)
            return null;
        const nEnd = nLen.next + nLen.value;
        if (nEnd + 1 > exportPayload.length)
            return null;
        names.add(exportPayload.toString("utf8", nLen.next, nEnd));
        pos = nEnd + 1; // skip kind byte
        const idx = readUleb(exportPayload, pos);
        if (!idx)
            return null;
        pos = idx.next;
    }
    return names;
}
function countImportedFunctions(importPayload) {
    const vec = readSectionVecCount(importPayload);
    if (!vec)
        return null;
    let pos = vec.bodyStart;
    let fnCount = 0;
    for (let i = 0; i < vec.count; i++) {
        const modLen = readUleb(importPayload, pos);
        if (!modLen)
            return null;
        pos = modLen.next + modLen.value;
        const nameLen = readUleb(importPayload, pos);
        if (!nameLen)
            return null;
        pos = nameLen.next + nameLen.value;
        if (pos >= importPayload.length)
            return null;
        const kind = importPayload[pos++];
        if (kind === 0x00) {
            // func import: type index
            const tidx = readUleb(importPayload, pos);
            if (!tidx)
                return null;
            pos = tidx.next;
            fnCount += 1;
        }
        else if (kind === 0x01) {
            // table import: elemtype + limits
            if (pos + 1 >= importPayload.length)
                return null;
            pos += 1;
            const flags = importPayload[pos++];
            const min = readUleb(importPayload, pos);
            if (!min)
                return null;
            pos = min.next;
            if ((flags & 1) !== 0) {
                const max = readUleb(importPayload, pos);
                if (!max)
                    return null;
                pos = max.next;
            }
        }
        else if (kind === 0x02) {
            // memory import: limits
            if (pos >= importPayload.length)
                return null;
            const flags = importPayload[pos++];
            const min = readUleb(importPayload, pos);
            if (!min)
                return null;
            pos = min.next;
            if ((flags & 1) !== 0) {
                const max = readUleb(importPayload, pos);
                if (!max)
                    return null;
                pos = max.next;
            }
        }
        else if (kind === 0x03) {
            // global import: valtype + mut
            if (pos + 2 > importPayload.length)
                return null;
            pos += 2;
        }
        else {
            return null;
        }
    }
    return fnCount;
}
function readCodeBody(codePayload, definedFuncIdx) {
    const vec = readSectionVecCount(codePayload);
    if (!vec || definedFuncIdx < 0 || definedFuncIdx >= vec.count)
        return null;
    let pos = vec.bodyStart;
    for (let i = 0; i <= definedFuncIdx; i++) {
        const bodySize = readUleb(codePayload, pos);
        if (!bodySize)
            return null;
        const end = bodySize.next + bodySize.value;
        if (end > codePayload.length)
            return null;
        if (i === definedFuncIdx)
            return codePayload.subarray(bodySize.next, end);
        pos = end;
    }
    return null;
}
function containsI32Const(codeBody, value) {
    const pattern = Buffer.from([0x41, ...encodeSleb(value)]);
    return codeBody.indexOf(pattern) !== -1;
}
function buildHookWrapperBody(stateGlobalIdx, origFieldOffset) {
    // Params: local[0..15] : i64
    // Locals: local[16..25] : i32, local[26] : i64
    //   16=state, 17=self, 18=vt, 19=orig_tidx, 20=i, 21=count, 22=entry, 23=slot_addr, 24=saved_mi, 25=rw_obj, 26=res
    const ins = [];
    const push = (...bytes) => ins.push(...bytes);
    const pushAll16Args = () => {
        for (let a = 0; a < 16; a++)
            push(0x20, a);
    };
    // state = global.get stateGlobalIdx; if (!state) return 0i64;
    push(0x23, ...encodeUleb(stateGlobalIdx), 0x22, 16, 0x45, 0x04, 0x40, 0x42, 0x00, 0x0f, 0x0b);
    // self = i32.wrap_i64(local[0]); vt = *(u32*)self;
    push(0x20, 0, 0xa7, 0x22, 17, 0x28, 0x02, 0x00, 0x21, 18);
    // count = *(u32*)(state + 4); i = 0; orig_tidx = 0;
    push(0x20, 16, 0x28, 0x02, 0x04, 0x21, 21);
    // block $vt_done { loop $vt_loop {
    //   if (i >=_u count) br $vt_done;
    //   entry = state + 16 + (i << 4);
    //   if (*(u32*)entry == vt) { orig_tidx = *(u32*)(entry + origFieldOffset); br $vt_done; }
    //   i += 1; br $vt_loop;
    // }}
    push(0x02, 0x40, 0x03, 0x40);
    push(0x20, 20, 0x20, 21, 0x4f, 0x0d, 0x01); // i >=_u count -> br 1 ($vt_done)
    push(0x20, 16, 0x41, 16, 0x6a, 0x20, 20, 0x41, 4, 0x74, 0x6a, 0x22, 22); // entry
    push(0x28, 0x02, 0x00, 0x20, 18, 0x46, 0x04, 0x40); // if (*(u32*)entry == vt)
    push(0x20, 22, 0x28, 0x02, origFieldOffset, 0x21, 19, 0x0c, 0x02); // orig_tidx = ...; br 2 ($vt_done)
    push(0x0b); // end if
    push(0x20, 20, 0x41, 1, 0x6a, 0x21, 20, 0x0c, 0x00); // i++; br 0 ($vt_loop)
    push(0x0b, 0x0b); // end loop, end block
    // if (!orig_tidx) return 0i64;
    push(0x20, 19, 0x45, 0x04, 0x40, 0x42, 0x00, 0x0f, 0x0b);
    // count = *(u32*)(state + 8);
    // if (count != 0) {
    //   rw_obj = *(u32*)(self + *(u32*)(state + 12));
    //   i = 0;
    //   block $b_done { loop $b_loop {
    //     if (i >=_u count) br $b_done;
    //     entry = state + 528 + (i << 4);
    //     if (*(u32*)entry == self) {
    //       if (*(u32*)(entry + 4) == rw_obj) {
    //         slot_addr = *(u32*)(*(u32*)state) + (*(u32*)(entry + 8) << 2);
    //         saved_mi = *(u32*)slot_addr;
    //         *(u32*)slot_addr = *(u32*)(entry + 12);
    //         res = call_indirect 0 (type 0) (a0..a15, orig_tidx);
    //         *(u32*)slot_addr = saved_mi;
    //         return res;
    //       }
    //     }
    //     i += 1; br $b_loop;
    //   }}
    // }
    push(0x20, 16, 0x28, 0x02, 0x08, 0x22, 21, 0x04, 0x40); // if (count != 0)
    push(0x20, 17, 0x20, 16, 0x28, 0x02, 0x0c, 0x6a, 0x28, 0x02, 0x00, 0x21, 25); // rw_obj
    push(0x41, 0x00, 0x21, 20); // i = 0
    push(0x02, 0x40, 0x03, 0x40); // block $b_done, loop $b_loop
    push(0x20, 20, 0x20, 21, 0x4f, 0x0d, 0x01); // i >=_u count -> br 1
    push(0x20, 16, 0x41, ...encodeSleb(CVS_WASM_ABI.stateOffBound), 0x6a, 0x20, 20, 0x41, 4, 0x74, 0x6a, 0x22, 22);
    push(0x28, 0x02, 0x00, 0x20, 17, 0x46, 0x04, 0x40); // if (entry.veh_ptr == self)
    push(0x20, 22, 0x28, 0x02, 0x04, 0x20, 25, 0x46, 0x04, 0x40); // if (entry.expected_clump == rw_obj)
    // slot_addr = *(u32*)(*(u32*)state) + (entry.base_model_id << 2)
    push(0x20, 16, 0x28, 0x02, 0x00, 0x28, 0x02, 0x00);
    push(0x20, 22, 0x28, 0x02, 0x08, 0x41, 2, 0x74, 0x6a, 0x22, 23);
    // saved_mi = *(u32*)slot_addr
    push(0x28, 0x02, 0x00, 0x21, 24);
    // *(u32*)slot_addr = entry.custom_mi_ptr
    push(0x20, 23, 0x20, 22, 0x28, 0x02, 0x0c, 0x36, 0x02, 0x00);
    // res = call_indirect 0 (type 0) (a0..a15, orig_tidx)
    pushAll16Args();
    push(0x20, 19, 0x11, 0x00, 0x00, 0x21, 26);
    // *(u32*)slot_addr = saved_mi
    push(0x20, 23, 0x20, 24, 0x36, 0x02, 0x00);
    // return res
    push(0x20, 26, 0x0f);
    push(0x0b, 0x0b); // end if rw_obj, end if veh_ptr
    push(0x20, 20, 0x41, 1, 0x6a, 0x21, 20, 0x0c, 0x00); // i++; br $b_loop
    push(0x0b, 0x0b, 0x0b); // end loop, end block, end if count
    // Unmatched fast path: return call_indirect 0 (type 0) (a0..a15, orig_tidx)
    pushAll16Args();
    push(0x20, 19, 0x11, 0x00, 0x00);
    return encodeFunctionBody([
        [10, 0x7f], // 10 x i32 (locals 16..25)
        [1, 0x7e], // 1 x i64 (local 26)
    ], ins);
}
function buildVcallBody(argCount) {
    const ins = [];
    ins.push(0x20, 1, 0xad); // i64.extend_i32_u(arg0)
    if (argCount === 2)
        ins.push(0x20, 2, 0xad); // i64.extend_i32_u(arg1)
    const zeros = 16 - argCount;
    for (let i = 0; i < zeros; i++)
        ins.push(0x42, 0x00);
    ins.push(0x20, 0, 0x11, 0x00, 0x00, 0xa7); // call_indirect 0 (type 0); i32.wrap_i64
    return encodeFunctionBody([], ins);
}
/**
 * Augments a verified production `client.wasm` or `client_asyncify.wasm` binary with the
 * Custom-Vehicle-Samp (CVS) sidecar exports and pure-WASM `PreRender`/`Render` vtable hooks.
 *
 * Returns `{ kind: "skipped", wasm: engine }` without modifying any bytes if the binary does
 * not match the verified build fingerprints or is already patched.
 */
export function patchWasmWithCvsSidecar(engine) {
    const sections = parseSections(engine);
    if (!sections)
        return { kind: "skipped", reason: "invalid_wasm", wasm: engine };
    const byId = new Map();
    for (const sec of sections) {
        if (sec.id !== 0)
            byId.set(sec.id, sec);
    }
    const typeSec = byId.get(SECTION_TYPE);
    const importSec = byId.get(SECTION_IMPORT);
    const funcSec = byId.get(SECTION_FUNCTION);
    const tableSec = byId.get(SECTION_TABLE);
    const globalSec = byId.get(SECTION_GLOBAL);
    const exportSec = byId.get(SECTION_EXPORT);
    const elemSec = byId.get(SECTION_ELEMENT);
    const codeSec = byId.get(SECTION_CODE);
    if (!typeSec || !importSec || !funcSec || !tableSec || !globalSec || !exportSec || !elemSec || !codeSec) {
        return { kind: "skipped", reason: "missing_required_section", wasm: engine };
    }
    const exportNames = readExportNames(exportSec.payload);
    if (!exportNames)
        return { kind: "skipped", reason: "malformed_exports", wasm: engine };
    if (exportNames.has("cvs_set_state"))
        return { kind: "skipped", reason: "already_patched", wasm: engine };
    const typeVec = readSectionVecCount(typeSec.payload);
    const importVec = readSectionVecCount(importSec.payload);
    const funcVec = readSectionVecCount(funcSec.payload);
    const globalVec = readSectionVecCount(globalSec.payload);
    const exportVec = readSectionVecCount(exportSec.payload);
    const elemVec = readSectionVecCount(elemSec.payload);
    const codeVec = readSectionVecCount(codeSec.payload);
    if (!typeVec || !importVec || !funcVec || !globalVec || !exportVec || !elemVec || !codeVec) {
        return { kind: "skipped", reason: "malformed_section_header", wasm: engine };
    }
    if (typeVec.count !== CVS_WASM_ABI.expectedTypeCount) {
        return { kind: "skipped", reason: `type_count_mismatch:${typeVec.count}`, wasm: engine };
    }
    if (importVec.count !== CVS_WASM_ABI.expectedImportCount) {
        return { kind: "skipped", reason: `import_count_mismatch:${importVec.count}`, wasm: engine };
    }
    if (funcVec.count !== codeVec.count) {
        return { kind: "skipped", reason: "func_code_count_mismatch", wasm: engine };
    }
    let variant;
    if (funcVec.count === CVS_WASM_ABI.expectedJspiFuncCount) {
        variant = "jspi";
    }
    else if (funcVec.count === CVS_WASM_ABI.expectedAsyncifyFuncCount) {
        variant = "asyncify";
    }
    else {
        return { kind: "skipped", reason: `func_count_mismatch:${funcVec.count}`, wasm: engine };
    }
    // Verify the exact 6 Type section entries we bind to:
    const i64x16 = Array.from({ length: 16 }, () => 0x7e);
    if (!checkTypeSignature(typeSec.payload, CVS_WASM_ABI.typeFpcast16, i64x16, [0x7e]) ||
        !checkTypeSignature(typeSec.payload, CVS_WASM_ABI.typeI32ToVoid, [0x7f], []) ||
        !checkTypeSignature(typeSec.payload, CVS_WASM_ABI.typeI32ToI32, [0x7f], [0x7f]) ||
        !checkTypeSignature(typeSec.payload, CVS_WASM_ABI.typeI32I32ToI32, [0x7f, 0x7f], [0x7f]) ||
        !checkTypeSignature(typeSec.payload, CVS_WASM_ABI.typeI32I32I32ToI32, [0x7f, 0x7f, 0x7f], [0x7f]) ||
        !checkTypeSignature(typeSec.payload, CVS_WASM_ABI.typeVoidToI32, [], [0x7f])) {
        return { kind: "skipped", reason: "type_signature_mismatch", wasm: engine };
    }
    // Verify Table[0] is funcref with limits (9429, 9429):
    const tableVec = readSectionVecCount(tableSec.payload);
    if (!tableVec || tableVec.count !== 1)
        return { kind: "skipped", reason: "table_count_mismatch", wasm: engine };
    const tPos = tableVec.bodyStart;
    if (tableSec.payload[tPos] !== 0x70)
        return { kind: "skipped", reason: "table_not_funcref", wasm: engine };
    const tFlags = tableSec.payload[tPos + 1];
    const tMin = readUleb(tableSec.payload, tPos + 2);
    if (!tMin || tMin.value !== CVS_WASM_ABI.expectedTableMin) {
        return { kind: "skipped", reason: "table_min_mismatch", wasm: engine };
    }
    if ((tFlags & 1) !== 0) {
        const tMax = readUleb(tableSec.payload, tMin.next);
        if (!tMax || tMax.value !== CVS_WASM_ABI.expectedTableMax) {
            return { kind: "skipped", reason: "table_max_mismatch", wasm: engine };
        }
    }
    const impCount = countImportedFunctions(importSec.payload);
    if (impCount !== CVS_WASM_ABI.expectedImportedFuncCount) {
        return { kind: "skipped", reason: `imported_func_count_mismatch:${impCount}`, wasm: engine };
    }
    const findTxdBody = readCodeBody(codeSec.payload, CVS_WASM_ABI.fnFindTxdSlot - impCount);
    const addTxdBody = readCodeBody(codeSec.payload, CVS_WASM_ABI.fnAddTxdSlot - impCount);
    const loadTxdBody = readCodeBody(codeSec.payload, CVS_WASM_ABI.fnLoadTxd - impCount);
    const vehDelBody = readCodeBody(codeSec.payload, CVS_WASM_ABI.fnVehicleDeleteRw - impCount);
    const clumpReadBody = readCodeBody(codeSec.payload, CVS_WASM_ABI.fnReadClump - impCount);
    const frameUpdBody = readCodeBody(codeSec.payload, CVS_WASM_ABI.fnFrameUpdateObjects - impCount);
    if (!findTxdBody ||
        !addTxdBody ||
        !loadTxdBody ||
        !vehDelBody ||
        !clumpReadBody ||
        !frameUpdBody ||
        !containsI32Const(findTxdBody, CVS_WASM_ABI.addrTxdPoolPtr) ||
        !containsI32Const(addTxdBody, CVS_WASM_ABI.addrTxdPoolPtr) ||
        !containsI32Const(loadTxdBody, CVS_WASM_ABI.addrTxdPoolPtr) ||
        !containsI32Const(vehDelBody, CVS_WASM_ABI.addrModelInfoPtrsPtr) ||
        !containsI32Const(frameUpdBody, CVS_WASM_ABI.addrRwEngineInstance)) {
        return { kind: "skipped", reason: "function_fingerprint_mismatch", wasm: engine };
    }
    // Compute indices for our appended global, 6 functions, and 2 table entries:
    const stateGlobalIdx = globalVec.count;
    const baseFuncIdx = impCount + funcVec.count;
    const fnSetState = baseFuncIdx + 0;
    const fnGetState = baseFuncIdx + 1;
    const fnVcall1 = baseFuncIdx + 2;
    const fnVcall2 = baseFuncIdx + 3;
    const fnHookPreRender = baseFuncIdx + 4;
    const fnHookRender = baseFuncIdx + 5;
    // 1. Function section: append 6 type indices
    const addedTypeIndices = [
        CVS_WASM_ABI.typeI32ToVoid,
        CVS_WASM_ABI.typeVoidToI32,
        CVS_WASM_ABI.typeI32I32ToI32,
        CVS_WASM_ABI.typeI32I32I32ToI32,
        CVS_WASM_ABI.typeFpcast16,
        CVS_WASM_ABI.typeFpcast16,
    ];
    const newFuncPayload = Buffer.concat([
        Buffer.from(encodeUleb(funcVec.count + addedTypeIndices.length)),
        funcSec.payload.subarray(funcVec.bodyStart),
        Buffer.from(addedTypeIndices.flatMap(encodeUleb)),
    ]);
    // 2. Table section: bump Table[0] limits from (9429, 9429) to (9431, 9431)
    const newTableSize = CVS_WASM_ABI.expectedTableMin + 2;
    const newTablePayload = Buffer.from([
        0x01, // 1 table
        0x70, // funcref
        tFlags,
        ...encodeUleb(newTableSize),
        ...((tFlags & 1) !== 0 ? encodeUleb(newTableSize) : []),
    ]);
    // 3. Global section: append 1 mutable i32 global initialized to 0
    const newGlobalEntry = Buffer.from([0x7f, 0x01, 0x41, 0x00, 0x0b]);
    const newGlobalPayload = Buffer.concat([
        Buffer.from(encodeUleb(globalVec.count + 1)),
        globalSec.payload.subarray(globalVec.bodyStart),
        newGlobalEntry,
    ]);
    // 4. Export section: append 13 function exports (self-contained even when Emscripten minifies exports on Asyncify)
    const addedExports = [
        ["cvs_malloc", CVS_WASM_ABI.fnMalloc],
        ["cvs_free", CVS_WASM_ABI.fnFree],
        ["cvs_find_txd_slot", CVS_WASM_ABI.fnFindTxdSlot],
        ["cvs_add_txd_slot", CVS_WASM_ABI.fnAddTxdSlot],
        ["cvs_load_txd", CVS_WASM_ABI.fnLoadTxd],
        ["cvs_read_clump", CVS_WASM_ABI.fnReadClump],
        ["cvs_frame_update_objects", CVS_WASM_ABI.fnFrameUpdateObjects],
        ["cvs_set_state", fnSetState],
        ["cvs_get_state", fnGetState],
        ["cvs_vcall1", fnVcall1],
        ["cvs_vcall2", fnVcall2],
        ["cvs_hook_prerender", fnHookPreRender],
        ["cvs_hook_render", fnHookRender],
    ];
    const newExportPayload = Buffer.concat([
        Buffer.from(encodeUleb(exportVec.count + addedExports.length)),
        exportSec.payload.subarray(exportVec.bodyStart),
        ...addedExports.map(([name, idx]) => encodeExport(name, 0x00, idx)),
    ]);
    // 5. Element section: append 1 active segment placing [fnHookPreRender, fnHookRender] at table[9429..9430]
    const newElemSegment = Buffer.from([
        0x00, // flags: active, table 0
        0x41,
        ...encodeSleb(CVS_WASM_ABI.hookPreRenderTableIdx),
        0x0b,
        0x02, // 2 function indices
        ...encodeUleb(fnHookPreRender),
        ...encodeUleb(fnHookRender),
    ]);
    const newElemPayload = Buffer.concat([
        Buffer.from(encodeUleb(elemVec.count + 1)),
        elemSec.payload.subarray(elemVec.bodyStart),
        newElemSegment,
    ]);
    // 6. Code section: append 6 function bodies
    const setStateBody = encodeFunctionBody([], [0x20, 0x00, 0x24, ...encodeUleb(stateGlobalIdx)]);
    const getStateBody = encodeFunctionBody([], [0x23, ...encodeUleb(stateGlobalIdx)]);
    const vcall1Body = buildVcallBody(1);
    const vcall2Body = buildVcallBody(2);
    const hookPreRenderBody = buildHookWrapperBody(stateGlobalIdx, 4);
    const hookRenderBody = buildHookWrapperBody(stateGlobalIdx, 8);
    const newCodePayload = Buffer.concat([
        Buffer.from(encodeUleb(codeVec.count + 6)),
        codeSec.payload.subarray(codeVec.bodyStart),
        setStateBody,
        getStateBody,
        vcall1Body,
        vcall2Body,
        hookPreRenderBody,
        hookRenderBody,
    ]);
    // Reassemble all sections in original order (preserving custom/DataCount/Data/Start sections):
    const replacements = new Map([
        [SECTION_FUNCTION, newFuncPayload],
        [SECTION_TABLE, newTablePayload],
        [SECTION_GLOBAL, newGlobalPayload],
        [SECTION_EXPORT, newExportPayload],
        [SECTION_ELEMENT, newElemPayload],
        [SECTION_CODE, newCodePayload],
    ]);
    const outParts = [WASM_MAGIC];
    for (const sec of sections) {
        const nextPayload = replacements.get(sec.id) ?? sec.payload;
        outParts.push(encodeSection(sec.id, nextPayload));
    }
    return {
        kind: "patched",
        variant,
        stateGlobalIdx,
        hookPreRenderTableIdx: CVS_WASM_ABI.hookPreRenderTableIdx,
        hookRenderTableIdx: CVS_WASM_ABI.hookRenderTableIdx,
        wasm: Buffer.concat(outParts),
    };
}
