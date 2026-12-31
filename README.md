<h1 align="center">
  <a href="https://flesh.sh"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/flesh-dark.svg">
    <img src="assets/readme/flesh-light.svg" alt="FLESH" width="260">
  </picture></a>
</h1>

<p align="center">
  <b>FLESH is one app for all the coding agents you use.</b><br>
  Claude Code, Codex, Gemini and others work side by side on your projects,
  on your own computers, and build the screen you follow them on.
</p>

```sh
curl -fsSL https://flesh.sh/install.sh | sh
```

<p align="center">
  <a href="#install">Windows and requirements</a> ·
  <a href="#your-first-agent">First agent</a> ·
  <a href="#what-works-where">What works where</a> ·
  <a href="#before-you-let-agents-loose">Safety</a> ·
  <a href="#more">Docs</a>
</p>

<p align="center">
  <a href="assets/readme/film-still-dark.webp"><picture>
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="assets/readme/film-still-dark.webp">
    <source media="(prefers-reduced-motion: reduce)" srcset="assets/readme/film-still-light.webp">
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/film-dark.webp">
    <img src="assets/readme/film-light.webp" width="800" alt="Film, 14 seconds: someone asks for a tide chart in one message. Three more agents appear under the project in the sidebar, a chart appears in the workspace, and the agents report that the chart fits a phone and that 14 tests pass. The review is still running at the end.">
  </picture></a>
</p>

## Install

The line at the top is for macOS (Apple Silicon) and Linux (x86_64). On Windows 10 and 11, run this in PowerShell:

```powershell
irm https://flesh.sh/install.ps1 | iex
```

To see first what it would do, on macOS or Linux:

```sh
curl -fsSL https://flesh.sh/install.sh | sh -s -- --dry-run
```

You get the app, the `flesh` command and a small program that starts when you log in and works in the background. The installer checks the download. It needs no administrator rights and no FLESH account. On Linux, `openssl` and `git` must be there ([details](docs/linux.md)).

If macOS or Linux does not find `flesh` afterwards, `~/.local/bin` is missing from your `PATH`. The installer prints the line that adds it. Put that in your shell's profile and open a new terminal.

## Your first agent

