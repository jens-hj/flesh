# FLESH on Linux

## What it needs

- An `x86_64` system. Releases are built on Ubuntu 24.04.
- `curl`, `tar`, `git` and `openssl`. Without `openssl` FLESH does not start and reports `Could not load private owner credential or mesh identity`.
- For the desktop window: GTK 4 and WebKitGTK 6.0. On Ubuntu 24.04:

```sh
sudo apt install libgtk-4-1 libwebkitgtk-6.0-4 xdg-utils
```

Without them the installer leaves the window out, and `flesh` opens in your browser instead.

With systemd, FLESH runs as the user service `flesh-daemon.service` and starts when you log in. Without systemd the installer starts it directly, and `flesh daemon start` starts it again after a reboot.

## The window

The window is a [small Rust program](../apps/linux-shell) that shows the same interface as the browser. The macOS and Windows apps are drawn by Blood directly. On Linux that does not build yet, because Blood v0.0.23 rejects inline assembly in `ui_linux.h`. Each release tries it first and falls back to this window.

Build it from the repository root, outside the Blood shell, and run it against a FLESH that is already running:

```sh
nix develop .#linux-shell -c cargo build --release --locked --manifest-path apps/linux-shell/Cargo.toml
apps/linux-shell/target/release/flesh-desktop
```

| Setting | What it does |
|---|---|
| `--server URL` | Uses another server and saves it in `~/.config/flesh/desktop.json` |
| `FLESH_SERVER_URL` | Uses another server this time only |
| `FLESH_DEVTOOLS=1` | Turns on the WebKit developer tools |
