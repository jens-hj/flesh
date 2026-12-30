# AGENTS.md — flesh

**Flesh** is a dynamic multi-device **A2UI (v0.9)** agent orchestrator written in **Blood `v0.0.23`**, serving a compiled WebGPU/Canvas2D WASM UI (`apps/web/surface.wasm`) from a native daemon (`./flesh-daemon`) over local HTTP and Tailscale HTTPS.

---

## 1. Blood language skill & offline docs (read before writing `.blood`)

Before editing any `.blood`, `package.blood`, or `workspace.blood` file, read the Blood skill:
- Local copy: [`.agents/skills/blood/SKILL.md`](.agents/skills/blood/SKILL.md)
- Upstream (`dev` branch): https://github.com/anomalyco/blood/blob/dev/skills/blood/SKILL.md

Always inspect Blood stdlib/UI signatures instead of guessing:
- `blood guide` / `blood guide ui` / `blood guide effects` / `blood guide concurrency` / `blood guide packages` / `blood guide ffi`
- `blood map --sig '<glob>'` and `blood show --docs <symbol>`

---

## 2. Dev environment (NixOS / Linux)

Run all Blood commands inside the flake FHS shell (provides Clang 21, `lld`/`wasm-ld`, `openssl`, `wgpu-native` v29, and dereferenced FHS headers):

```sh
# Interactive shell
nix develop

# Non-interactive command
nix run --override-input nixpkgs nixpkgs .#fhs -- -c '<cmd>'
```

---

## 3. Workspace architecture (8 packages)

| Package | Role |
|---|---|
| `pkg/a2ui` | A2UI v0.9 JSONL parser/encoder, RFC 6901 JSON Pointer data model, `SurfaceStore`, runtime lock/like curation (`store_apply_with_curation`, `store_remove_component`, `store_summarize_for_prompt`). |
| `pkg/project` | Project stack detector (`Blood`, `Rust`, `TypeScript`, `Python`, `Nix`, `Generic`), built-in workspace templates (`adaptive`, `minimal`, `agent-first`), and curation-aware incremental A2UI system prompt (`a2ui_system_prompt_with_state`). |
| `pkg/agents` | Multi-harness CLI runner (`claude`, `antigravity`/`agy`, `opencode`, `codex`, `shell`), interruptible process-group runner (`AgentRunner.run_cancelable` via `spawn_stdout_raw`), steer/queue `Orchestrator`, inline attachment storage, skill discovery, slash/skill/`@ui` autocomplete (`compute_autocomplete`). |
| `pkg/mesh` | Zero-account peer mesh (`flesh-pair://v1/...` single-use 256-bit key-pinned invites, audited OpenSSL Ed25519 + constant-time HMAC-SHA256 auth, unlimited nodes). |
| `pkg/ui` | Shared responsive `pkg/ui` app (`app.blood`), A2UI renderer + Edit Workspace Mode (`renderer.blood`), Environments vector map/list (`environments.blood`), obsidian/bone/crimson theme + Bayer dithering + GPU vector icons (`theme.blood`). |
| `apps/daemon` | Native HTTP + static file server (`./flesh-daemon`), background async worker (`PoolTasks` + `Channel` wakeup + `Atomic<u64>` cancel generation), `/api/*`, `/api/ui/*`, `/api/attachments/upload`, `/api/mesh/*`. |
| `apps/web` | Zero-import WASM cdylib (`apps/web/surface.wasm`) bridging `pkg/ui` to `apps/web/index.html` + `apps/web/ui-web/{host,render,window,abi}.js`. |
| `apps/desktop` | Native `ui.app.run` shell. Passes `blood check`, but native Linux linking is currently blocked upstream by Blood `v0.0.23` (`-fno-gnu-inline-asm` vs `ui_linux.h` `__asm__`). Do not bypass compiler flags; target `apps/daemon` + `apps/web`. |

---

## 4. Inner loop, verification & live deployment

- **Unit tests (all packages):**
  `scripts/test.sh [package...]` runs one part at a time under a 6 GB memory limit. Never run plain `blood test apps/daemon`: all its tests at once need up to 12 GB. Building the daemon needs 10.5 GB, so check free memory first.
- **Test copies:** A daemon or page for a test starts in an empty folder of its own, with made-up projects, messages, drafts and attachments. Never copy the user's: not `~/.config/flesh`, not `~/.cache/flesh`, not a workspace answer of the running daemon, and none of it in pictures or logs. Scripts that start a daemon call `onlyMadeUp(home)` (`scripts/guard.mjs`) first; it stops when FLESH data is already there.
- **Typecheck (all 8 packages):**
  `nix run --override-input nixpkgs nixpkgs .#fhs -- -c 'blood check'`
