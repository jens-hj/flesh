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

FLESH only listens on your own machine (`127.0.0.1:8787`). To reach it from elsewhere it uses [Tailscale](https://tailscale.com), a private network between your devices. If Tailscale is installed, the installer sets this up with `tailscale serve`; the address is visible only inside your own Tailscale network.

1. Install Tailscale on the computer and on the phone, with the same account.
2. Run `flesh status` on the computer. It shows an address that ends in `.ts.net:8787`.
3. Open that address on the phone and paste the owner key.

If you installed Tailscale after FLESH, run this once and then `flesh daemon restart`:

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

Pair over the `https://` address from Tailscale. FLESH starts agents on another machine only over a secure connection. Checking the key's fingerprint does not encrypt a plain `http://` connection.

### Access levels

Each direction has its own level. To raise it, use **Environments & Fleet** on the machine that is being accessed. The levels are **Blocked**, **Read-only**, **Supervised**, **Auto-accept edits**, **Auto** and **Full access**. Changing settings, using a shell or OpenCode, managing agents and scheduling work all need **Full access**.

Lowering a link below **Full access**, or removing the machine, stops its agents and everything they started. Their schedules, waiting messages and turns in the main chat are cancelled too, except turns that were joined with a message of your own. FLESH cannot undo what an agent already did, or stop something it started outside FLESH.

### Machines without a native build

An Intel Mac or a Linux machine with an ARM processor can join as a small Node.js program (Node 18 or newer). Run this there, with the address of your first machine:

```sh
curl -fsSL https://<hostname>:8787/join.sh | sh -s -- 'flesh-pair://v1/...'
```

## AI tools and modes

FLESH starts the tools you installed and uses the account you are signed in to there. How much an agent may do is set in the model list under the message box:

| Mode | What an agent may do |
|---|---|
| **Plan** | Read and propose. This is how FLESH starts |
| **Supervised** | Work, but ask you first. Codex only reads in this mode |
| **Accept edits** | Change files in the project |
| **Auto** | Decide more by itself, within the limits its tool sets |
| **Full access** | Everything you can do on this computer, without asking |

Each tool applies the mode with its own means, so the exact limits differ. Only **Claude Code**, **Codex** and **Antigravity** can be held to a mode. All others run with **Full access** only: OpenCode, Pi, Amp, Roo Code, Aider, Cursor, Gemini CLI, Kiro, Goose, GitHub Copilot, Factory Droid, fx, Cline, Qwen Code, Mistral Vibe, Auggie, and any tool you add that speaks the [Agent Client Protocol](https://agentclientprotocol.com).

An agent never gets more access than the one that started it.

## Scripts and other tools

Local programs can use the HTTP interface and the MCP endpoint (`POST /mcp`) with the owner key:

```sh
curl -q -H "@$HOME/.config/flesh/mesh/owner.header" http://127.0.0.1:8787/api/workspace
```

Requests without it get `401`, apart from `/api/health`. Only requests from the interface with `X-Flesh-Proxy: 1` follow the machine that is selected there. The full contract is in [`apps/daemon/PHASE_1B.md`](../apps/daemon/PHASE_1B.md).
