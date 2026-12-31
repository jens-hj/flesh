# Access and pairing

How FLESH decides who may use it, and how to add a phone, a browser or another machine.

## The owner key

On its first start FLESH writes a private key file, `~/.config/flesh/mesh/owner.header` (on Windows `%USERPROFILE%\.config\flesh\mesh\owner.header`). Whoever has it controls FLESH on that machine, so treat it like a password. On macOS and Linux only your user can read it.

- The desktop app and the `flesh` command read it by themselves on port 8787.
- A browser or phone asks for it once, under **Connect to FLESH**. Paste the contents of the file. Tick **Remember on this device** only on a device you trust, because the browser then keeps the key for that address.
- Never send it as an invite. Invites are something else, see [below](#pair-another-machine).

To get a new key, stop FLESH, remove the file and start FLESH again:

```sh
flesh daemon stop
rm ~/.config/flesh/mesh/owner.header
flesh daemon start
```

## Your phone or another browser

FLESH only listens on your own machine (`127.0.0.1:8787`). To reach it from elsewhere it uses [Tailscale](https://tailscale.com), a private network between your devices.

If Tailscale is installed, the macOS and Linux installer opens FLESH to it without asking, with `tailscale serve`. Every update does so again. Whoever can reach your computer through Tailscale then sees the page that asks for the key. To close it:

```sh
tailscale serve --https=8787 off
```

Tailscale needs HTTPS certificates for this. Once you switch them on there, the names of the machines that use one [are public](https://tailscale.com/kb/1153/enabling-https). Rename a machine first if its name says too much.

1. Install Tailscale on the computer and on the phone, with the same account.
2. Run `flesh status` on the computer. It shows an address that ends in `.ts.net:8787`.
3. Open that address on the phone and paste the owner key.

On Windows, if you installed Tailscale after FLESH, or if no such address is shown, run this once and then `flesh daemon restart`:

```sh
tailscale serve --bg --https=8787 http://127.0.0.1:8787
```

You can add the page to the home screen. It then opens like an app.

## The desktop app on another server

Copy that server's `owner.header` to `~/.config/flesh/owners/<hostname>:8787.header` on your machine, readable only by you (`chmod 600`). Then open it with its exact address:

```sh
flesh --server https://<hostname>:8787
```

## Pair another machine

Pairing lets agents on one machine work on another. It needs no FLESH account.

```sh
flesh invite                       # on the first machine: prints an invite, valid once, for 5 minutes
flesh join 'flesh-pair://v1/...'   # on the second machine
```

**Environments & Fleet** in the app does the same. On a new Mac or Linux machine, install and pair in one step:

```sh
curl -fsSL https://flesh.sh/install.sh | sh -s -- 'flesh-pair://v1/...'
```

> [!IMPORTANT]
> A new pair has **Full access** in both directions: agents on either machine can run commands on the other. Pair only machines you own, and lower the access under **Environments & Fleet** if you want less.

Pair over the `https://` address from Tailscale. FLESH starts agents on another machine only over a secure connection. An `http://` connection is not encrypted, even if you compared the fingerprint.

### Access levels

Each direction has its own level. To raise it, use **Environments & Fleet** on the machine that is being accessed. Changing settings, using a shell or OpenCode, managing agents and scheduling work all need **Full access**.

What the other machine can see and do on yours:

- **Blocked:** no access.
- **Read-only:** see your workspace, your projects and where they are, your agents with their tasks, results and open questions, your schedules, goals, notifications, settings and usage, the names of your chats, and text you have typed but not sent. It does not get the chats themselves, but it does get passages you quoted in messages to agents.
- **Supervised:** also read the files and changes of your projects and the files attached to messages, and send messages. The agents that answer only read and propose, but they know the chat and can show parts of it in the workspace.
- **Auto-accept edits** and **Auto:** the same, with agents at most in the mode of that name.
- **Full access:** everything, also read your chats.

Lowering a link below **Full access**, or removing the machine, stops its agents and everything they started. Their schedules, waiting messages and turns in the main chat are cancelled too, except turns that also hold a message of yours. FLESH cannot undo what an agent already did, or stop something it started outside FLESH.

### Machines without a native build

An Intel Mac or a Linux machine with an ARM processor can join as a small Node.js program (Node 18 or newer). It appears in the list of machines and shares settings. Agents cannot run there. Without Tailscale it answers on every network that machine is connected to. Run this there, with the address of your first machine:

```sh
curl -fsSL https://<hostname>:8787/join.sh | sh -s -- 'flesh-pair://v1/...'
```

## AI tools and modes

FLESH starts the tools you installed and uses the account you are signed in to there. How much an agent may do is set in the model list under the message box:

| Mode | What an agent may do |
|---|---|
| **Plan** | Read and propose. This is how FLESH starts |
| **Supervised** | Ask before it acts, if the AI tool can ask |
| **Accept edits** | Change files in its working folder |
| **Auto** | Decide more by itself, within the limits its tool sets |
| **Full access** | Everything you can do on this computer, without asking |

Each tool applies the mode with its own means, so the exact limits differ. Only **Claude Code**, **Codex** and **Antigravity** can be held to a mode. The others cannot:

- OpenCode, Pi, Amp, Roo Code and Aider start with **Full access** only.
- Cursor, Gemini CLI, Kiro, Goose, GitHub Copilot, Factory Droid, fx, Cline, Qwen Code, Mistral Vibe, Auggie, and any tool you add that speaks the [Agent Client Protocol](https://agentclientprotocol.com) also start below **Full access** when you write to them in a chat. FLESH can only answer what they ask. What they do without asking, it cannot stop. As agents of another agent they need **Full access**.

An agent never gets more access than the one that started it.

### In v0.3.4

The modes below **Full access** do not work as they should yet:

- **Plan:** once you have changed the mode, tools with the Agent Client Protocol also start in **Plan**, and can change files there.
- **Working folder:** the agent of a chat starts in `~/.flesh/projects/<name>`, so in **Accept edits** and **Auto** Codex cannot change a project that lies elsewhere. Agents it starts work in your project folder itself, unless they get their own working copy, and can change files there in these modes.
- **Supervised:** Codex only reads. Claude Code cannot ask you. What it would have to ask about is refused, also in **Accept edits**.
- **Auto:** FLESH says yes to everything that tools with the Agent Client Protocol ask, except Antigravity.

If you do not want to give **Full access**, set your project folder as **Custom root override**, under **Advanced** in the project's settings. The agent of the chat then starts there too, and **Accept edits** covers its files. FLESH also makes a folder `worktrees` in it.

## Scripts and other tools

Local programs can use the HTTP interface and the MCP endpoint (`POST /mcp`) with the owner key:

```sh
curl -q -H "@$HOME/.config/flesh/mesh/owner.header" http://127.0.0.1:8787/api/workspace
```

Requests without it get `401`, apart from `/api/health`, pairing with an invite and the files of the page itself. Only requests from the interface with `X-Flesh-Proxy: 1` follow the machine that is selected there. The full contract is in [`apps/daemon/PHASE_1B.md`](../apps/daemon/PHASE_1B.md).
