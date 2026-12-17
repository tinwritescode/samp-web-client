import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import { runInNewContext } from "node:vm";
import {
  applyPatchRules,
  clientFileName,
  cp1258,
  createClientPatcher,
  createGameClientRoutes,
  CVS_WASM_ABI,
  ENGINE_PATCHES,
  isGameClientAvailable,
  patchEngineWasm,
  patchWasmWithCvsSidecar,
  stripWasmNameSection,
  verifyPatchRules,
  type ClientCrashLogEntry,
  type WebClientProfile,
} from "../src/index.js";

const SAMPLE_PROFILE: WebClientProfile = {
  brand: {
    name: "TestMode",
    bootMarkHtml: 'Test<span class="mega">Mode</span>',
    buildIdSuffix: "-tm1",
  },
  quickMenuItems: [
    { id: "bag", label: "Túi đồ", icon: "players", onPressExpr: '()=>s("/tuido")' },
    { id: "eco", label: "Treo máy", icon: "game", onPressExpr: "()=>globalThis.gtavlcEco?.toggle?.()" },
  ],
  extraBridgeCss: "body:has(iframe.custom-modal) .su-chat:not(.su-open){visibility:hidden}",
};

describe("cp1258", () => {
  test("decomposes Vietnamese tone marks while keeping base vowel NFC", () => {
    const out = cp1258("Tiếng Việt thế giới");
    assert.equal(out.normalize("NFC"), "Tiếng Việt thế giới");
    assert.ok(out.includes("ê\u0301"));
    assert.ok(out.includes("ê\u0323"));
  });
});

describe("createClientPatcher", () => {
  test("injects shared desktop chat scale, eco overlay, crash telemetry, and rebrands idempotently", () => {
    const patcher = createClientPatcher(SAMPLE_PROFILE);
    const rawHtml = [
      "<!doctype html><html><head>",
      "<title>SA-MP</title>",
      '<meta name="notsa-cdn" content="https://cdn.samp.gg">',
      '<meta name="notsa-build" content="v1">',
      '<link rel="preconnect" href="https://cdn.samp.gg" crossorigin>',
      '<meta name="notsa-sentry" content="https://sentry.example">',
      "</head><body>",
      '<h1 aria-label="Polski Mega Serwer">Polski Mega Serwer</h1>',
      '<div id="rotate">Turn your device to landscape to play.</div>',
      "</body></html>",
    ].join("");

    const once = patcher.patchLauncherHtml(rawHtml);
    assert.ok(once.includes("<title>TestMode</title>"));
    assert.ok(once.includes('aria-label="TestMode">Test<span class="mega">Mode</span></h1>'));
    assert.ok(once.includes('content="/game-client"'));
    assert.ok(once.includes('content="v1-radio-off-tones-cool14-tm1"'));
    assert.ok(!once.includes("cdn.samp.gg"));
    assert.ok(!once.includes("notsa-sentry"));
    assert.ok(once.includes('data-gtavlc-shim="desktop-chat-scale-shim.js"'));
    assert.ok(once.includes("body:not(.touch) .su-chat-lines"));
    assert.ok(once.includes('data-gtavlc-shim="eco-mode-shim.js"'));
    assert.ok(once.includes('data-gtavlc-shim="crash-telemetry-shim.js"'));
    assert.ok(once.includes("Xoay ngang thiết bị để chơi."));

    const twice = patcher.patchLauncherHtml(once);
    assert.equal(twice, once);
  });

  test("honors enableEcoOverlay: false and enableCefPreconnect: true", () => {
    const patcher = createClientPatcher({
      brand: { name: "GTAVLC", bootMarkHtml: 'GTA<span class="mega">VLC</span>' },
      enableEcoOverlay: false,
      enableCefPreconnect: true,
    });
    const html = patcher.patchLauncherHtml("<html><head><title>SA-MP</title></head><body></body></html>");
    assert.ok(!html.includes('data-gtavlc-shim="eco-mode-shim.js"'));
    assert.ok(html.includes('data-gtavlc-shim="desktop-chat-scale-shim.js"'));
    assert.ok(patcher.engineJsRules.some((r) => r.name === "cef-preconnect-helper"));
  });

  test("falls back cleanly when optional sampbridge rules do not all match", () => {
    const patcher = createClientPatcher({
      ...SAMPLE_PROFILE,
      optionalSampBridgeRulePrefix: "mode-",
      extraSampBridgeRules: [
        { name: "mode-hit", pattern: "ALPHA", replacement: "ALPHA_PATCHED" },
        { name: "mode-miss", pattern: "DOES_NOT_EXIST", replacement: "NOPE" },
      ],
    });
    const src = ':root{--samp-scale:1; ALPHA .su-menu{display:flex;align-items:flex-start;gap:6px;margin-top:6px}';
    const out = patcher.patchSampBridgeJs(src);
    assert.ok(out.includes("Be Vietnam Pro"));
    assert.ok(out.includes("iframe.custom-modal"));
    assert.ok(!out.includes("ALPHA_PATCHED"));
  });

  test("silenceRadioManifest zeroes only radio entries", () => {
    const patcher = createClientPatcher(SAMPLE_PROFILE);
    const out = JSON.parse(
      patcher.silenceRadioManifest(JSON.stringify([{ name: "r.ogg", group: "radio", size: 999 }, { name: "a.img", group: "core", size: 42 }])),
    ) as Array<{ name: string; size: number }>;
    assert.equal(out[0]?.size, 0);
    assert.equal(out[1]?.size, 42);
  });
});