- **UI-only live update (zero downtime — hot swaps `surface.wasm`):**
  `./scripts/flesh-ctl.sh ui`
- **Linux desktop app (builds `apps/linux-shell`, installs to `~/.flesh/bin`; reopen the window):**
  `./scripts/flesh-ctl.sh desktop`
- **Full live deploy (atomic rebuild of daemon + WASM + systemd restart):**
  `./scripts/flesh-ctl.sh deploy`
- **Service inspection:**
  `./scripts/flesh-ctl.sh status` | `./scripts/flesh-ctl.sh logs` | `./scripts/flesh-ctl.sh restart`
- **Batch before building:** Before starting slow `nix` / `blood` builds, tests, or `./scripts/flesh-ctl.sh` deploys, check for any newly delivered or follow-up user messages in context and fold all relevant edits into a single build/deploy cycle.
- **Delegated ship workflow (`review + checks + tests + fixes -> deploy`):** To hand off a batch of unverified edits for end-to-end verification and live deployment, either delegate with skill [`.agents/skills/ship-batch/SKILL.md`](.agents/skills/ship-batch/SKILL.md) (works on any subagent/provider) or run [`.agents/workflows/ship-batch.py`](.agents/workflows/ship-batch.py) via `run_workflow`.

### Daemon & Tailscale rules
- **Always use `./scripts/flesh-ctl.sh` (`systemd --user` unit `flesh-daemon.service`)** to start/restart the daemon. Never launch with `nohup ./flesh-daemon &` from an agent shell (it gets terminated when the command's process group exits).
- `flesh-daemon` binds `127.0.0.1:8787` and is exposed tailnet-only with trusted TLS via `tailscale serve --bg --https=8787 http://127.0.0.1:8787` (`https://<host>.ts.net:8787`).
- Static files are served with `Cache-Control: no-store`, so browser/phone refreshes pick up updated `surface.wasm`, `index.html`, and `ui-web/*.js` immediately. Open pages refresh themselves when idle.

---

## 5. Product & UX invariants (preserve when modifying UI or agents)

- **Visual theme:** Subtle warm obsidian (`#0B0A0B`) + **Boney White** (`#EFE8DF`) primary accents + surgical arterial crimson + Bayer 4×4 dithering. Never use `ui.kit.field` (use `flesh_field` / `flesh_plain_field`). Use single 1px `style_hairline` separators to avoid double borders.
- **Cel-shaded shadows (strict invariant):** Every drop shadow, on every surface (Blood UI, web CSS overlays, canvas overlays, the `flesh.sh` site), is a crisp, hard-edged, flat-fill offset plate with **0px blur**. NEVER use soft Gaussian-blurred shadows or gradient fades that imitate them.
  - **Blood:** use `ui.Style` `shadow_*` fields, which already render as flat concentric plates (`shadow_blur` sets plate spread here, not softness); take alpha from `theme_shadow(th, ...)`.
  - **CSS:** `box-shadow: 0 <dy>px 0 <spread>px rgba(...)`; the third length is always `0`. No `filter: drop-shadow(...)` with blur. Text shadows follow the same rule. Shared overlays use the `--cite-shadow` / `--toast-shadow` tokens.
  - **Canvas:** never set `shadowBlur`; fill an offset copy of the shape in one flat alpha behind it (see `pal.shadow` in `radial_overlay.js`).
  - **Tuning:** small controls `dy` 2px, popovers 4px, large cards/toasts 6px, spread 0–3px. Alpha about 0.32–0.42 on dark themes (up to 0.55 on tiny controls), 0.10–0.14 on light. Zero-offset 1px rings (`0 0 0 1px`, optionally `inset`) are outlines, not shadows, and stay allowed.
- **Concentric corner radii (strict invariant):** ALWAYS maintain mathematically concentric rounding for every nested container, card, row, pill, and icon button (`outer_radius = inner_radius + padding`). Never place a sharp/small-radius button or panel inside a large-radius container (or vice versa) with mismatched padding; when nesting full-capsule segmented controls (`r = h/2`) or circular icon buttons (`*_round`, `r = size/2`), size the outer row's `radius = inner_r + pad` (with matching outer edge padding).
  - Write the outer radius as `radius_around(inner, pad)`, so the two cannot drift apart. A round badge does not fit in the corner of a low row; use a plain coloured word there.
  - `node scripts/test-corners.mjs [surface.wasm]` draws the workspace without a browser and fails on nested corners that do not share a centre. Run it after building the web UI. When you add a screen or state, add it to `screens` there.
  - Embedded cards get their outline from the canvas. `draw_embed_slot` leaves one point clear inside the border so the page element cannot cover it. `surfaceStyle` rounds the element's size independently of its position so scrolling never resizes it. After changing either, run `node scripts/test-embed-outline.mjs <webkit|firefox|chromium|brave> [surface.wasm] [monitor scale]` to check the pixels that `test-corners.mjs` cannot see.
- **Unfold in place (strict invariant):** New UI never opens on top of, underneath, or outside what is already there: no dialogs, modals, popups, or new windows. It unfolds with a smooth animation out of the control that opened it, and the layout around it makes room (see `draw_feedback_slot`, `flesh_anim_reveal`). It folds back into the same control.
- **Row actions on hover:** Buttons that act on a sidebar row (fork, pin, settle, archive) show only while the pointer is over that row, selected or not (`v.hover_within`), and the row keeps its height. Phones always show them. The status mark, the number of subagents and their chevron stay visible.
- **Threads under their project (`pkg/ui/project_row.blood`):** The open project and its only thread share one row, "flesh / Main": one mark, one number for the agents, one frame, the agents directly below. With a second thread the project becomes a heading without a box, and only the open thread is framed. `split_t` leads from one to the other: thread rows slide out one by one, so agents are pushed and never jump. A thread that left folds away with it.
  - One menu serves the shared row; its left slice holds what the thread can do (goal, fork, pin, settle). Fork and Settle also show under the pointer, but only where they cut no name. The thread's name gives way before the project's.
  - No title row stands above the threads. The "+" sits at the right end of the project's row (`new_thread_button`): always on the open project and on phones, on other projects while the pointer is over the card. Only a project without links gets a second line, which says so. The form unfolds in the list where the new thread will appear (`draw_new_thread`). `node scripts/test-sidebar.mjs [surface.wasm]` checks this after a web build.
- **Status marks (`pkg/ui/status_mark.blood`):** What a thread or agent is doing shows as one 14×14 mark in a fixed slot to the left of its name, never as a dot plus a word. Draw it with `flesh_status_mark`, in web views with `marks.mark()` (`status_marks.js`); both use the shapes in that file.
  - Three quills that fill and drain = running, the same quills empty and still = agents working, one empty quill with two beads behind it = queued, two upright lines = queue paused, question mark with a bead = waits for the user, × = failed, diamond = unread, cup (Business: check) = settled, dash = idle. Each reads without colour or motion.
  - What a mark stands for comes from `pkg/agents/work.blood` (`agent_state`, `thread_state`, `work_below`), in lists, headers, notifications, the fleet, `flesh_thread_list` and on other machines. It follows from the agents, their queues and the open questions; never save a second status. New kinds of waiting (for a build, for example) are a phase of a running agent.
  - Order (`status_mark_for`): its own turn (waits for the user, running, queued), an agent below that waits for the user, unread, failed, agents working below, queue paused, settled, idle. "Below" is every depth, also on other machines and under agents that are done or have failed.
  - Done means done: a thread is not settled and its turn is not announced as finished while an agent below it is not done. The reply itself is still announced. None of this decides whether a message starts, waits or steers.
  - The number in front of a row's chevron is how many agents work below it. When the row itself has another mark, a small "agents working" mark stands before the number. Without any there is no number.
  - A question of an agent shows in the chat of the thread above it (`page_prompts`), where the question mark leads.
  - A waiting thread or agent outranks a running one on the project card, also in the open project (`project_status_mark`).
  - The page animates running marks in their own small canvases; never redraw the window for them. Less motion gives the still pose.
  - When a chat's own turn is over and agents below it are not done, its last line says "4 agents working" and unfolds into who works on what (`pkg/ui/team.blood`). It waits 0.7 s before it comes and goes, so that nothing flashes between two turns. It is never repeated above the composer.
  - What a running agent does stands as one quiet icon at the right end of its sidebar row (`agent_step`, `pkg/ui/step_icon.blood`), always in the same slot, and only while it runs. The icons of the whole sidebar change at most once a second, together; waiting for that second never draws the window. A clock means it waits for its turn to build. The daemon sends `agent_step` with the kind of step only, never its text, because the page's own stream carries just the open thread.
  - A row that is a button says name and state (`status_described`), because its text no longer does.
  - Every running mark drawn with `flesh_status_mark` leaks a little blood into the fluid, in time with its pulse; a new use gets that by itself. Never add a leak at a call site. All marks share one small budget (`leakShare`), and under a solid panel the blood comes out at its nearest edge. Business, less motion, hidden tabs and 0 % seep leak nothing. `node scripts/test-mark-leak.mjs [surface.wasm]` walks through every place after a web build.
- **Status line (`pkg/agents/tool_phase.blood`):** It says which tool runs, for a command what it is for, and after ten seconds since when ("Running command · Build the site   42 s").
  - Only the open chat says so. The tool, what a command is for, the number and the start of the step are a `LiveStep`, which the daemon sends as `live_step` to pages that have that chat open (`keep_live` in `apps/daemon/events.blood`). Never add any of it to `ActivityItem`, `AgentNode`, a snapshot, `agent_step` or a saved chat: the sidebar, the page of an agent and other machines get the general phase.
  - A tool is named by the id its harness sends, never by a title or an argument. FLESH's own tools must be in `FLESH_TOOLS`. An id that holds a secret of the run is dropped.
  - What a command is for is its `description`, or else the name of its program (`program_name`), never its arguments. After an option or a quoted word it stays empty.
  - Take the secrets out first, then cut (`hide_values` before `truncate_str_safe`). A secret that was cut is no longer found.
  - Words, icon, phase and time come from one step, the newest that still runs. Every start is a step of its own with an id from FLESH (run and number), because a harness can use an id twice. The page shows a `LiveStep` only beside the step it names, in its own chat on this machine. Otherwise it has the general words and no time.
  - The page counts against the daemon's clock (`daemonClock` in `ui-web/step_time.js`), in a small canvas. Never redraw the window for the time.
  - `node scripts/test-live-step.mjs [surface.wasm]` checks this without a browser.
  - The words are painted in a small canvas (`activity_pulse.js`), which gets a new element whenever its size changes. WebKitGTK, the engine of the Linux app, otherwise shows the last long line squeezed behind the next short one. `node scripts/test-live-row.mjs [webkit|firefox|brave] [surface.wasm]` looks at real pictures of it.
- **Settings switches:** A switch always sits in a visible row with its label, and the whole row switches (`flesh_switch`, `draw_provider_rows`). Wide windows use columns instead of longer rows. Icon, pill and switch share one centre line.
  - Controls at the right end of a card share one right edge, and a badge stands right after the label it belongs to without making its line taller. `node scripts/test-settings.mjs [surface.wasm]` measures this in every tab after a web build. In the list of machines (`env_list`) every kind of badge and button has its own column, as wide as the widest row needs; a machine without one leaves the place empty.
- **Usage bars bleed (`usage_bleed` in `pkg/ui/usage.blood`, `ui-web/usage_bleed.js`):** Usage is flesh. A bar that has passed the bone bleeds into the fluid from under its lower edge: with "% used" the part past the bone, with "% left" all that is left, until 0 %.
  - `usage_ahead` is the one rule for the blood, the red rim and the words "above pace".
  - Bars and running marks share one budget (`leakShare`). The page finds the bleeding part through a slot (`BLEED_SLOT_BASE` plus the strength). A box with only `v.describe` never reaches the page.
  - Nothing in Business, with less motion, in a hidden tab or at 0 % seep. `node scripts/test-usage-bleed.mjs [surface.wasm]` checks this after a web build.
- **Icon-forward controls & segmented controls:** Prefer crisp GPU vector icon buttons (`flesh_icon_button`, opaque strokes, `v.describe` a11y labels — no text labels) for universal actions (`remove`/trash, `close`, `refresh`, `pen`, `attach`, `plus`, `settings`, `environments`) instead of text-labelled buttons. Use `flesh_sliding_pill` (horizontal) and `flesh_vertical_sliding_pill` (vertical) **segmented controls** for mutually exclusive mode/access switches rather than standalone toggle buttons.
- **Icon design language (strict invariant):** Every icon is simple, minimal linework from one glyph set, `flesh_draw_icon` in `pkg/ui/theme.blood`. Add or change glyphs there; never draw a one-off copy at a call site.
  - **Stroke:** `1.35f32`, `caps: 1u32`; `1.25f32` only for 11–12px micro-chevrons/checks. One opaque `ink` per glyph: no faded or second-colour strokes, no mixed widths (transient morph animation excepted).
  - **Optical box:** 14×14 geometry stays within `[2.0..12.0]`, centred on `(7, 7)`; larger canvases reuse it via the `o` offset; 12×12 stays within `[2.0..10.0]`.
  - **Primitives:** Aim for ≤6 lines/arcs/curves with open negative space (`settings` sliders are the ceiling at 9). No filled blobs, gears, inner detail, or literal illustration. `ui.canvas` has no `round_rect`; build boxes from lines/arcs.
  - **Joins:** Strokes stop at ring/shape perimeters, never cross through them.
  - **One metaphor per concept:** Same concept = same glyph everywhere; different concepts never share one (`settings` = sliders, `models` = layers, `environments` = peer mesh, `usage` = pulse).
- **FLESH's own tools:** A step that used one shows the lettering "FLESH" (`flesh_lettering`: brand face, 10.8 px because the S closes up below that, the ink of the icons) where other steps have their icon, then the tool's readable name. No drop emblem, no pill. Plain text and screen readers say "FLESH Message Agent". Names come only from `flesh_tool` and `step_title` in `pkg/agents/tool_names.blood`. After a web build, `node scripts/test-tool-names.mjs [surface.wasm]` checks every tool the daemon offers.
  - The daemon keeps such a step as `flesh_message_agent · @ship`. `flesh_tool_about` names the one argument each tool may show there; a new tool shows none until it has a line. Never messages, commands, links or secrets.
- **Sidebar & Composer:**
  - Left rail shows **Projects** + an icon-only bottom dock (**Feedback**, **Usage**, **Environments**, **Settings**, no text labels). Subagents appear only as an expandable tree under the thread that started them (`draw_agent_tree`: fixed row height and no gaps, so the lines join up); do **not** add a separate agent list. Archived agents and threads stay hidden until **Show archived**; what an archived agent started moves up to its nearest listed parent (`sidebar_agents`).
  - The activity bar above the composer is there only while the live card of the run is out of sight (`pkg/ui/activity_bar.blood`). The page measures the last line of the card (`LIVE_END_SLOT`) after each frame, as if the bar were not there, so the bar never decides about itself. Every live card ends with a line that says what the agent does and carries the Stop button, so a run can always be stopped. `node scripts/test-activity-bar.mjs [surface.wasm]` checks each view after a web build.
  - A strip above the composer comes and goes as one whole piece: `flesh_slide_behind` (`pkg/ui/slide.blood`) slides it behind what is drawn after it and fades it, and turning round halfway does not jump. A row inside a box that stays fades first, then its place closes (`fold_state`). Never let the edge of a clip run across text or a border there. With less motion the bar is there or it is not.
  - Agent & Model selectors live in the composer toolbar beneath the input.
  - Keep a **single** primary submit button (`Send` / `Steer`, no separate `Adapt UI` button; agents adapt UI proactively or when asked).
  - Scheduled messages are for the agent, not the user: they stay folded behind a quiet clock beside the goal button (`draw_schedule_button`), which is there only while something is scheduled. Nothing opens the list but a press.
  - Left of input: **Paperclip** (`Attach files`); right of input: **Pen** (`Edit Workspace`).
- **Automatic feedback work (`apps/daemon/triage.blood`, off by default, one machine):** New GitHub issues written with the Feedback button get a thread that reads the code and writes a plan, then a `Fix #N` thread that opens a draft pull request. Keep these limits:
  - Anyone can write an issue, so the planning agent only reads the checkout: no shell, no FLESH tools, no token (`feedback_read_only`). The fixing agent gets the plan, never the text of the issue.
  - Issues from the repository owner go through to the draft. Everyone else's wait for **Fix this**, which the user presses, or an agent with full access. Threads that work on feedback, and the agents they start, cannot use `flesh_control` to change anything.
  - FLESH does the push itself. It refuses changes to `.github/` and private text, and it never merges.
- **Agents can do what the user can (`apps/daemon/control.blood`):** Every button has an agent action. New `/api` routes need a row in `control_actions` (or a reason in `control_tests.blood`, which fails otherwise). Do not add a step that waits for a person.
  - The guard is the permission mode: `read` for all, `change` above plan, `full` for full access. Anything that decides what agents may do, runs commands, reaches other machines or throws something away is `full`. New settings need full access until `setting_is_look` lists them.
  - Replies never hold secrets, tokens or pairing links. Changes appear under **Settings → Models & Harnesses → Changes made by agents**, without secret values (`control_detail`).
  - The user's answers to questions, approvals and secret requests stay theirs.
- **Stopping (`watch_stop`, `serve_live` in `apps/daemon/main.blood`)** usually takes a second or two. Allow at most 13 seconds under systemd and 4.5 seconds elsewhere so older clients can wait for the listener to close.
  - `Task.cancel` cancels the whole scope around the task. Tasks that wait for the network belong in the inner scope that `serve_live` cancels. Agents, their workers and everything that saves stay outside it.
  - While the daemon stops no new turn starts (`takes_work`). What is queued waits for the next start.
  - `node scripts/test-stop.mjs <daemon> [web root]` stops real daemons with made-up agents and checks the time, the chat, the queue and the draft. Run it with `SLICE=1` too.
- **Steer vs. Queue:**
  - `Enter` steers by default (interrupts active child process group via `cancel_gen` and jumps to front with steering context). `Ctrl+Enter` / `Cmd+Enter` queues FIFO without interrupting.
  - A message that steers stands in the chat from Enter on and never in the queue (`pkg/agents/arriving.blood`, `pkg/ui/sent.blood`). The steering messages at the front of a queue that is not paused are on their way: the tray and its count leave them out (`main_arriving`, `main_waiting`). `turn_start_line` writes the same line for the page and for the log. After 700 ms the last line says what it waits for.
  - Several quick steering messages keep their order and start one turn together (`take_quick_steers`). One that cannot join waits in the queue.
  - The log and the queue reach a page in one step (`flesh_apply_queue`). Updating only one of them shows a message twice or not at all.
  - Whoever typed a queued message can change it until it is sent (`typed_by`, `pkg/ui/queue_edit.blood`); messages from agents and schedules cannot be changed. The text moves into the composer and keeps its place in the queue.
  - Who a queued message is from and what it is stands in one pill (`draw_queue_pill`, read by `message_sender`), and the text after it begins with the content. The pill is only for showing it: the message keeps its header when it is sent, copied, edited or merged. The user's own messages have no pill.
  - Queue routes take `?thread=`. Without it they mean the project's main chat, so an extra thread must always name itself (`remote_thread_endpoint`).
  - The chat holds the conversation. `chat_lines` (`pkg/agents/chat_lines.blood`) leaves out the lines that only report an event: a run finished, an agent started or was sent a message, a message was handed over. **Settings → Show event logs** brings them back. Failures, errors, stops, questions and anything the user has to act on always show. A new kind of log line needs a place on the page before `is_event_line` may hide it.
  - A complete reply goes into the chat at once (`hand_over`, `RunMsg.HandedOver`, the page event `reply`), once saved, before the harness reports its result and before the checkpoint. The run stays busy until its result: steering, the queue, goals and workspace changes wait for that. Whatever comes after a reply is a new part.
  - Never run CLI agents synchronously while holding the `Orchestrator` mutex in HTTP handlers — route through the background worker (`orchestrator_submit_message` + `wakeup` sink).
- **Unsent text (`pkg/agents/drafts.blood`, `apps/daemon/drafts.blood`, `pkg/ui/drafts.blood`, `ui-web/drafts.js`):** Each chat has one draft, kept on the machine that runs the chat, and every device of the user's shows it.
  - Saved about a second after the user pauses, and when they leave the chat or the page. The browser keeps a copy only until the machine has it.
  - Never change a field from outside while someone types in it (`inUse`). Text that arrives by itself takes no keyboard focus (`quiet_rev`).
  - Two texts that disagree are both kept: the newest shows, the other waits behind **Other draft**. The rules compare revisions and the age of an edit, never the clocks of two machines.
  - A message names its draft (`draft` in the request), so sending clears it everywhere and a late save cannot bring it back. Use `draft_send`, not `composer_clear`, for anything that sends the composer.
  - Drafts are for the user alone: no agent tool, prompt, event or log may hold their text. `draft_update` says only that something changed.
  - `node scripts/test-drafts.mjs <daemon> [web root]` checks this with real daemons and a browser.
- **Inline Attachments:** Paperclip picker, window drag-and-drop, and clipboard `paste` upload to `POST /api/attachments/upload` (base64 decoded natively, sanitized filename, 8 MB limit, saved to `~/.cache/flesh/attachments/`). Allow attachment-only sends.
  - An attached picture fills the left end of its chip. The tag and size stay visible when space allows, and the tooltip and accessible name retain the filename. A crowded row pages through whole chips. Clicking it grows the picture inside the composer (`ui-web/attachments.js` draws it, `zoom_step` animates it). No lightbox.
  - An attachment arrives, or the user sees why not. Every message type that agents read has `attachments` next to `citations`; code that copies, joins, edits or forwards a message takes both along (`pkg/agents/attachments.blood`). Agents pass files on with `attachments` in `flesh_message_agent` and `flesh_spawn_agent`.
  - Files for an agent on another machine travel inside the task request (`apps/daemon/attachments.blood`, `task_files1`, 8 MB together). Never read the path that a request names; build it from the id and the name.
  - Tags (`[IMG #1]`, `[FILE #2]`) and chips leave and return together, as with quotes (`attachment_remove`, `tags_follow_text`). Backspace and Delete at the edge of any tag take it whole (`deleteTagsWhole` in `md_editor.js`). `node scripts/test-tags.mjs [surface.wasm]` checks the first without a browser, the part `tags` of `test-drafts.mjs` both.
  - A file that was removed before sending stays a week for undo, then `upload_sweep` deletes it.
- **Inline quotes (`pkg/agents/quotes.blood`, `pkg/ui/quotes.blood`):** A quote is a tag in the text (`[QTE #1]`) plus a `CitationRef` with the same id. Neither may exist without the other: use `quote_add`, `quote_remove` and `composer_clear`, and join two messages with `join_quotes`, which renumbers both sides. The agent gets the tag where the user put it and the quotes in front of the message. `node scripts/test-quotes.mjs [surface.wasm]` checks this without a browser.
- **Workspace Edit Mode & Incremental A2UI:**
  - Workspace templates live in Settings > Templates (`pkg/ui/templates.blood`, `pkg/agents/templates.blood`, `POST /api/ui/templates`). Using one replaces only the `workspace` surface and can be undone (`orchestrator_undo_workspace`); any new code that replaces a workspace must go through `swap_surfaces` so that stays true.
  - The page offers that undo in a toast, once for each change (`undo_notice`, told apart by `undo_rev`), never in a bar that takes room. Later it stays in the bar of Edit Mode and in Settings > Templates. Toasts are in `ui-web/toasts.js`: `show` with the same id changes a toast in its place, `action` gives it a button. `node scripts/test-undo-toast.mjs [brave] [surface.wasm]` checks this on the real page.
  - A preview is a surface called `template:<id>`. `templates_submit` takes every message from it before anything else sees it, so nothing pressed there reaches a project or an agent. A new message that names a surface needs an arm there.
  - Built-in templates cannot be changed, only copied. The "Template editor" subagent changes one template through `templates.edit` and never touches project files.
  - `Live` components are finished cards for `agents`, `usage`, `git`, `ci` and `command` (`pkg/agents/live.blood`, `pkg/ui/live.blood`, `apps/daemon/live.blood`). The daemon reads what to fetch from the saved workspace, never from the request, and keeps results between pages. A command runs only after someone with full access started it for that project (`POST /api/ui/live`, `ui.live_start`). Previews show `live_sample`. A row of the `agents` card opens its agent, by id and never by its number; while it is pressed the rows keep their places (`live_held`). Rows from any other source never open anything. `node scripts/test-live-agents.mjs [surface.wasm]` checks this after a web build. A new source needs an entry in `LIVE_SOURCES`, `live_sample`, `live_title` and the A2UI prompt.
  - `Custom` components are parts that agents write themselves (`pkg/agents/components.blood`, `pkg/ui/components.blood`, `apps/daemon/components.blood`, design and threats in [`apps/daemon/CUSTOM_COMPONENTS.md`](apps/daemon/CUSTOM_COMPONENTS.md)). Their code is untrusted: it runs in a worker inside a locked frame and only ever answers with text. The frame may say "pressed", never which action, and it may name one agent of the project to show its page (`data-agent`, `component_opens`), after a real press and without an answer. Never give it another message that reaches the workspace, and never read components from a project's checkout. In Firefox and WebKitGTK its drawing shares the page's thread, so a component uses only what is on the lists in `ui-web/embeds/component_rules.js`: a new tag, attribute or style needs a range there, and an attack in `scripts/fixtures/component-attacks.mjs`. After FLESH ended without a goodbye every component of the project waits for **Start** or `components.start` (`ComponentPause`); never guess which one it was. A new way to close or leave the page must call `__fleshLeaving`. What touches a shared component or a locked place needs full access. After a change to `ui-web/embeds/component*.js` or the page's policy, run `node scripts/test-component-rules.mjs`, and `node scripts/test-components.mjs` with `firefox`, `brave` and `webkit`.
  - Each renderer in `ui-web/embeds/` needs a class prefix of its own (`fcu-` for components, `fx-` for the terminal): they share one style sheet.
  - An overlay that spans an element must have `blocks_input: false`, or the hover that shows it ends at once. Nested elements all hear the mouse, innermost first (`component_inside`).
  - In Edit Mode, hover (desktop) or tap (mobile) reveals 4 edge-snapped vector icon buttons: **Lock** (hard-protected in prompt + runtime), **Like** (keep & polish only), **Change** (inserts `@ui[surface:comp] ` into composer; bare ref lets agent decide), **Remove** (instant discard via `POST /api/ui/remove`).
  - Always inject `store_summarize_for_prompt` via `a2ui_system_prompt_with_state` and apply agent updates through `store_apply_with_curation` so agents make targeted edits and cannot drop locked/liked subtrees.
- **Autocomplete:** While suggestions are open, plain Enter and Tab take the selected item. Up and Down wrap, Escape dismisses. The web textarea owns focus, so route these keys through `flesh_completion_key` before submit. Keep Shift+Enter and Ctrl/Cmd+Enter unchanged. Test with `node scripts/test-completion.mjs <daemon> <web-root>`.
- **Phone / Mobile (`v.width() < 780.0f32`):**
  - Collapses sidebar into hamburger drawer, collapses multi-column A2UI `Grid`s to 1 column, wraps 3+ button `Row`s into 2-column grids, switches Settings to top tabs and Environments to List view, shows `+Queue` next to `Steer` when running, supports 1-finger touch-drag scrolling (`host.js`), `visualViewport` keyboard resize, and tap-to-inspect Edit Mode (no `Leave` clear on mobile).
  - An iPhone at 150 % interface size has only 213 to 287 points. What stands above the composer, and rows with a control beside their label, use the helpers in `pkg/ui/phone.blood` (`flesh_note` for text that wraps, `phone_narrow`, `phone_or_row`), so nothing overlaps and no text is cut without a way to read it. `node scripts/test-cards.mjs [surface.wasm]` checks this at 320 to 430 px, at 100 and 150 %.

---

## 6. Blood `pkg/ui` & `ui.web` gotchas

- **One line of text:** A `v.text_box(.Fill, .Hug)` paints one line but takes the height of the wrapped text. Use `flesh_cut_line` for one line and `flesh_wrapped_text` for several.
- **Composer placeholder:** The page finds the composer by its placeholder. A new one must match `isPromptLabel` in `md_editor.js`, or the input box disappears.
- **Tooltips:** The page draws them (`ui-web/tooltip.js`), because real text fields lie above everything Blood paints. Buttons still send `TooltipShow`. After a web build, `node scripts/test-tooltips.mjs [surface.wasm]` checks it.
- **Real elements over the canvas** (composer, other text fields, tooltips, feedback form, machines view, embeds, notifications) follow the interface size, or `test-web-engines.mjs` fails: never enlarge them with `scale()`, because the Linux app (WebKitGTK) stretches their picture and the text goes soft. Size them with `calc(... * var(--ui-scale, 1))` and place them with `surfaceStyle`, which snaps to device pixels.
- **Open pages after an update:** `ui-web/fresh.js` reloads an open page once after the daemon restarts with new files, but only when nothing is typed or half finished. State that a reload would lose belongs in `resume_point`.
- **Last event of a burst:** WebKit (the desktop app) keeps the last bytes of an event stream until more arrive, so `Nudged` (`apps/daemon/nudge.blood`) sends an empty `nudge` frame after each burst. Send every event through `http.SseHub`, which has that built in.
- **Text clipping:** `v.text(...)` hugs `OutlineText` width. Inside cards, columns, metrics, and rails, prefer `v.text_box(key, text, .Fill, .Hug, style)`. `apps/web/ui-web/render.js` also fits browser font metrics to `r.w`.
- **Inline Markdown widths:** The toolkit cannot measure browser fonts, so the page sends its real glyph widths (`textAdvances` in `render.js`, `md_text_width` in `markdown.blood`). Keep both character lists the same.
- **Icon-only buttons:** Never call `v.label(...)` inside `flesh_icon_button` — `v.label` paints visible body text! Use `v.describe(0u8, a11y_label)` for accessibility metadata instead.
- **`on_input` vs. `on_click`:** `v.on_click` goes *inside* the container block; `v.on_input` attaches to the **just-closed** node and must be called *immediately after* the container's closing `}`.
- **`on_key` vs. `key`:** Attach `v.on_key` immediately after `flesh_field(...)` to intercept `Tab` / `Up` / `Down` / `Escape` before toolkit focus traversal. Window-level `v.key` runs after field defaults.
- **External WASM redraws:** Mutating `WebSession.app.state` from JS exports (`flesh_apply_snapshot`, `flesh_apply_mesh_snapshot`, `flesh_add_attachment`) requires setting `sess.app.dirty = true` and calling `window.__fleshRedraw()` — `step_surface` calls `win.invalidate()` and steps `EV_TICK` to trigger `FrameKind.Full` (a same-size `EV.resize` does not re-run `draw`).
- **Canvas stroke cap:** `v.canvas_static` caps at 256 strokes and 128 triangles per canvas.
- **HTTP routing & security:** `http.RouterBuilder` only supports single-segment params (not `/{*file}`), and every `POST` route needs a matching `OPTIONS` CORS route. Keep `http.ClientFetchConfig { allow_http: true, allow_private_ips: true }` for LAN/Tailscale mesh peers, and use `MeshCrypto.Live` (OpenSSL), never unaudited `std.crypto`.
- **Headless WASM testing in Node:** `EV.resize` and pointer events use **1/16 px** coordinates (`px * 16`). Import wire constants (`EV`, `A11Y`, `RUN`, `STRIDE`, `ROLE`, `EDIT_OP`, `HEADER`, `HEADER_WORDS`) from `apps/web/ui-web/abi.js`. Import `scripts/quiet-exit.mjs` (`page.mjs` does it): without it Node sometimes hangs in `process.exit()`.

- Multi-row cards above the composer use `folding_card`. Folding is local to this window and preserves answers. Keep a waiting label on folded blocking requests and leave desktop workspace tabs visible.
