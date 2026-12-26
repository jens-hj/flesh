<img src="assets/icon.svg" width="64" height="64" alt="">

# flesh

A dynamic, multi-device **A2UI** agent orchestrator written in **Blood** (`v0.0.23`), where each project automatically adapts its workspace UI and live CLI agents (**Claude Code**, **Antigravity (`agy`)**, **OpenCode**, **Codex**, and shell tasks) can emit new A2UI surfaces on the fly.

## Architecture

- [`pkg/a2ui/`](pkg/a2ui/model.blood) (`flesh.a2ui`, `caps: []`) — Pure-Blood A2UI v0.8/v0.9 streaming JSONL parser/encoder, RFC 6901 JSON-Pointer data model, reactive multi-surface store, and `userAction` resolution.
- [`pkg/project/`](pkg/project/detect.blood) (`flesh.project`, `caps: []`) — Project stack detector (`Blood`, `Rust`, `TypeScript`, `Python`, `Nix`, `Generic`) and project-adaptive A2UI workspace synthesizer + A2UI agent system prompt generator.
- [`pkg/agents/`](pkg/agents/protocol.blood) (`flesh.agents`, `caps: []`) — Effect-isolated `service AgentRunner` with `AgentRunner.Live` (spawns real `claude`, `agy`, `opencode`, `codex`, and `sh` processes and extracts fenced ```` ```a2ui ```` JSONL blocks) and `AgentRunner.Stub` for deterministic tests, plus the multi-project `Orchestrator`.
- [`pkg/ui/`](pkg/ui/app.blood) (`flesh.ui`, `caps: []`) — Shared multi-device Blood `pkg/ui` MVU app + recursive A2UI catalog renderer (`Column`, `Row`, `Grid`, `Card`, `Tabs`, `Divider`, `Heading`, `Text`, `Badge`, `Metric`, `CodeBlock`, `LogView`, `Progress`, `Button`, `Switch`, `TextField`).
- [`apps/daemon/`](apps/daemon/main.blood) (`flesh.daemon`) — Native Blood HTTP server (`http.serve`) serving `/api/*`, running live CLI agents, and serving the WebAssembly UI to any device on LAN/localhost.
- [`apps/web/`](apps/web/main.blood) (`flesh.web`) — Zero-import WebAssembly (`ui.web.Surface`) build of `flesh.ui`, hosted via WebGPU/Canvas2D (`apps/web/index.html` + `apps/web/ui-web/`), synced bidirectionally with `flesh-daemon`.
- [`apps/desktop/`](apps/desktop/main.blood) (`flesh.desktop`) — Native GPU desktop shell (`ui.app.run`) sharing the exact same `flesh.ui` core.

## Quick start (NixOS / Linux)

```sh
# Enter the FHS dev environment (Clang 21, lld/wasm-ld, wgpu-native v29, Wayland/XCB/FreeType/HarfBuzz/Fontconfig)
nix develop

# Check & run tests
blood check
blood test pkg/a2ui pkg/project pkg/agents apps/daemon

# Build native orchestrator daemon + multi-device WebGPU/WASM UI
blood build flesh.daemon.main -o ./flesh-daemon
blood build flesh.web --emit cdylib --target wasm32-unknown-unknown -o apps/web/surface.wasm

# Start the daemon pointing at one or more project directories
./flesh-daemon --port 8787 --web-root apps/web /home/j/.t3/projects/relay-blood
```

Then open **http://127.0.0.1:8787/** on desktop, phone, or tablet (same LAN) to interact with the live A2UI workspace and trigger live **Claude Code**, **OpenCode**, **Codex**, or shell tasks.

## Upstream Blood v0.0.23 note (Linux native `apps/desktop`)

`apps/desktop` type-checks cleanly under `blood check`, and macOS Metal / Windows D3D12 / Web WASM (`apps/web`) do not hit this issue. On Linux, Blood `v0.0.23` passes `-fno-gnu-inline-asm` to external `.Blood` FFI dependencies while Blood's own `pkg/ui/linux/ui_linux.h` uses `__asm__` for `UI_LINUX_DEP_LIB` ELF `.deplibs`, which blocks linking `apps/desktop` outside an `anomalyco/blood` monorepo checkout until fixed upstream.
