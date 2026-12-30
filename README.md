<div align="center">

<a href="https://flesh.sh">
  <img src="assets/readme-banner.svg?v=2" alt="FLESH — Dynamic multi-device agent orchestrator" width="100%" />
</a>

<br />
<br />

<a href="https://flesh.sh"><img src="https://img.shields.io/badge/site-flesh.sh-0B0A0B?style=flat-square&labelColor=181416&color=9E2638" alt="flesh.sh" /></a>
<a href="https://github.com/jens-hj/flesh/releases/latest"><img src="https://img.shields.io/github/v/release/jens-hj/flesh?style=flat-square&label=release&labelColor=181416&color=EFE8DF" alt="Latest release" /></a>
<a href="https://blood-lang.org"><img src="https://img.shields.io/badge/engine-Blood%20v0.0.23-0B0A0B?style=flat-square&labelColor=181416&color=2A2326" alt="Blood v0.0.23" /></a>
<img src="https://img.shields.io/badge/targets-macOS%20Metal%20%C2%B7%20Windows%20%C2%B7%20Linux%20%C2%B7%20WebGPU-0B0A0B?style=flat-square&labelColor=181416&color=2A2326" alt="Targets" />

<br />
<br />

**An adaptive workspace where every project shapes its own UI — orchestrated across all your machines from one native GPU app and zero-import WASM surface.**

<p>
  <a href="https://flesh.sh"><strong>flesh.sh</strong></a> ·
  <a href="#install">Install</a> ·
  <a href="#features">Features</a> ·
  <a href="#cli">CLI</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#development">Development</a>
</p>

</div>

<p align="center">
  <img src="assets/readme-divider.svg" alt="" width="100%" />
</p>

## Install

One command installs the native desktop app, background `flesh-daemon`, and the `flesh` CLI.

macOS and Linux:

```sh
curl -fsSL https://flesh.sh/install.sh | sh
```

Windows (PowerShell):

```powershell
irm https://flesh.sh/install.ps1 | iex
```

Before updating from 0.3.0 through 0.3.2, let agents finish and close the FLESH windows. Run `flesh update` once and wait for it to finish before reopening FLESH. Machines paired with **Full access** can be updated from **Settings → Environments**.

| Platform | Delivered artifact | Runtime |
|---|---|---|
| **macOS (Apple Silicon)** | `/Applications/FLESH.app` + `flesh` CLI + `LaunchAgent` | Native Blood Metal GPU app + local daemon + mobile/web surface |
| **Linux (`x86_64`)** | `flesh-desktop` + `flesh-daemon` + `surface.wasm` + `flesh` CLI + `systemd --user` | Wayland/X11 window with GTK 4 and WebKitGTK 6.0 |
| **Windows 10/11 (`x86_64`)** | `flesh-desktop.exe` + `flesh-daemon.exe` + `surface.wasm` + `flesh` CLI + Start Menu and login shortcuts | Native Blood Direct3D 12 app + local daemon |
| **Phone / Tablet / Browser** | Served directly from your daemon (loopback or Tailscale HTTPS) | Responsive zero-import WASM PWA (`manifest.webmanifest` + icons) |

<p align="center">
  <img src="assets/readme-divider.svg" alt="" width="100%" />
</p>

## Owner access and upgrades

The daemon creates a private, mode 0600 header file at `~/.config/flesh/mesh/owner.header` on first start. The local desktop and CLI read it automatically on port 8787. For a browser or phone, open `http://127.0.0.1:8787` locally or the daemon’s exact Tailscale HTTPS address and paste the file contents into **Connect to FLESH**. Only select **Remember on this device** on trusted devices. This stores the credential in that origin’s local storage. Never share it as a pairing invite. To rotate it, remove the file while the daemon is stopped, then start the daemon again.

For a remote native desktop, place that server’s header file in `~/.config/flesh/owners/<hostname>:8787.header` with mode 0600 and use the exact HTTPS URL. Local REST and MCP clients can pass `curl -q -H "@$HOME/.config/flesh/mesh/owner.header"` to the loopback daemon. Only UI requests with `X-Flesh-Proxy: 1` follow the selected machine.

The upgrade preserves existing links and creates missing v0.1.1 directions as **Read-only**. Grant higher access in **Environments** on the machine being accessed. Settings, shell, OpenCode, subagent management, and scheduling require **Full access**. Use trusted HTTPS for remote pairing. Fingerprint checks do not encrypt a plain HTTP handshake.