describe("stripWasmNameSection", () => {
  test("drops custom name section while preserving valid sections", () => {
    // Minimal wasm header + custom "name" section (id=0, size=6, nameLen=4 "name", 1 byte payload) + custom "keep" section
    const nameSec = Buffer.from([0x00, 0x06, 0x04, 0x6e, 0x61, 0x6d, 0x65, 0x00]);
    const keepSec = Buffer.from([0x00, 0x06, 0x04, 0x6b, 0x65, 0x65, 0x70, 0x01]);
    const wasm = Buffer.concat([Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]), nameSec, keepSec]);
    const stripped = stripWasmNameSection(wasm);
    assert.equal(stripped.length, 8 + keepSec.length);
    assert.ok(!stripped.toString("utf8").includes("name"));
    assert.ok(stripped.toString("utf8").includes("keep"));
  });
});

describe("createGameClientRoutes", () => {
  test("serves patched game files with COOP/COEP, blocks traversal, and enforces crash/CDN origins", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "samp-web-client-test-"));
    try {
      await writeFile(path.join(dir, "local.html"), "<html><head><title>SA-MP</title></head><body></body></html>");
      await writeFile(path.join(dir, "manifest.json"), JSON.stringify([{ group: "radio", size: 123 }]));
      await writeFile(path.join(dir, "client.wasm"), Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]));
      await writeFile(path.join(dir, "fonts.json"), "{}");

      assert.equal(await isGameClientAvailable(dir), true);
      assert.equal(clientFileName("/game-client/"), "local.html");
      assert.equal(clientFileName("/game-client/packs/v1/notsa-pack.json"), "manifest.json");

      const crashes: ClientCrashLogEntry[] = [];
      const app = createGameClientRoutes({
        profile: SAMPLE_PROFILE,
        gameDir: dir,
        sampHost: "127.0.0.1",
        sampPort: 7777,
        noStore: "no-store",
        siteOrigin: "https://main.example",
        siteAltOrigins: ["https://alt.example"],
        assetsCdnOrigin: "https://cdn.example",
        onClientCrash: (entry) => crashes.push(entry),
      });

      const htmlRes = await app.request("http://main.example/game-client/local.html");
      assert.equal(htmlRes.status, 200);
      assert.equal(htmlRes.headers.get("cross-origin-opener-policy"), "same-origin");
      assert.equal(htmlRes.headers.get("cross-origin-embedder-policy"), "require-corp");
      const htmlBody = await htmlRes.text();
      assert.ok(htmlBody.includes("<title>TestMode</title>"));
      assert.ok(htmlBody.includes("desktop-chat-scale-shim.js"));

      // Path traversal blocked
      const travRes = await app.request("http://main.example/game-client/..%2f..%2fetc%2fpasswd");
      assert.equal(travRes.status, 404);

      // CDN redirect on allowed host vs direct serve on unlisted host
      const cdnRes = await app.request("http://alt.example/game-client/fonts.json", {
        headers: { host: "alt.example" },
      });
      assert.equal(cdnRes.status, 301);
      assert.equal(cdnRes.headers.get("location"), "https://cdn.example/fonts.json");

      const unlistedRes = await app.request("http://other.example/game-client/fonts.json", {
        headers: { host: "other.example" },
      });
      assert.equal(unlistedRes.status, 200);

      // Crash telemetry: allowed on alt origin, redacts ticket/token, rejects unknown origin
      const badOriginRes = await app.request("http://main.example/api/client-crash", {
        method: "POST",
        headers: { origin: "https://evil.example", "content-type": "application/json" },
        body: JSON.stringify({ kind: "window_error", message: "boom" }),
      });
      assert.equal(badOriginRes.status, 403);

      const okCrashRes = await app.request("http://alt.example/api/client-crash", {
        method: "POST",
        headers: { origin: "https://alt.example", "content-type": "application/json" },
        body: JSON.stringify({ kind: "window_error", message: "failed ticket=secret123 token=abc" }),
      });
      assert.equal(okCrashRes.status, 204);
      assert.equal(crashes.length, 1);
      assert.equal(crashes[0]?.message, "failed ticket=[redacted] token=[redacted]");

      // /cvs/* routes are NOT exposed when enableCustomVehicles is off
      const cvsDisabledRes = await app.request("http://main.example/cvs/manifest");
      assert.equal(cvsDisabledRes.status, 404);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("proxies /cvs/* routes with ticket auth, safe filenames, CDN redirect, and progress forwarding", async () => {
    const receivedProgress: Array<{ url: string; body: string }> = [];
    const sampleDff = Buffer.from([0x10, 0x00, 0x00, 0x00, 0x04, 0x00, 0x00, 0x00, 0xff, 0xff, 0x03, 0x18, 1, 2, 3, 4]);
    const mockCvs = createServer((req, res) => {
      const u = req.url ?? "";
      if (req.method === "GET" && u.startsWith("/connect?")) {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("1");
      } else if (req.method === "GET" && u === "/manifest") {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("M|40001|411|car.dff|car.txd|16|16|0|0||0|0|0|0|0|0|0|0|0|0|0|0\n");
      } else if (req.method === "GET" && u.startsWith("/vehicles")) {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("V|12|40001|100.00|200.00|15.00\n");
      } else if (req.method === "GET" && u === "/files/car.dff") {
        res.writeHead(200, { "content-type": "application/octet-stream" });
        res.end(sampleDff);
      } else if (req.method === "POST" && u.startsWith("/progress")) {
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => {
          receivedProgress.push({ url: u, body: Buffer.concat(chunks).toString("utf8") });
          res.writeHead(200, { "content-type": "text/plain" });
          res.end("OK");
        });
      } else {
        res.writeHead(404);
        res.end("");
      }
    });
    await new Promise<void>((resolve) => mockCvs.listen(0, "127.0.0.1", () => resolve()));
    const addr = mockCvs.address();
    assert.ok(addr && typeof addr !== "string");
    try {
      const app = createGameClientRoutes({
        profile: { ...SAMPLE_PROFILE, enableCustomVehicles: true },
        gameDir: null,
        sampHost: "127.0.0.1",
        sampPort: addr.port,
        playTicket: "tkt-secret",
        noStore: "no-store",
        siteOrigin: "https://main.example",
      });

      // Missing ticket rejected
      assert.equal((await app.request("http://main.example/cvs/manifest")).status, 403);

      // Valid ticket proxies all 5 CVS endpoints
      const connRes = await app.request("http://main.example/cvs/connect?n=Test_Player&ticket=tkt-secret");
      assert.equal(connRes.status, 200);
      assert.equal(await connRes.text(), "1");

      const manRes = await app.request("http://main.example/cvs/manifest?ticket=tkt-secret");
      assert.equal(manRes.status, 200);
      assert.ok((await manRes.text()).includes("M|40001|411|car.dff|car.txd"));

      const vehRes = await app.request("http://main.example/cvs/vehicles?n=Test_Player&ticket=tkt-secret");
      assert.equal(vehRes.status, 200);
      assert.ok((await vehRes.text()).includes("V|12|40001|"));

      const fileRes = await app.request("http://main.example/cvs/files/car.dff?ticket=tkt-secret");
      assert.equal(fileRes.status, 200);
      assert.deepEqual(Buffer.from(await fileRes.arrayBuffer()), sampleDff);

      // Invalid filenames blocked
      assert.equal((await app.request("http://main.example/cvs/files/evil.exe?ticket=tkt-secret")).status, 400);
      assert.equal((await app.request("http://main.example/cvs/files/..%2fetc%2fpasswd?ticket=tkt-secret")).status, 400);

      // Progress POST forwarded faithfully
      const progRes = await app.request("http://main.example/cvs/progress?n=Test_Player&phase=3&ticket=tkt-secret", {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: "3|2|2|0.00\n",
      });
      assert.equal(progRes.status, 200);
      assert.equal(receivedProgress.length, 1);
      assert.equal(receivedProgress[0]?.url, "/progress?n=Test_Player&phase=3");
      assert.equal(receivedProgress[0]?.body, "3|2|2|0.00\n");

      // Optional CDN redirect for /cvs/files/:name
      const cdnApp = createGameClientRoutes({
        profile: { ...SAMPLE_PROFILE, enableCustomVehicles: true },
        gameDir: null,
        sampHost: "127.0.0.1",
        sampPort: addr.port,
        noStore: "no-store",
        cvsCdnOrigin: "https://cdn.example",
      });
      const redirRes = await cdnApp.request("http://main.example/cvs/files/car.dff");
      assert.equal(redirRes.status, 302);
      assert.equal(redirRes.headers.get("location"), "https://cdn.example/cvs/files/car.dff");
    } finally {
      await new Promise<void>((resolve) => mockCvs.close(() => resolve()));
    }
  });

  test("preserves forwarded player IP for /artwork ticket verification when TRUSTED_PROXY_HOPS=0", async () => {
    const prevHops = process.env.TRUSTED_PROXY_HOPS;
    process.env.TRUSTED_PROXY_HOPS = "0";
    try {
      const seenIps: string[] = [];
      const app = createGameClientRoutes({
        profile: SAMPLE_PROFILE,
        gameDir: null,
        sampHost: "127.0.0.1",
        sampPort: 7777,
        noStore: "no-store",
        artworkCdnOrigin: "https://cdn.example",
        verifyPlayTicket: (ticket, rawIp) => {
          seenIps.push(rawIp);
          return ticket === "valid" && rawIp === "203.0.113.42";
        },
      });
      const res = await app.request(
        "http://main.example/artwork?url=http%3A%2F%2F127.0.0.1%3A7777%2Fcar.dff&max=1000&ticket=valid",
        { headers: { "x-forwarded-for": "203.0.113.42" } },
      );
      assert.equal(res.status, 302);
      assert.equal(res.headers.get("location"), "https://cdn.example/artwork/car.dff");
      assert.deepEqual(seenIps, ["203.0.113.42"]);
    } finally {
      if (prevHops === undefined) delete process.env.TRUSTED_PROXY_HOPS;
      else process.env.TRUSTED_PROXY_HOPS = prevHops;
    }
  });
});

