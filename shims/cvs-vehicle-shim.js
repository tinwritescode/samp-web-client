(() => {
  "use strict";
  if (globalThis.gtavlcCvs) return;

  // Verified production client.wasm / client_asyncify.wasm (build c1057c341248) ABI constants.
  const ABI = Object.freeze({
    HOOK_PRERENDER_TIDX: 9429,
    HOOK_RENDER_TIDX: 9430,
    ADDR_VEHICLE_POOL_PTR: 0x00b74494,
    ADDR_MODEL_INFO_PTRS_PTR: 0x00f28b44,
    ADDR_VEH_STRUCT_POOL_PTR: 0x00f28b94,
    ADDR_TXD_POOL_PTR: 0x00f2880c,
    ADDR_RW_ENGINE_INSTANCE: 0x00f7f754,
    ADDR_TXD_PLUGIN_OFFSET: 0x00f2c340,
    ADDR_STREAM_MEMORY_VTABLE: 0x00dc6838,
    ADDR_LOADING_VEH_MI_PTR: 0x00f28b54,
    ADDR_ATOMIC_READ_CB_SLOT: 0x00e130d0,
    TIDX_LOAD_VEHICLE_OBJECT_CB: 3443,
    ADDR_FRAME_NODENAME_OFFSET: 0x00c87a5c,
    VEHICLE_STRIDE: 0xa18,
    OFF_ENT_PLACEMENT: 0x04,
    OFF_ENT_MATRIX: 0x14,
    OFF_ENT_RW_OBJECT: 0x18,
    OFF_ENT_MODEL_INDEX: 0x22,
    OFF_MATRIX_POS: 0x30,
    MODEL_INFO_SIZE: 0x308,
    OFF_MI_REF_COUNT: 0x08,
    OFF_MI_TXD_INDEX: 0x0a,
    OFF_MI_2D_COUNT: 0x0d,
    OFF_MI_2D_INDEX: 0x0e,
    OFF_MI_CLUMP: 0x1c,
    OFF_MI_PLATE: 0x24,
    OFF_MI_VEH_STRUCT: 0x5c,
    OFF_MI_ZERO_BEGIN: 0x60,
    OFF_MI_ZERO_END: 0x2b0,
    OFF_MI_REMAP: 0x2fa,
    OFF_MI_ANIM_BLOCK: 0x304,
    VT_SET_MODEL_INDEX: 6,
    VT_DELETE_RW: 9,
    VT_SET_CLUMP: 17,
    VT_PRERENDER: 18,
    VT_RENDER: 19,
    STATE_SIZE: 2576,
    STATE_MAX_VTABLES: 32,
    STATE_MAX_BOUND: 128,
    STATE_OFF_VTABLES: 16,
    STATE_OFF_BOUND: 528,
    OFF_FRAME_POS: 0x40,
    OFF_FRAME_CHILD: 0x98,
    OFF_FRAME_NEXT: 0x9c,
    TXD_DEF_SIZE: 12,
    RW_ID_CLUMP: 0x10,
  });

  const CACHE_NAME = "gtavlc-cvs-v1";
  const MATCH_RADIUS_SQ = 100.0; // 10m match radius (same strategy as vehskin.asi)
  const POLL_INTERVAL_MS = 1500;
  const MAX_BACKOFF_MS = 30000;

  function isMobileOrIos() {
    try {
      if (typeof navigator === "object" && navigator !== null) {
        if (
          /iPhone|iPad|iPod|Android|Mobile|CriOS|FxiOS/i.test(navigator.userAgent || "") ||
          (navigator.platform === "MacIntel" && (navigator.maxTouchPoints || 0) > 1)
        ) {
          return true;
        }
      }
      if (typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches) {
        return true;
      }
    } catch {}
    return false;
  }

  // Standard IEEE CRC32 table for verifying downloaded .dff / .txd payloads against /cvs/manifest.
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[i] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  function findRwChunkPayloadOffset(bytes, targetType) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let off = 0;
    while (off + 12 <= bytes.length) {
      const type = dv.getUint32(off, true);
      const size = dv.getUint32(off + 4, true);
      if (type === targetType) {
        return off + 12 <= bytes.length ? off + 12 : -1;
      }
      if (size > bytes.length - off - 12) return -1;
      off += 12 + size;
    }
    return -1;
  }

  function parseManifest(text) {
    const out = new Map();
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line.startsWith("M|")) continue;
      const p = line.split("|");
      if (p.length < 9) continue;
      const id = Number.parseInt(p[1], 10);
      const base = Number.parseInt(p[2], 10);
      const dff = p[3] || "";
      const txd = p[4] || "";
      if (!Number.isFinite(id) || !Number.isFinite(base) || base < 400 || base > 611 || !dff || !txd) continue;
      out.set(id, {
        id,
        base,
        dff,
        txd,
        dffSize: Number.parseInt(p[5], 10) || 0,
        txdSize: Number.parseInt(p[6], 10) || 0,
        dffCrc: (Number.parseInt(p[7], 10) || 0) >>> 0,
        txdCrc: (Number.parseInt(p[8], 10) || 0) >>> 0,
        ifp: p[9] || "",
        hlX: Number.parseFloat(p[12]) || 0,
        hlY: Number.parseFloat(p[13]) || 0,
        hlZ: Number.parseFloat(p[14]) || 0,
        tlX: Number.parseFloat(p[15]) || 0,
        tlY: Number.parseFloat(p[16]) || 0,
        tlZ: Number.parseFloat(p[17]) || 0,
        fwY: Number.parseFloat(p[18]) || 0,
        fwZ: Number.parseFloat(p[19]) || 0,
        rwY: Number.parseFloat(p[20]) || 0,
        rwZ: Number.parseFloat(p[21]) || 0,
      });
    }
    return out;
  }

  function parseVehicles(text) {
    const list = [];
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line.startsWith("V|")) continue;
      const p = line.split("|");
      if (p.length < 6) continue;
      const vid = Number.parseInt(p[1], 10);
      const custom = Number.parseInt(p[2], 10);
      const x = Number.parseFloat(p[3]);
      const y = Number.parseFloat(p[4]);
      const z = Number.parseFloat(p[5]);
      if (!Number.isFinite(vid) || !Number.isFinite(custom) || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
      list.push({ vid, custom, x, y, z });
    }
    return list;
  }

  const state = {
    phase: "idle",
    lastError: null,
    statePtr: 0,
    models: new Map(), // customId -> manifest entry
    fileBytes: new Map(), // filename -> Uint8Array (transient; freed right after WASM load)
    loaded: new Map(), // customId -> { ok, tried, base, cmi, txdSlot, model }
    hookedVtables: new Map(), // vtPtr -> { origPre, origRen }
    bound: new Map(), // vehPtr -> { vid, custom, base, clump, flag, cmi }
    vehicles: [],
    disabled: false,
    manifestLoaded: false,
    progressSent: false,
    pollTimer: null,
    fetching: false,
    backoffMs: POLL_INTERVAL_MS,
    backoffUntil: 0,
  };

  function getWasm() {
    const w = globalThis.__gtavlcWasm;
    if (
      !w ||
      !w.rawExports ||
      typeof w.rawExports.cvs_set_state !== "function" ||
      typeof w.rawExports.cvs_malloc !== "function" ||
      typeof w.rawExports.cvs_free !== "function"
    ) {
      return null;
    }
    return w;
  }

  function isWasmSafe(wasm) {
    if (!wasm || globalThis.notsaEngineDead) return false;
    if (typeof wasm.isReading === "function" && wasm.isReading()) return false;
    if (typeof wasm.isFrameIdle === "function") return Boolean(wasm.isFrameIdle());
    if (typeof wasm.isIdle === "function") return Boolean(wasm.isIdle());
    return false;
  }

  function getParams() {
    const q = new URLSearchParams(typeof location !== "undefined" ? location.search : "");
    return {
      base: typeof globalThis.__gtavlcCvsBase === "string" ? globalThis.__gtavlcCvsBase : "/cvs",
      nick: q.get("nick") || globalThis.notsaPlayerNick || "",
      ticket: q.get("ticket") || "",
      cvsParam: q.get("cvs"),
    };
  }

  function isDisabledByPlatform() {
    const { cvsParam } = getParams();
    if (cvsParam === "0") return true;
    if (isMobileOrIos() && cvsParam !== "1") return true;
    return false;
  }

  function buildUrl(endpoint, extraParams) {
    const { base, ticket, cvsParam } = getParams();
    const qs = new URLSearchParams(extraParams || {});
    if (ticket) qs.set("ticket", ticket);
    if (cvsParam === "1") qs.set("cvs", "1");
    const s = qs.toString();
    return s ? `${base}${endpoint}?${s}` : `${base}${endpoint}`;
  }

  // Stable CacheStorage key without ephemeral session ticket query params.
  function buildCacheKey(name) {
    const { base } = getParams();
    return `${base}/files/${encodeURIComponent(name)}`;
  }

  function noteRateLimit(res) {
    let waitMs = Math.min(MAX_BACKOFF_MS, state.backoffMs * 2);
    try {
      const ra = res?.headers?.get?.("retry-after");
      if (ra) {
        const secs = Number(ra);
        if (Number.isFinite(secs) && secs > 0) waitMs = Math.min(MAX_BACKOFF_MS, Math.max(POLL_INTERVAL_MS, secs * 1000));
      }
    } catch {}
    state.backoffMs = waitMs;
    state.backoffUntil = Date.now() + waitMs;
  }

  function resetBackoff() {
    state.backoffMs = POLL_INTERVAL_MS;
    state.backoffUntil = 0;
  }

  function allocCString(wasm, str) {
    const encoded = new TextEncoder().encode(str);
    const ptr = wasm.rawExports.cvs_malloc(encoded.length + 1) >>> 0;
    if (!ptr) return 0;
    const u8 = wasm.getU8();
    u8.set(encoded, ptr);
    u8[ptr + encoded.length] = 0;
    return ptr;
  }

  function readCString(u8, ptr, maxLen = 64) {
    if (!ptr) return "";
    let end = ptr;
    const lim = Math.min(u8.length, ptr + maxLen);
    while (end < lim && u8[end] !== 0) end++;
    return new TextDecoder().decode(u8.subarray(ptr, end));
  }

  function ensureStateBuffer(wasm) {
    if (state.statePtr) return state.statePtr;
    if (!isWasmSafe(wasm)) return 0;
    const ptr = wasm.rawExports.cvs_malloc(ABI.STATE_SIZE) >>> 0;
    if (!ptr) return 0;
    wasm.getU8().fill(0, ptr, ptr + ABI.STATE_SIZE);
    const u32 = wasm.getU32();
    u32[ptr >> 2] = ABI.ADDR_MODEL_INFO_PTRS_PTR;
    u32[(ptr + 4) >> 2] = 0; // vtable_count
    u32[(ptr + 8) >> 2] = 0; // bound_count
    u32[(ptr + 12) >> 2] = ABI.OFF_ENT_RW_OBJECT;
    wasm.rawExports.cvs_set_state(ptr);
    state.statePtr = ptr;
    return ptr;
  }

  function syncBoundTable(wasm) {
    const ptr = ensureStateBuffer(wasm);
    if (!ptr) return;
    const u32 = wasm.getU32();
    let count = 0;
    for (const [vehPtr, b] of state.bound) {
      if (count >= ABI.STATE_MAX_BOUND) break;
      const baseOff = (ptr + ABI.STATE_OFF_BOUND + count * 16) >> 2;
      u32[baseOff] = vehPtr >>> 0;
      u32[baseOff + 1] = b.clump >>> 0;
      u32[baseOff + 2] = b.base >>> 0;
      u32[baseOff + 3] = b.cmi >>> 0;
      count++;
    }
    u32[(ptr + 8) >> 2] = count;
  }

  function ensureVtableHooked(wasm, vtPtr) {
    if (!vtPtr || state.hookedVtables.has(vtPtr)) return state.hookedVtables.get(vtPtr) || null;
    const statePtr = ensureStateBuffer(wasm);
    if (!statePtr) return null;
    if (state.hookedVtables.size >= ABI.STATE_MAX_VTABLES) return null;

    const u32 = wasm.getU32();
    const origPre = u32[(vtPtr + ABI.VT_PRERENDER * 4) >> 2] >>> 0;
    const origRen = u32[(vtPtr + ABI.VT_RENDER * 4) >> 2] >>> 0;
    if (!origPre || !origRen || origPre === ABI.HOOK_PRERENDER_TIDX || origRen === ABI.HOOK_RENDER_TIDX) {
      return null;
    }

    const idx = state.hookedVtables.size;
    const entryWord = (statePtr + ABI.STATE_OFF_VTABLES + idx * 16) >> 2;
    u32[entryWord] = vtPtr >>> 0;
    u32[entryWord + 1] = origPre;
    u32[entryWord + 2] = origRen;
    u32[entryWord + 3] = 0;
    u32[(statePtr + 4) >> 2] = idx + 1;

    // Patch CVehicle subclass vtable slots in WASM linear memory (no VirtualProtect needed!).
    u32[(vtPtr + ABI.VT_PRERENDER * 4) >> 2] = ABI.HOOK_PRERENDER_TIDX;
    u32[(vtPtr + ABI.VT_RENDER * 4) >> 2] = ABI.HOOK_RENDER_TIDX;

    const rec = { origPre, origRen };
    state.hookedVtables.set(vtPtr, rec);
    return rec;
  }

  function getTxdPoolPtr(wasm) {
    const u32 = wasm.getU32();
    const p1 = u32[ABI.ADDR_TXD_POOL_PTR >> 2] >>> 0;
    return p1 ? u32[p1 >> 2] >>> 0 : 0;
  }

  function getTxdDict(wasm, slot) {
    const pool = getTxdPoolPtr(wasm);
    if (!pool || slot < 0) return 0;
    const u32 = wasm.getU32();
    const objs = u32[pool >> 2] >>> 0;
    if (!objs) return 0;
    return u32[(objs + slot * ABI.TXD_DEF_SIZE) >> 2] >>> 0;
  }

  function adjustTxdRef(wasm, slot, delta) {
    const pool = getTxdPoolPtr(wasm);
    if (!pool || slot < 0) return;
    const u32 = wasm.getU32();
    const objs = u32[pool >> 2] >>> 0;
    if (!objs) return;
    const refAddr = objs + slot * ABI.TXD_DEF_SIZE + 4;
    const u16 = wasm.getU16();
    const cur = u16[refAddr >> 1];
    const next = cur + delta;
    u16[refAddr >> 1] = next > 0 ? next : 0;
  }

  function getCurrentTxdSlotAddr(wasm) {
    const u32 = wasm.getU32();
    const eng = u32[ABI.ADDR_RW_ENGINE_INSTANCE >> 2] >>> 0;
    const off = u32[ABI.ADDR_TXD_PLUGIN_OFFSET >> 2] >>> 0;
    return eng ? (eng + off + 4) >>> 0 : 0;
  }

  function vehStructPoolHasRoom(wasm) {
    const u32 = wasm.getU32();
    const p1 = u32[ABI.ADDR_VEH_STRUCT_POOL_PTR >> 2] >>> 0;
    const pool = p1 ? u32[p1 >> 2] >>> 0 : 0;
    if (!pool) return false;
    const byteMap = u32[(pool + 4) >> 2] >>> 0;
    const size = u32[(pool + 8) >> 2] | 0;
    if (!byteMap || size <= 0 || size > 4096) return false;
    const u8 = wasm.getU8();
    for (let i = 0; i < size; i++) {
      if ((u8[byteMap + i] & 0x80) !== 0) return true;
    }
    return false;
  }

  function findRwFrame(wasm, framePtr, targetName) {
    if (!framePtr) return 0;
    const u32 = wasm.getU32();
    const u8 = wasm.getU8();
    const nameOff = u32[ABI.ADDR_FRAME_NODENAME_OFFSET >> 2] | 0;
    const stack = [framePtr];
    let guard = 0;
    while (stack.length > 0 && guard++ < 512) {
      const f = stack.pop();
      if (!f) continue;
      if (nameOff > 0 && readCString(u8, f + nameOff, 32).toLowerCase() === targetName) return f;
      const next = u32[(f + ABI.OFF_FRAME_NEXT) >> 2] >>> 0;
      const child = u32[(f + ABI.OFF_FRAME_CHILD) >> 2] >>> 0;
      if (next) stack.push(next);
      if (child) stack.push(child);
    }
    return 0;
  }

  function applyIniOffsets(wasm, model, cmiPtr) {
    const u32 = wasm.getU32();
    const f32 = wasm.getF32();
    const vs = u32[(cmiPtr + ABI.OFF_MI_VEH_STRUCT) >> 2] >>> 0;
    if (vs) {
      // CVehicleStructure::m_avDummyPos[0..3]: 0=front headlight, 1=front headlight L/R, 2/3=taillights
      if (model.hlX || model.hlY || model.hlZ) {
        f32[(vs + 0) >> 2] += model.hlX;
        f32[(vs + 4) >> 2] += model.hlY;
        f32[(vs + 8) >> 2] += model.hlZ;
      }
      if (model.tlX || model.tlY || model.tlZ) {
        f32[(vs + 12) >> 2] += model.tlX;
        f32[(vs + 16) >> 2] += model.tlY;
        f32[(vs + 20) >> 2] += model.tlZ;
      }
    }
    if (!model.fwY && !model.fwZ && !model.rwY && !model.rwZ) return;
    const clump = u32[(cmiPtr + ABI.OFF_MI_CLUMP) >> 2] >>> 0;
    const root = clump ? u32[(clump + 4) >> 2] >>> 0 : 0;
    if (!root) return;
    const fwNames = ["wheel_rf_dummy", "wheel_lf_dummy", "wheel_front", "mudguard"];
    const rwNames = ["wheel_rb_dummy", "wheel_lb_dummy", "wheel_rear"];
    for (const name of fwNames) {
      if (!model.fwY && !model.fwZ) break;
      const f = findRwFrame(wasm, root, name);
      if (f) {
        const fp = wasm.getF32();
        fp[(f + ABI.OFF_FRAME_POS + 4) >> 2] += model.fwY;
        fp[(f + ABI.OFF_FRAME_POS + 8) >> 2] += model.fwZ;
        wasm.rawExports.cvs_frame_update_objects(f);
      }
    }
    for (const name of rwNames) {
      if (!model.rwY && !model.rwZ) break;
      const r = findRwFrame(wasm, root, name);
      if (r) {
        const fp = wasm.getF32();
        fp[(r + ABI.OFF_FRAME_POS + 4) >> 2] += model.rwY;
        fp[(r + ABI.OFF_FRAME_POS + 8) >> 2] += model.rwZ;
        wasm.rawExports.cvs_frame_update_objects(r);
      }
    }
  }

  function createMemoryStream(wasm, bytes, initialPosition = 0) {
    const bufPtr = wasm.rawExports.cvs_malloc(bytes.length) >>> 0;
    if (!bufPtr) return null;
    const streamPtr = wasm.rawExports.cvs_malloc(20) >>> 0;
    if (!streamPtr) {
      wasm.rawExports.cvs_free(bufPtr);
      return null;
    }
    wasm.getU8().set(bytes, bufPtr);
    const u32 = wasm.getU32();
    u32[streamPtr >> 2] = ABI.ADDR_STREAM_MEMORY_VTABLE;
    u32[(streamPtr + 4) >> 2] = bufPtr;
    u32[(streamPtr + 8) >> 2] = bytes.length;
    u32[(streamPtr + 12) >> 2] = bytes.length;
    u32[(streamPtr + 16) >> 2] = initialPosition >>> 0;
    return { bufPtr, streamPtr };
  }

  function freeMemoryStream(wasm, stream) {
    if (!stream) return;
    wasm.rawExports.cvs_free(stream.streamPtr);
    wasm.rawExports.cvs_free(stream.bufPtr);
  }

  function ensureModelLoaded(wasm, model) {
    let rec = state.loaded.get(model.id);
    if (rec && rec.tried) return rec.ok ? rec : null;
    const txdBytes = state.fileBytes.get(model.txd);
    const dffBytes = state.fileBytes.get(model.dff);
    if (!txdBytes || !dffBytes) return null;

    if (!isWasmSafe(wasm)) return null;
    const modelInfoArr = wasm.getU32()[ABI.ADDR_MODEL_INFO_PTRS_PTR >> 2] >>> 0;
    if (!modelInfoArr) return null;
    const baseMi = wasm.getU32()[(modelInfoArr + model.base * 4) >> 2] >>> 0;
    if (!baseMi) return null;
    if (!vehStructPoolHasRoom(wasm)) return null;

    rec = { ok: false, tried: true, base: model.base, cmi: 0, txdSlot: -1, model };
    state.loaded.set(model.id, rec);

    let slot = -1;
    let txdReffed = false;
    let cmi = 0;
    const rollback = () => {
      if (cmi) {
        wasm.rawExports.cvs_free(cmi);
        cmi = 0;
      }
      if (txdReffed && slot >= 0) {
        adjustTxdRef(wasm, slot, -1);
        txdReffed = false;
      }
    };

    try {
      // 1. Register and load TXD from in-memory rw::StreamMemory
      const namePtr = allocCString(wasm, `cvs${model.id}`);
      if (!namePtr) return null;
      slot = wasm.rawExports.cvs_find_txd_slot(namePtr) | 0;
      if (slot < 0) slot = wasm.rawExports.cvs_add_txd_slot(namePtr) | 0;
      wasm.rawExports.cvs_free(namePtr);
      if (slot < 0) {
        state.lastError = `add_txd_slot_failed:${model.id}`;
        return null;
      }

      const txdStream = createMemoryStream(wasm, txdBytes, 0);
      if (!txdStream) return null;
      const txdOk = wasm.rawExports.cvs_load_txd(slot, txdStream.streamPtr) | 0;
      freeMemoryStream(wasm, txdStream);
      if (!txdOk) {
        state.lastError = `load_txd_failed:${model.id}`;
        return null;
      }
      adjustTxdRef(wasm, slot, 1);
      txdReffed = true;

      // 2. Clone CVehicleModelInfo (0x308 bytes) from base model
      cmi = wasm.rawExports.cvs_malloc(ABI.MODEL_INFO_SIZE) >>> 0;
      if (!cmi) {
        rollback();
        return null;
      }
      {
        const u8 = wasm.getU8();
        u8.copyWithin(cmi, baseMi, baseMi + ABI.MODEL_INFO_SIZE);
        u8.fill(0, cmi + ABI.OFF_MI_ZERO_BEGIN, cmi + ABI.OFF_MI_ZERO_END);
        u8[cmi + ABI.OFF_MI_2D_COUNT] = 0;
        const u16 = wasm.getU16();
        u16[(cmi + ABI.OFF_MI_REF_COUNT) >> 1] = 0;
        u16[(cmi + ABI.OFF_MI_TXD_INDEX) >> 1] = slot & 0xffff;
        u16[(cmi + ABI.OFF_MI_2D_INDEX) >> 1] = 0xffff;
        for (let i = 0; i < 4; i++) u16[(cmi + ABI.OFF_MI_REMAP + i * 2) >> 1] = 0xffff;
        const u32 = wasm.getU32();
        u32[(cmi + ABI.OFF_MI_CLUMP) >> 2] = 0;
        u32[(cmi + ABI.OFF_MI_PLATE) >> 2] = 0;
        u32[(cmi + ABI.OFF_MI_VEH_STRUCT) >> 2] = 0;
        u32[(cmi + ABI.OFF_MI_ANIM_BLOCK) >> 2] = 0;
      }

      // 3. Parse RpClump from in-memory .dff with current TXD & vehicle atomic read CB set
      const clumpOff = findRwChunkPayloadOffset(dffBytes, ABI.RW_ID_CLUMP);
      if (clumpOff < 0) {
        rollback();
        state.lastError = `dff_missing_clump_chunk:${model.id}`;
        return null;
      }
      const dffStream = createMemoryStream(wasm, dffBytes, clumpOff);
      if (!dffStream) {
        rollback();
        return null;
      }

      const curTxdAddr = getCurrentTxdSlotAddr(wasm);
      const savedTxd = curTxdAddr ? wasm.getU32()[curTxdAddr >> 2] >>> 0 : 0;
      const txdDict = getTxdDict(wasm, slot);
      if (curTxdAddr && txdDict) wasm.getU32()[curTxdAddr >> 2] = txdDict;

      const loadVehMiGlobal = wasm.getU32()[ABI.ADDR_LOADING_VEH_MI_PTR >> 2] >>> 0;
      const savedAtomicCb = wasm.getU32()[ABI.ADDR_ATOMIC_READ_CB_SLOT >> 2] >>> 0;
      if (loadVehMiGlobal) wasm.getU32()[loadVehMiGlobal >> 2] = cmi;
      wasm.getU32()[ABI.ADDR_ATOMIC_READ_CB_SLOT >> 2] = ABI.TIDX_LOAD_VEHICLE_OBJECT_CB;

      let clump = 0;
      try {
        clump = wasm.rawExports.cvs_read_clump(dffStream.streamPtr) >>> 0;
      } finally {
        wasm.getU32()[ABI.ADDR_ATOMIC_READ_CB_SLOT >> 2] = savedAtomicCb;
        if (loadVehMiGlobal) wasm.getU32()[loadVehMiGlobal >> 2] = 0;
        if (curTxdAddr) wasm.getU32()[curTxdAddr >> 2] = savedTxd;
        freeMemoryStream(wasm, dffStream);
      }

      if (!clump) {
        rollback();
        state.lastError = `read_clump_failed:${model.id}`;
        return null;
      }

      // 4. Bind clump to cloned CVehicleModelInfo via virtual SetClump (vt[17])
      const cmiVt = wasm.getU32()[cmi >> 2] >>> 0;
      const setClumpTidx = cmiVt ? wasm.getU32()[(cmiVt + ABI.VT_SET_CLUMP * 4) >> 2] >>> 0 : 0;
      if (!setClumpTidx) {
        rollback();
        return null;
      }
      wasm.rawExports.cvs_vcall2(setClumpTidx, cmi, clump);

      const u32After = wasm.getU32();
      if (!u32After[(cmi + ABI.OFF_MI_CLUMP) >> 2] || !u32After[(cmi + ABI.OFF_MI_VEH_STRUCT) >> 2]) {
        rollback();
        state.lastError = `set_clump_incomplete:${model.id}`;
        return null;
      }

      applyIniOffsets(wasm, model, cmi);
      rec.cmi = cmi;
      rec.txdSlot = slot;
      rec.ok = true;
      return rec;
    } finally {
      if (!rec.ok) rollback();
      // Release transient JS-heap raw .txd/.dff buffers immediately after upload (CacheStorage keeps the disk copy).
      state.fileBytes.delete(model.txd);
      state.fileBytes.delete(model.dff);
    }
  }

  function rebuildVehicle(wasm, vehPtr, base, loadedModel) {
    const u32 = wasm.getU32();
    const vt = u32[vehPtr >> 2] >>> 0;
    if (!vt) return 0;
    if (loadedModel && !u32[(vehPtr + ABI.OFF_ENT_RW_OBJECT) >> 2]) return 0;
    if (loadedModel) ensureVtableHooked(wasm, vt);

    const modelInfoArr = u32[ABI.ADDR_MODEL_INFO_PTRS_PTR >> 2] >>> 0;
    if (!modelInfoArr) return 0;
    const slotAddr = (modelInfoArr + base * 4) >>> 0;
    const origMi = u32[slotAddr >> 2] >>> 0;
    if (!origMi) return 0;

    const deleteRwTidx = u32[(vt + ABI.VT_DELETE_RW * 4) >> 2] >>> 0;
    const setModelTidx = u32[(vt + ABI.VT_SET_MODEL_INDEX * 4) >> 2] >>> 0;
    if (!deleteRwTidx || !setModelTidx) return 0;

    wasm.rawExports.cvs_vcall1(deleteRwTidx, vehPtr);
    if (loadedModel) wasm.getU32()[slotAddr >> 2] = loadedModel.cmi;
    try {
      wasm.rawExports.cvs_vcall2(setModelTidx, vehPtr, base);
    } finally {
      wasm.getU32()[slotAddr >> 2] = origMi;
    }

    const builtClump = wasm.getU32()[(vehPtr + ABI.OFF_ENT_RW_OBJECT) >> 2] >>> 0;
    if (builtClump && loadedModel) {
      const u16 = wasm.getU16();
      const crefAddr = loadedModel.cmi + ABI.OFF_MI_REF_COUNT;
      if (u16[crefAddr >> 1] > 0) u16[crefAddr >> 1] -= 1;
      u16[(origMi + ABI.OFF_MI_REF_COUNT) >> 1] += 1;
      const origTxd = (u16[(origMi + ABI.OFF_MI_TXD_INDEX) >> 1] << 16) >> 16;
      if (origTxd >= 0) adjustTxdRef(wasm, origTxd, 1);
      adjustTxdRef(wasm, loadedModel.txdSlot, -1);
    }
    return builtClump;
  }

  function readVehiclePos(wasm, vehPtr) {
    const u32 = wasm.getU32();
    const f32 = wasm.getF32();
    const mat = u32[(vehPtr + ABI.OFF_ENT_MATRIX) >> 2] >>> 0;
    if (mat) {
      const p = mat + ABI.OFF_MATRIX_POS;
      return [f32[p >> 2], f32[(p + 4) >> 2], f32[(p + 8) >> 2]];
    }
    const p = vehPtr + ABI.OFF_ENT_PLACEMENT;
    return [f32[p >> 2], f32[(p + 4) >> 2], f32[(p + 8) >> 2]];
  }

  function processVehicles(wasm) {
    if (!isWasmSafe(wasm) || state.models.size === 0) return;
    const u32 = wasm.getU32();
    const pool = u32[ABI.ADDR_VEHICLE_POOL_PTR >> 2] >>> 0;
    if (!pool) return;
    const objs = u32[pool >> 2] >>> 0;
    const flagsPtr = u32[(pool + 4) >> 2] >>> 0;
    const size = u32[(pool + 8) >> 2] | 0;
    if (!objs || !flagsPtr || size <= 0 || size > 4000) return;

    const u8 = wasm.getU8();
    const u16 = wasm.getU16();
    let changed = false;

    // 1. Prune stale bindings when vehicles stream out, despawn, or were misbound before the real car streamed in
    const vehByVid = new Map();
    for (const v of state.vehicles) vehByVid.set(v.vid, v);

    const boundVids = new Set();
    for (const [vehPtr, b] of Array.from(state.bound.entries())) {
      const idx = Math.trunc((vehPtr - objs) / ABI.VEHICLE_STRIDE);
      const alive =
        idx >= 0 &&
        idx < size &&
        (u8[flagsPtr + idx] & 0x80) === 0 &&
        u8[flagsPtr + idx] === b.flag &&
        (u32[(vehPtr + ABI.OFF_ENT_RW_OBJECT) >> 2] >>> 0) === b.clump;
      if (!alive) {
        state.bound.delete(vehPtr);
        changed = true;
        continue;
      }
      const v = vehByVid.get(b.vid);
      if (!v || v.custom !== b.custom) {
        rebuildVehicle(wasm, vehPtr, b.base, null);
        state.bound.delete(vehPtr);
        changed = true;
        continue;
      }
      const [bx, by, bz] = readVehiclePos(wasm, vehPtr);
      const curD2 = (bx - v.x) * (bx - v.x) + (by - v.y) * (by - v.y) + (bz - v.z) * (bz - v.z);
      if (curD2 > 4.0) {
        let betterFree = false;
        for (let i = 0; i < size; i++) {
          if ((u8[flagsPtr + i] & 0x80) !== 0) continue;
          const candPtr = (objs + i * ABI.VEHICLE_STRIDE) >>> 0;
          if (state.bound.has(candPtr)) continue;
          if (u16[(candPtr + ABI.OFF_ENT_MODEL_INDEX) >> 1] !== b.base) continue;
          if (!u32[(candPtr + ABI.OFF_ENT_RW_OBJECT) >> 2]) continue;
          const [cx, cy, cz] = readVehiclePos(wasm, candPtr);
          const candD2 = (cx - v.x) * (cx - v.x) + (cy - v.y) * (cy - v.y) + (cz - v.z) * (cz - v.z);
          if (candD2 < MATCH_RADIUS_SQ && candD2 < curD2 * 0.25) {
            betterFree = true;
            break;
          }
        }
        if (betterFree) {
          rebuildVehicle(wasm, vehPtr, b.base, null);
          state.bound.delete(vehPtr);
          changed = true;
          continue;
        }
      }
      boundVids.add(b.vid);
    }

    // 2. Match server-reported CVS vehicles to streamed CVehicle pool slots by closest (model, pos) pair
    const cands = [];
    for (let i = 0; i < size; i++) {
      const flag = u8[flagsPtr + i];
      if ((flag & 0x80) !== 0) continue;
      const vehPtr = (objs + i * ABI.VEHICLE_STRIDE) >>> 0;
      if (state.bound.has(vehPtr)) continue;
      if (!u32[(vehPtr + ABI.OFF_ENT_RW_OBJECT) >> 2]) continue;
      const modelIdx = u16[(vehPtr + ABI.OFF_ENT_MODEL_INDEX) >> 1];
      const [vx, vy, vz] = readVehiclePos(wasm, vehPtr);

      for (const v of state.vehicles) {
        if (boundVids.has(v.vid)) continue;
        const model = state.models.get(v.custom);
        if (!model || model.base !== modelIdx) continue;
        const dx = vx - v.x;
        const dy = vy - v.y;
        const dz = vz - v.z;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < MATCH_RADIUS_SQ) {
          cands.push({ d2, vehPtr, flag, v, model });
        }
      }
    }

    cands.sort((a, b) => a.d2 - b.d2);

    for (const c of cands) {
      if (state.bound.has(c.vehPtr) || boundVids.has(c.v.vid)) continue;
      const lm = ensureModelLoaded(wasm, c.model);
      if (!lm) continue;
      const clump = rebuildVehicle(wasm, c.vehPtr, c.model.base, lm);
      if (clump) {
        boundVids.add(c.v.vid);
        state.bound.set(c.vehPtr, {
          vid: c.v.vid,
          custom: c.model.id,
          base: c.model.base,
          clump,
          flag: c.flag,
          cmi: lm.cmi,
        });
        changed = true;
      }
    }

    if (changed) syncBoundTable(wasm);
  }

  async function fetchCachedFile(name, expectedSize, expectedCrc) {
    if (state.fileBytes.has(name)) return state.fileBytes.get(name);
    const url = buildUrl(`/files/${encodeURIComponent(name)}`);
    const cacheKey = buildCacheKey(name);
    let cache = null;
    try {
      if (typeof caches !== "undefined") cache = await caches.open(CACHE_NAME);
    } catch {}

    if (cache) {
      try {
        const hit = await cache.match(cacheKey);
        if (hit && hit.ok) {
          const bytes = new Uint8Array(await hit.arrayBuffer());
          const sizeOk = !expectedSize || bytes.length === expectedSize;
          const crcOk = !expectedCrc || crc32(bytes) === expectedCrc;
          if (sizeOk && crcOk) {
            state.fileBytes.set(name, bytes);
            return bytes;
          }
        }
      } catch {}
    }

    const res = await fetch(url, { credentials: "same-origin" });
    if (res.status === 429 || res.status === 503) {
      noteRateLimit(res);
      return null;
    }
    if (!res.ok) return null;
    resetBackoff();
    const buf = await res.arrayBuffer();
    const bytes = new Uint8Array(buf);
    if (expectedSize && bytes.length !== expectedSize) return null;
    if (expectedCrc && crc32(bytes) !== expectedCrc) return null;

    state.fileBytes.set(name, bytes);
    if (cache) {
      try {
        await cache.put(
          cacheKey,
          new Response(buf, { headers: { "content-type": "application/octet-stream" } }),
        );
      } catch {}
    }
    return bytes;
  }

  async function notifyProgress(nick, total) {
    if (!nick || state.progressSent) return;
    state.progressSent = true;
    try {
      await fetch(buildUrl("/progress", { n: nick, phase: "3" }), {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "text/plain" },
        body: `3|${total}|${total}|0.00\n`,
      });
    } catch {}
  }

  async function syncManifest() {
    if (state.disabled || state.manifestLoaded) return;
    const res = await fetch(buildUrl("/manifest"), { credentials: "same-origin" });
    if (res.status === 404) {
      // Server does not run cvs.so — disable cleanly with zero further requests.
      state.disabled = true;
      state.phase = "disabled";
      return;
    }
    if (res.status === 429 || res.status === 503) {
      noteRateLimit(res);
      return;
    }
    if (!res.ok) return;
    resetBackoff();
    const text = await res.text();
    state.models = parseManifest(text);
    state.manifestLoaded = true;
    if (state.models.size === 0) {
      state.disabled = true;
      state.phase = "empty";
      return;
    }
    state.phase = "ready";
    const { nick } = getParams();
    await notifyProgress(nick, state.models.size * 2);
  }

  async function ensureActiveModelsDownloaded() {
    const needed = new Map();
    for (const v of state.vehicles) {
      const model = state.models.get(v.custom);
      if (!model) continue;
      const rec = state.loaded.get(model.id);
      if (rec && rec.tried) continue;
      if (!needed.has(model.id)) needed.set(model.id, model);
    }
    if (needed.size === 0) return;
    state.phase = "downloading";
    for (const model of needed.values()) {
      if (state.backoffUntil > Date.now()) break;
      if (!state.fileBytes.has(model.txd)) {
        await fetchCachedFile(model.txd, model.txdSize, model.txdCrc);
      }
      if (state.backoffUntil > Date.now()) break;
      if (!state.fileBytes.has(model.dff)) {
        await fetchCachedFile(model.dff, model.dffSize, model.dffCrc);
      }
    }
    state.phase = "ready";
  }

  async function tick(force = false) {
    if (state.disabled || state.fetching) return;
    if (isDisabledByPlatform()) {
      state.disabled = true;
      state.phase = "disabled_mobile";
      return;
    }
    if (!force && state.backoffUntil > Date.now()) return;
    if (typeof document !== "undefined" && document.hidden) return;
    if (globalThis.__gtavlcEco) return;
    const wasm = getWasm();
    if (!wasm || !isWasmSafe(wasm)) return;

    state.fetching = true;
    try {
      if (!state.manifestLoaded) {
        await syncManifest();
        if (state.disabled || !state.manifestLoaded) return;
      }
      if (state.models.size > 0) {
        const { nick } = getParams();
        const res = await fetch(buildUrl("/vehicles", nick ? { n: nick } : undefined), {
          credentials: "same-origin",
        });
        if (res.status === 429 || res.status === 503) {
          noteRateLimit(res);
          return;
        }
        if (res.ok) {
          resetBackoff();
          state.vehicles = parseVehicles(await res.text());
          await ensureActiveModelsDownloaded();
          if (isWasmSafe(wasm)) {
            ensureStateBuffer(wasm);
            processVehicles(wasm);
          }
        }
      }
    } catch (err) {
      state.lastError = String(err);
    } finally {
      state.fetching = false;
    }
  }

  function start() {
    if (isDisabledByPlatform()) {
      state.disabled = true;
      state.phase = "disabled_mobile";
      return;
    }
    if (state.pollTimer) return;
    state.pollTimer = setInterval(() => {
      void tick(false);
    }, POLL_INTERVAL_MS);
  }

  const api = {
    version: 1,
    ABI,
    getStatus: () => ({
      phase: state.phase,
      disabled: state.disabled,
      wasmReady: Boolean(getWasm()),
      statePtr: state.statePtr,
      modelCount: state.models.size,
      downloadedFileCount: state.fileBytes.size,
      loadedModelCount: Array.from(state.loaded.values()).filter((x) => x.ok).length,
      hookedVtableCount: state.hookedVtables.size,
      boundCount: state.bound.size,
      backoffMs: state.backoffMs,
      lastError: state.lastError,
    }),
    getModels: () => Array.from(state.models.values()),
    getBoundCount: () => state.bound.size,
    syncNow: () => tick(true),
    loadModel: (customId) => {
      const wasm = getWasm();
      const model = state.models.get(customId);
      if (!wasm || !model) return null;
      const rec = ensureModelLoaded(wasm, model);
      return rec ? { ok: rec.ok, base: rec.base, cmi: rec.cmi, txdSlot: rec.txdSlot } : null;
    },
    parseManifest,
    parseVehicles,
    findRwChunkPayloadOffset,
    crc32,
  };

  globalThis.gtavlcCvs = api;
  if (typeof window !== "undefined") window.gtavlcCvs = api;
  start();
})();