Lowering a link below **Full access**, removing it or revoking the machine stops its agents and their descendants. FLESH cancels their schedules, waiting messages and main chat turns, except turns joined with the owner’s own message. Schedules and main chat messages saved without a sender by v0.3.2 stay in place because they could be the owner’s. Review these after upgrading. FLESH cannot undo actions or stop independent work that an agent with Full access started outside FLESH.

## Features

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>Adaptive Project Workspaces</strong><br />
      Detects project stacks (<code>Blood</code>, <code>Rust</code>, <code>TypeScript</code>, <code>Python</code>, <code>Nix</code>, <code>Generic</code>) and synthesizes live, persistent workspaces that agents evolve incrementally as you work.
    </td>
    <td width="50%" valign="top">
      <strong>Multi-Harness Agent Orchestration</strong><br />
      Runs <strong>Claude Code</strong>, <strong>Antigravity (<code>agy</code>)</strong>, <strong>Codex</strong>, <strong>OpenCode</strong>, and shell tasks side by side with inline model switching, skills (<code>$skill</code>), slash commands, and file attachments.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <strong>Steer-First Composer &amp; Live Curation</strong><br />
      <code>Enter</code> interrupts and steers the active run immediately; <code>Ctrl/Cmd+Enter</code> queues FIFO. Edit Mode lets you <strong>Lock</strong>, <strong>Like</strong>, <strong>Change</strong> (<code>@ui[...]</code>), or <strong>Remove</strong> any workspace element.
    </td>
    <td width="50%" valign="top">
      <strong>Zero-Account Ed25519 Peer Mesh</strong><br />
      Pair unlimited laptops, desktops, and servers with single-use 256-bit key-pinned <code>flesh-pair://</code> invites and constant-time HMAC-SHA256 authentication — no cloud account required.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <strong>Pure Native GPU + Zero-Import WASM</strong><br />
      One shared Blood UI codebase compiles straight to Apple Metal (<code>FLESH.app</code>) and a zero-import WebGPU/Canvas2D WASM surface (<code>surface.wasm</code>) with real-time Oklab viscous fluid dynamics.
    </td>
    <td width="50%" valign="top">
      <strong>Built-In Usage, Subagents &amp; Approvals</strong><br />
      Track provider limits and pace with Bayer-dithered gauges, spawn isolated worktree subagents, schedule recurring prompts, and gate high-risk actions with human-in-the-loop approvals.
    </td>
  </tr>
</table>

<p align="center">
  <img src="assets/readme-divider.svg" alt="" width="100%" />
</p>

## CLI

```sh
flesh                     # Open the FLESH desktop app
flesh .                   # Open the current directory as a project
flesh status              # Inspect daemon health, agents, and mesh peers
flesh invite              # Generate a single-use flesh-pair://v1/... invite URI
flesh join <uri>          # Pair this machine with another FLESH node
flesh daemon logs         # Tail background daemon logs
flesh update              # Update to the latest release (--check only looks, --version <ver> pins)
flesh uninstall           # Remove FLESH but keep ~/.flesh/projects and ~/.config/flesh
flesh uninstall --purge   # Remove everything, including projects, settings, and mesh keys
```

The commands are the same in PowerShell, Windows Terminal, and Command Prompt. On Windows, FLESH installs into `%USERPROFILE%\.flesh` without administrator rights, and settings and mesh keys live in `%USERPROFILE%\.config\flesh`.

<p align="center">
  <img src="assets/readme-divider.svg" alt="" width="100%" />
</p>

## Architecture

FLESH is structured as an 8-package **Blood** workspace with strict capability isolation (`caps: []` on all core libraries):