describe("patchWasmWithCvsSidecar", () => {
  test("fails closed on unmatched/synthetic WASM without mutating bytes", () => {
    const tiny = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
    const res = patchWasmWithCvsSidecar(tiny);
    assert.equal(res.kind, "skipped");
    assert.equal(res.wasm, tiny);
  });

  test("CVS binds multiple same-model vehicles once per vid and self-heals late-streamed vehicle misbinds", async () => {
    const shim = await readFile(new URL("../shims/cvs-vehicle-shim.js", import.meta.url), "utf8");
    const memory = new WebAssembly.Memory({ initial: 256 });
    const u8 = new Uint8Array(memory.buffer);
    const u16 = new Uint16Array(memory.buffer);
    const u32 = new Uint32Array(memory.buffer);
    const f32 = new Float32Array(memory.buffer);
    const rebuilt: Array<{ ptr: number; custom: boolean }> = [];
    let heap = 0x10000;
    const stockMi = 0x1800;
    let vehicles = "V|188|30008|0|0|0\nV|192|30008|20|0|0";
    const manifest = "M|30008|579|car.dff|car.txd|0|0|0|0";
    const cvs = runInNewContext(`${shim}\nglobalThis.gtavlcCvs`, {
      setInterval: () => 1,
      URLSearchParams, TextEncoder,
      fetch: async (url: string) => {
        if (url === "/cvs/manifest") return new Response(manifest);
        if (url === "/cvs/vehicles") return new Response(vehicles);
        return new Response(new Uint32Array([0x10, 0, 0])); // Empty RenderWare clump
      },
      __gtavlcWasm: {
        isIdle: () => true,
        getU8: () => u8,
        getU16: () => u16,
        getU32: () => u32,
        getF32: () => f32,
        rawExports: {
          cvs_set_state() {},
          cvs_free() {},
          cvs_malloc(size: number) {
            const ptr = heap;
            heap += (size + 3) & ~3;
            return ptr;
          },
          cvs_find_txd_slot: () => 1,
          cvs_load_txd: () => 1,
          cvs_read_clump: () => 0x5000,
          cvs_vcall1() {},
          cvs_vcall2(index: number, ptr: number, arg: number) {
            if (index === abi.VT_SET_CLUMP) {
              u32[(ptr + abi.OFF_MI_CLUMP) >> 2] = arg;
              u32[(ptr + abi.OFF_MI_VEH_STRUCT) >> 2] = 0x6000;
            } else if (index === abi.VT_SET_MODEL_INDEX) {
              const activeMi = u32[(0x800 >> 2) + arg];
              rebuilt.push({ ptr, custom: activeMi !== stockMi });
            }
          },
        },
      },
    });
    const abi = cvs.ABI;
    const pool = 0x100;
    const first = 0x2000;
    const stockNearSecond = first + abi.VEHICLE_STRIDE;
    const realSecond = stockNearSecond + abi.VEHICLE_STRIDE;
    const vtable = 0x400;
    u32[abi.ADDR_VEHICLE_POOL_PTR >> 2] = pool;
    u32.set([first, 0x200, 3], pool >> 2);
    u32[abi.ADDR_VEH_STRUCT_POOL_PTR >> 2] = 0x300;
    u32[0x300 >> 2] = 0x310;
    u32.set([0, 0x320, 1], 0x310 >> 2);
    u8[0x320] = 0x80;
    u32[abi.ADDR_MODEL_INFO_PTRS_PTR >> 2] = 0x800;
    u32[(0x800 >> 2) + 579] = stockMi;
    u32[stockMi >> 2] = vtable;
    for (const index of [abi.VT_SET_CLUMP, abi.VT_DELETE_RW, abi.VT_SET_MODEL_INDEX, abi.VT_PRERENDER, abi.VT_RENDER]) {
      u32[(vtable >> 2) + index] = index;
    }
    // Slot 0 = real vid=188 at x=0; Slot 1 = unrelated stock Huntley at x=26 (within 10m of vid=192);
    // Slot 2 = real vid=192 not streamed in yet (free flag 0x80).
    const setupSlot = (i: number, ptr: number, x: number, free: boolean) => {
      u8[0x200 + i] = free ? 0x80 : 0x00;
      u32[ptr >> 2] = vtable;
      u16[(ptr + abi.OFF_ENT_MODEL_INDEX) >> 1] = 579;
      u32[(ptr + abi.OFF_ENT_RW_OBJECT) >> 2] = 0x7000 + i * 4;
      f32[(ptr + abi.OFF_ENT_PLACEMENT) >> 2] = x;
    };
    setupSlot(0, first, 0, false);
    setupSlot(1, stockNearSecond, 26, false);
    setupSlot(2, realSecond, 20.1, true);

    // Poll 1: vid=188 binds first; vid=192 temporarily misbinds stockNearSecond (d=6m < 10m).
    await cvs.syncNow();
    assert.equal(cvs.getStatus().lastError, null);
    assert.deepEqual(rebuilt, [
      { ptr: first, custom: true },
      { ptr: stockNearSecond, custom: true },
    ]);
    assert.equal(cvs.getBoundCount(), 2);

    // Poll 2 (no change): neither vehicle is rebuilt again.
    await cvs.syncNow();
    assert.equal(rebuilt.length, 2);

    // Poll 3: real vid=192 streams in at x=20.1 — shim restores stockNearSecond to stock and binds realSecond.
    u8[0x200 + 2] = 0x00;
    await cvs.syncNow();
    assert.deepEqual(rebuilt, [
      { ptr: first, custom: true },
      { ptr: stockNearSecond, custom: true },
      { ptr: stockNearSecond, custom: false },
      { ptr: realSecond, custom: true },
    ]);
    assert.equal(cvs.getBoundCount(), 2);

    // Poll 4: once healed, steady polling does zero rebuilds.
    await cvs.syncNow();
    assert.equal(rebuilt.length, 4);
  });

  test("createClientPatcher injects cvs-vehicle-shim and exposes WASM bridge when enableCustomVehicles is true", () => {
    const patcher = createClientPatcher({ ...SAMPLE_PROFILE, enableCustomVehicles: true });
    const html = patcher.patchLauncherHtml("<html><head><title>SA-MP</title></head><body></body></html>");
    assert.ok(html.includes('data-gtavlc-shim="cvs-vehicle-shim.js"'));
    assert.equal(patcher.patchLauncherHtml(html), html);
    assert.ok(patcher.engineJsRules.some((r) => r.name === "expose-wasm-cvs-bridge"));
  });
});

