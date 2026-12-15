import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import {
  applyPatchRules,
  clientFileName,
  cp1258,
  createClientPatcher,
  createGameClientRoutes,
  isGameClientAvailable,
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
    } finally {
      await rm(dir, { recursive: true, force: true });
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

const realClientDir = process.env.SAMP_CLIENT_DIR ?? path.join(os.homedir(), "Coding/side/dayz-samp-runtime/client");
if (existsSync(path.join(realClientDir, "local.html"))) {
  describe("real upstream client rules", () => {
    test("all base launcher, sampbridge, and engine rules match real client assets", async () => {
      const patcher = createClientPatcher({
        ...SAMPLE_PROFILE,
        enableCefPreconnect: true,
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
  });
}