| Package | Crate | Role |
|---|---|---|
| [`pkg/a2ui`](pkg/a2ui/model.blood) | `flesh.a2ui` | Streaming JSONL UI protocol parser/encoder, RFC 6901 JSON Pointer store, and lock/like curation guards. |
| [`pkg/project`](pkg/project/detect.blood) | `flesh.project` | Stack detector, starter workspace synthesizer (`adaptive`, `minimal`, `agent-first`), and curation-aware prompts. |
| [`pkg/agents`](pkg/agents/protocol.blood) | `flesh.agents` | Effect-isolated `AgentRunner`, process-group cancelable steer/queue `Orchestrator`, subagents, schedules, usage, and skills. |
| [`pkg/mesh`](pkg/mesh/store.blood) | `flesh.mesh` | Zero-account peer mesh (`flesh-pair://v1/...`), Ed25519 identity, constant-time HMAC-SHA256 request signing. |
| [`pkg/ui`](pkg/ui/app.blood) | `flesh.ui` | Shared responsive MVU app, workspace renderer, Environments map/list, Usage view, radial menus, and pure-Blood Oklab fluid sim. |
| [`apps/daemon`](apps/daemon/main.blood) | `flesh.daemon` | Native HTTP + MCP + static server (`flesh-daemon`), async worker pool, persistent per-project workspaces, and mesh API. |
| [`apps/web`](apps/web/main.blood) | `flesh.web` | Zero-import WASM cdylib (`surface.wasm`) bridged to WebGPU/Canvas2D + WebGL2 fluid (`apps/web/ui-web/`). |
| [`apps/desktop`](apps/desktop/main.blood) | `flesh.desktop` | Native Metal GPU desktop app (`FLESH.app`) with bundled fonts, unified titlebar, and live daemon sync. |

<p align="center">
  <img src="assets/readme-divider.svg" alt="" width="100%" />
</p>

## Development

Enter the Nix FHS shell (provides Clang 21, `lld`/`wasm-ld`, OpenSSL, and `wgpu-native`) or install [Blood `v0.0.23`](https://blood-lang.org):

```sh
nix develop

# Typecheck, lint, and run all unit & loopback tests
blood check
blood lint
scripts/test.sh

# Build daemon + WebAssembly surface
blood build flesh.daemon.main -o ./flesh-daemon
blood build flesh.web --emit cdylib --target wasm32-unknown-unknown -o apps/web/surface.wasm

# macOS Apple Silicon native Metal GPU app
blood build flesh.desktop.main -o ./flesh-desktop
./scripts/package-macos-app.sh ./flesh-desktop ./flesh-daemon ./apps/web ./dist 0.3.0
```

### Sharing build memory

Agents on the same daemon share a build queue across projects. In an agent shell, use
`flesh heavy --gb 6 -- make test` for a build, full test run or browser session. Give
the expected peak memory in whole GB. The default is 4. `scripts/test.sh` already asks
for a turn, and wrapping it again is safe. Regular terminal commands run directly.

On Linux with systemd, all agents share 8 GB by default; change it under **Agent memory limit** in Settings. The queue uses available memory and that limit when present. A build larger
than the budget runs alone. Two smaller builds can go ahead of a large one. While
waiting, keep the same session open or extend its timeout. Stop a stuck run from its
live card. With full access, `flesh_control` provides `builds.list`, `agents.stop`
(with `target`) and `threads.stop` (with `thread_id`).

On Linux and macOS the launcher uses Bash and curl. A connection failure before
admission prints a warning and runs the command directly. A rejected credential
stops it. Windows runs the command directly. To exercise the queue on Linux, run
`node scripts/test-build-queue.mjs ./flesh-daemon` with a freshly built daemon.

### Linux desktop

Linux releases try the Blood desktop first. While Blood v0.0.23 rejects inline assembly in `ui_linux.h`, CI builds [the Rust shell](apps/linux-shell) with GTK 4 and WebKitGTK 6.0. It displays the daemon's WASM UI in a native window. Ubuntu 24.04 needs `libwebkitgtk-6.0-4`, `libgtk-4-1` and `xdg-utils` at runtime.

From the repository root, outside the Blood FHS shell, build and run against an existing daemon with

```sh
nix develop .#linux-shell -c cargo build --release --locked --manifest-path apps/linux-shell/Cargo.toml
apps/linux-shell/target/release/flesh-desktop
```

`--server URL` saves the server in `~/.config/flesh/desktop.json`. Set `FLESH_SERVER_URL` for a temporary override or `FLESH_DEVTOOLS=1` to enable WebKit developer tools.

<div align="center">
  <br />
  <img src="assets/icon.svg" width="36" height="36" alt="FLESH" />
  <br />
  <sub>Obsidian · Boney White · Arterial Crimson — <a href="https://flesh.sh">flesh.sh</a></sub>
</div>