const realClientDir = process.env.SAMP_CLIENT_DIR ?? path.join(os.homedir(), "Coding/side/dayz-samp-runtime/client");
if (existsSync(path.join(realClientDir, "local.html"))) {
  describe("real upstream client rules", () => {
    test("all base launcher, sampbridge, and engine rules match real client assets", async () => {
      const patcher = createClientPatcher({
        ...SAMPLE_PROFILE,
        enableCefPreconnect: true,
        enableCustomVehicles: true,
      });

      const localHtml = await readFile(path.join(realClientDir, "local.html"), "utf8");
      const sampbridge = await readFile(path.join(realClientDir, "sampbridge.js"), "utf8");
      const clientJs = await readFile(path.join(realClientDir, "client.js"), "utf8");
      const asyncifyJs = await readFile(path.join(realClientDir, "client_asyncify.js"), "utf8");

      const patchedHtml = patcher.patchLauncherHtml(localHtml);
      assert.equal(patcher.patchLauncherHtml(patchedHtml), patchedHtml);
      const htmlCheck = applyPatchRules(localHtml, patcher.launcherRules);
      assert.deepEqual(htmlCheck.unmatched, []);

      verifyPatchRules(sampbridge, patcher.sampBridgeRules, "sampbridge.js");

      // Every engine rule must match at least one of client.js (JSPI) or client_asyncify.js (Asyncify),
      // except legacy build fallback drop-frame-pace-spin-3 when drop-frame-pace-spin-2 already matched both.
      const jspiCheck = applyPatchRules(clientJs, patcher.engineJsRules);
      const asyncifyCheck = applyPatchRules(asyncifyJs, patcher.engineJsRules);
      const jspiMatched = new Set(jspiCheck.counts.filter((c) => c.matches > 0).map((c) => c.name));
      const asyncifyMatched = new Set(asyncifyCheck.counts.filter((c) => c.matches > 0).map((c) => c.name));
      const asyncifyUnmatched = new Set(asyncifyCheck.unmatched);
      const unmatchedInBoth = jspiCheck.unmatched.filter((name) => {
        if (!asyncifyUnmatched.has(name)) return false;
        if (name === "drop-frame-pace-spin-3" && jspiMatched.has("drop-frame-pace-spin-2") && asyncifyMatched.has("drop-frame-pace-spin-2")) {
          return false;
        }
        return true;
      });
      assert.deepEqual(unmatchedInBoth, []);
    });

    test("patches both real client.wasm and client_asyncify.wasm with valid CVS sidecar and executes hooks live", async () => {
      for (const fileName of ["client.wasm", "client_asyncify.wasm"] as const) {
        const raw = await readFile(path.join(realClientDir, fileName));
        const patches = ENGINE_PATCHES.get(fileName) ?? [];
        const patched = patchEngineWasm(Buffer.from(raw), patches, { enableCvsVehicleHook: true });

        // Must pass engine's WebAssembly validator and compile cleanly
        assert.equal(WebAssembly.validate(patched), true, `${fileName} failed WebAssembly.validate`);
        const mod = await WebAssembly.compile(patched);
        const exportNames = new Set(WebAssembly.Module.exports(mod).map((e) => e.name));
        for (const req of [
          "cvs_malloc",
          "cvs_free",
          "cvs_find_txd_slot",
          "cvs_add_txd_slot",
          "cvs_load_txd",
          "cvs_read_clump",
          "cvs_frame_update_objects",
          "cvs_set_state",
          "cvs_get_state",
          "cvs_vcall1",
          "cvs_vcall2",
          "cvs_hook_prerender",
          "cvs_hook_render",
        ]) {
          assert.ok(exportNames.has(req), `${fileName} missing export ${req}`);
        }

        // Instantiate with stub imports + real linear memory to live-execute our injected hook bytecode
        const memory = new WebAssembly.Memory({ initial: 2048, maximum: 16384 });
        const imports: Record<string, Record<string, WebAssembly.ImportValue>> = {};
        for (const imp of WebAssembly.Module.imports(mod)) {
          const ns = (imports[imp.module] ??= {});
          if (imp.kind === "memory") {
            ns[imp.name] = memory;
          } else if (imp.kind === "function") {
            ns[imp.name] = () => 0;
          }
        }
        const inst = await WebAssembly.instantiate(mod, imports);
        const ex = inst.exports as unknown as {
          cvs_set_state(ptr: number): void;
          cvs_get_state(): number;
          cvs_vcall1(tidx: number, a0: number): number;
          cvs_vcall2(tidx: number, a0: number, a1: number): number;
          cvs_hook_prerender(...args: bigint[]): bigint;
          cvs_hook_render(...args: bigint[]): bigint;
        };

        // 1. State global round-trip
        const statePtr = 0x02000000;
        assert.equal(ex.cvs_get_state(), 0);
        ex.cvs_set_state(statePtr);
        assert.equal(ex.cvs_get_state(), statePtr);

        // 2. Live execution of cvs_hook_prerender & cvs_hook_render:
        // Use table[5381] (func[483] -> returns 0i64, harmless CBaseModelInfo::AsAtomicModelInfoPtr returning NULL)
        const u32 = new Uint32Array(memory.buffer);
        const miArrayPtr = 0x02010000;
        const fakeVtPtr = 0x02020000;
        const fakeVehPtr = 0x02030000;
        const fakeClump = 0x02040000;
        const origMi = 0x02050000;
        const customMi = 0x02060000;
        const baseId = 411;

        u32[CVS_WASM_ABI.addrModelInfoPtrsPtr >> 2] = miArrayPtr;
        u32[(miArrayPtr + baseId * 4) >> 2] = origMi;
        u32[fakeVehPtr >> 2] = fakeVtPtr;
        u32[(fakeVehPtr + CVS_WASM_ABI.offEntityRwObject) >> 2] = fakeClump;

        // Populate CvsHookState: 1 hooked vtable (origPre=5381, origRen=5381) + 1 bound vehicle
        u32[statePtr >> 2] = CVS_WASM_ABI.addrModelInfoPtrsPtr;
        u32[(statePtr + 4) >> 2] = 1;
        u32[(statePtr + 8) >> 2] = 1;
        u32[(statePtr + 12) >> 2] = CVS_WASM_ABI.offEntityRwObject;
        u32[(statePtr + CVS_WASM_ABI.stateOffVtables) >> 2] = fakeVtPtr;
        u32[(statePtr + CVS_WASM_ABI.stateOffVtables + 4) >> 2] = 5381;
        u32[(statePtr + CVS_WASM_ABI.stateOffVtables + 8) >> 2] = 5381;
        u32[(statePtr + CVS_WASM_ABI.stateOffBound) >> 2] = fakeVehPtr;
        u32[(statePtr + CVS_WASM_ABI.stateOffBound + 4) >> 2] = fakeClump;
        u32[(statePtr + CVS_WASM_ABI.stateOffBound + 8) >> 2] = baseId;
        u32[(statePtr + CVS_WASM_ABI.stateOffBound + 12) >> 2] = customMi;

        const zeros15 = Array.from({ length: 15 }, () => 0n);
        assert.equal(ex.cvs_hook_prerender(BigInt(fakeVehPtr), ...zeros15), 0n);
        assert.equal(ex.cvs_hook_render(BigInt(fakeVehPtr), ...zeros15), 0n);
        // After matched hook call returns, ms_modelInfoPtrs[411] MUST be cleanly restored to origMi
        assert.equal(u32[(miArrayPtr + baseId * 4) >> 2], origMi);

        // Indirect call via appended Table[0] slots (9429 & 9430) through cvs_vcall1
        assert.equal(ex.cvs_vcall1(CVS_WASM_ABI.hookPreRenderTableIdx, fakeVehPtr), 0);
        assert.equal(ex.cvs_vcall1(CVS_WASM_ABI.hookRenderTableIdx, fakeVehPtr), 0);
        assert.equal(u32[(miArrayPtr + baseId * 4) >> 2], origMi);
      }
    });
  });
}