1. **Have an AI tool ready.** FLESH uses the tools and accounts you already have. Install at least one, such as [Claude Code](https://code.claude.com/docs), [Codex](https://github.com/openai/codex) or [Antigravity](https://antigravity.google), and sign in to it in a terminal.
2. **Open FLESH** from your apps, or run `flesh`. If it opens in a browser, it asks once for your key: paste the contents of `~/.config/flesh/mesh/owner.header`.
3. **Add a project first.** Press **+** beside the project search and enter a folder or the address of a Git repository. **Import** finds projects you already have in other tools.
4. **Pick a tool and model** in the list at the bottom right of the message box.
5. **Say what you want** and press Enter.

FLESH starts in **Plan** mode: Claude Code, Codex and Antigravity then read and propose, and do not change your project. [Other tools](#what-works-where) cannot be held to that. To let agents change your project, open the same list, switch **Plan** to **Default** and choose **Full access** beside it. First read [what that means](#before-you-let-agents-loose).

In v0.3.4 the modes in between do not work as they should yet: some agents can do less than the mode says, others more ([details](docs/access.md#in-v034)).

While an agent works, Enter sends it a correction right away. Ctrl+Enter (⌘+Enter on a Mac) lets the message wait its turn.

## What you get

### Agents that work together

Ask one agent, and it can bring in others, also from another maker. Each has its own chat. You can read along, correct any of them, or stop them.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/agents-dark.webp">
  <img src="assets/readme/agents-light.webp" alt="The app with three agents, tests, phone and review, listed under the project tidewater. On the right is the chat in which they were started, in the middle the workspace with a tide chart and what Codex, Claude and Gemini are doing.">
</picture>

### A workspace that fits the project

The middle of the window belongs to the project. Agents put there what helps right now: a chart, test results, a button for the command you keep typing. You decide what stays. Press the pen, and lock a part, like it, have it changed or remove it.

### Several computers as one

Pair your machines, and agents on one can start work on another. You see all of them in one place.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/machines-dark.webp">
  <img src="assets/readme/machines-light.webp" alt="Two machines, studio and attic, with their processor, memory and disk use. Lines lead from Claude Code, Antigravity and Codex to the agents that run on each machine.">
</picture>

### The same app on your phone

Open FLESH in the phone's browser, over your own [Tailscale](https://tailscale.com) network. [How to set it up](docs/access.md#your-phone-or-another-browser)

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/phone-work-dark.webp">
    <img src="assets/readme/phone-work-light.webp" width="44%" alt="FLESH on a phone: the workspace with the tide chart, and the message box below it.">
  </picture>
  &nbsp;
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/phone-agents-dark.webp">
    <img src="assets/readme/phone-agents-light.webp" width="44%" alt="FLESH on a phone: the list of projects, with four agents at work under tidewater.">
  </picture>
</p>

### Your limits at a glance

What is left of your Claude and Codex plans, and whether it will last. The small bone shows how much would be left at an even pace.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/usage-dark.webp">
  <img src="assets/readme/usage-light.webp" alt="Usage: Claude Code has 66 percent of its session and 42 percent of its week left, both on pace. Codex has 29 percent of its session left and is above pace.">
</picture>

### And also

- Schedules, and goals that an agent keeps working towards
- Questions and approvals from agents, collected in one place
- Files, pictures and quotes in messages; `$skills` and `/commands`
- Changes, files and a terminal beside the chat
- Pull requests and their checks, through GitHub's `gh` command
- Dark and light, and a calm **Business** style without the blood

<sub>The pictures show the real app, v0.3.4, with a made-up project, made-up machines and made-up figures. Small stand-ins play the AI tools, so they answer faster than real ones.</sub>

## What works where

| | App | Good to know |
|---|---|---|
| **macOS**, Apple Silicon | native window | Not notarised by Apple. The installer clears the warning for you |
| **Windows** 10 and 11, x86_64 | native window | No queue for heavy builds |
| **Linux**, x86_64 | window with GTK 4 and WebKitGTK 6.0 | Without these two it opens in your browser |
| **Phone, tablet, browser** | web page, can go on the home screen | Needs one of the systems above |
| **Intel Mac, Linux on ARM** | no app | Can only [appear in the list of machines](docs/access.md#machines-without-a-native-build). Agents cannot run there |

**AI tools:** Claude Code, Codex and Antigravity can be held to a mode. OpenCode, Cursor, Gemini CLI, GitHub Copilot, Goose, Amp, Aider and [others](docs/access.md#ai-tools-and-modes) cannot. Treat those as if they had **Full access**.

## Before you let agents loose

**Agents run commands as you.** With Full access they can change or delete whatever you can. The other modes limit them, but how well depends on the AI tool ([details](docs/access.md#ai-tools-and-modes)). FLESH is not a sealed box, so keep your work in Git, with a copy somewhere else.

**A paired machine starts with Full access, in both directions.** It can then run agents here and read your projects and chats. Pair only your own, and [lower it](docs/access.md#access-levels) if you want less. Even with **Read-only** it still sees your workspace and what your agents work on.

**What stays:** chats, settings and keys are on your computer. FLESH answers only there and asks for your key. If you use Tailscale, the macOS and Linux installer also opens FLESH to your Tailscale network, without asking ([how to close it](docs/access.md#your-phone-or-another-browser)).

**What leaves:**
- The AI tools send your messages and code to their makers, as they do without FLESH.
- Machines you pair get the projects, files and messages for the work you send there.
- FLESH asks GitHub for new versions and about pull requests it watches for you, and loads a public list of AI tools when you open that page. Updating and removing load the installer from flesh.sh.
- **Send feedback** opens a public issue under your GitHub name, only when you send it.
- FLESH sends no usage data to its makers.

## Commands

```sh
flesh                  # open the app
flesh .                # open it with this folder as the project
flesh status           # is it running, and at which address
flesh invite           # an invite for another machine, valid once, for 5 minutes
flesh join '<invite>'  # accept it there
flesh daemon logs      # follow the log
flesh update           # install the newest version
flesh uninstall        # remove FLESH and attachments, keep projects and settings
```

The commands are the same in PowerShell and Command Prompt. Add `--dry-run` to see what a command would do.

## More

- **Using it:** [access, phone and pairing](docs/access.md) · [updating and removing](docs/updating.md) · [Linux](docs/linux.md) · [memory for heavy builds](docs/build-queue.md)
- **Looking inside:** [architecture](docs/architecture.md) · [building FLESH](docs/developing.md). It is written in [Blood](https://blood-lang.org).
- **Something wrong?** Use **Send feedback** in the app, or [open an issue](https://github.com/jens-hj/flesh/issues).
