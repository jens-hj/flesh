# Architecture

FLESH is written in [Blood](https://blood-lang.org) v0.0.23. One background program, the daemon, does the work. The desktop apps, the browser and the phone are windows onto it.

```mermaid
flowchart LR
  desktop[Desktop app] --> daemon
  browser[Browser or phone] --> daemon
  daemon[flesh-daemon<br/>127.0.0.1:8787] --> tools[AI tools<br/>Claude Code, Codex, ...]
  tools -- FLESH tools over MCP --> daemon
  daemon <-- signed requests --> other[FLESH on another machine]
```

- The daemon starts the AI tools you installed, each as a process of its own, and reads their output as it arrives.
- Agents reach back into FLESH through its MCP server (a standard way to give agents tools): to start other agents, ask you something or change the workspace.
- The workspace is described in A2UI v0.9, a format for interfaces made of ready parts such as cards, buttons and charts. Agents send small changes, and FLESH refuses those that touch a part you locked.
- Machines know each other by an Ed25519 key and sign what they send (HMAC-SHA256). An invite holds a random 256-bit code and works once.
- Chats, queues and settings live in `~/.config/flesh`, most of them in an SQLite database.

## The interface

`pkg/ui` holds one interface for every platform. On macOS it draws with Metal and on Windows with Direct3D 12. For the browser it is compiled to WebAssembly (`surface.wasm`), which draws with WebGPU, or with Canvas 2D where that is missing. The Linux window shows this browser version. The moving background is a small fluid simulation. **Business** style and the setting for less motion turn it off.

## Packages

| Package | What it does |
|---|---|
| [`pkg/a2ui`](../pkg/a2ui/model.blood) | Reads and writes A2UI, keeps the workspace data, protects locked and liked parts |
| [`pkg/project`](../pkg/project/detect.blood) | Recognises the kind of project (Blood, Rust, TypeScript, Python, Nix or other) and makes its first workspace |
| [`pkg/agents`](../pkg/agents/protocol.blood) | Runs the AI tools, and handles queues, steering, subagents, schedules, usage and skills |
| [`pkg/mesh`](../pkg/mesh/store.blood) | Pairs machines, checks their keys and signatures |
| [`pkg/gitops`](../pkg/gitops/diff_files.blood) | Diffs, checkpoints, and moving Git projects between machines |
| [`pkg/store`](../pkg/store/schema.blood) | The database |
| [`pkg/terminal`](../pkg/terminal/manager.blood) | The built-in terminal |
| [`pkg/telemetry`](../pkg/telemetry/collect.blood) | Processor, memory and disk figures for your own machine view. They go to your paired machines and nowhere else |
| [`pkg/discover`](../pkg/discover/discover.blood) | Finds projects from other tools and editors, for the import |
| [`pkg/ui`](../pkg/ui/app.blood) | The interface |
| [`apps/daemon`](../apps/daemon/main.blood) | `flesh-daemon`: HTTP, MCP and files for the interface |
| [`apps/web`](../apps/web/main.blood) | The browser version |
| [`apps/desktop`](../apps/desktop/main.blood) | The macOS and Windows apps |
| [`apps/linux-shell`](../apps/linux-shell) | The Linux window, in Rust. See [Linux](linux.md) |

Blood packages declare what they may touch. `pkg/a2ui`, `pkg/project`, `pkg/agents`, `pkg/mesh` and `pkg/ui` declare no access of their own (`caps: []`): files, processes and the network are handed to them by the app that uses them.

## More detail

- [HTTP and MCP contract of the daemon](../apps/daemon/PHASE_1B.md)
- [Custom components: parts written by agents, and how they are locked in](../apps/daemon/CUSTOM_COMPONENTS.md)
