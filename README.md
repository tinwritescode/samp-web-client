# `@tinwritescode/samp-web-client`

Shared SA-MP WebGL browser-client patcher, WASM artifact cache, browser shims, and Hono routes used across game modes (`days-server` and `gtavlc-summer`).

## What it provides

- **Unified patcher (`createClientPatcher`)**: declarative, idempotent patch rules for `local.html`, `sampbridge.js`, `client.js` / `client_asyncify.js`, and `manifest.json`, parameterized by `WebClientProfile`.
- **Shared browser shims (`shims/`)**:
  - `runtime-bridge.js` — `gtavlcRuntimeBridge` facade (eco, clock, CEF, page UI, touch, client)
  - `mobile-gl-shim.js` — low-power mobile WebGL2 context attributes
  - `wake-lock-shim.js` — native Screen Wake Lock + clean WebSocket close on pagehide
  - `crash-telemetry-shim.js` — client crash reporter to `/api/client-crash` with secret redaction
  - `desktop-chat-scale-shim.js` — readable desktop SA-MP chat zoom (`--gh-hud-zoom` / `--gh-chat-w`) and horizontally scrollable `☰` quick menu
  - `eco-mode-shim.js` — standalone OLED Eco Mode ("Treo máy") overlay + `globalThis.gtavlcEco` controller (yields automatically if a mode HUD owns Eco Mode)
- **WASM artifact cache (`createWasmArtifactCache`)**: binary patches (`StartRadio`, Asyncify PMS allowlist & server proof deadline bypass), `name` section stripping, and disk-persisted Brotli-11 caching.
- **Hono routes (`createGameClientRoutes`)**: `/game-client/*` (COOP/COEP + CDN host-checked 301), `/artwork` (CDN 302 + multi-origin CORS echo + capped streaming proxy), and `/api/client-crash`.

## Development

```bash
bun install
bun run build
bun run typecheck
bun test
```
