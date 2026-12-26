#!/usr/bin/env sh
# FLESH <5s Clean Machine Offboarder (macOS & Linux)
# Usage: sh ~/.flesh-node/leave.sh  OR  curl -fsSL https://<host>:8787/leave.sh | sh
set -eu

PORT="${FLESH_PORT:-8787}"
NODE_DIR="$HOME/.flesh-node"
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:/Applications/Tailscale.app/Contents/MacOS:$PATH"
NODE_BIN="$(command -v node 2>/dev/null || true)"

# 1. Notify all linked peers over HMAC-SHA256 so they remove this machine cleanly
if [ -n "$NODE_BIN" ] && [ -f "$NODE_DIR/flesh-node.mjs" ]; then
  "$NODE_BIN" "$NODE_DIR/flesh-node.mjs" --leave || true
fi

# 2. Stop & remove background daemon
OS_NAME="$(uname -s)"
if [ "$OS_NAME" = "Darwin" ]; then
  UID_NUM="$(id -u)"
  launchctl bootout "gui/$UID_NUM/io.flesh.node" >/dev/null 2>&1 || true
  rm -f "$HOME/Library/LaunchAgents/io.flesh.node.plist"
else
  systemctl --user disable --now flesh-node.service >/dev/null 2>&1 || true
  rm -f "${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/flesh-node.service"
  systemctl --user daemon-reload >/dev/null 2>&1 || true
fi

# 3. Tear down Tailscale serve rule for FLESH port (if present)
TS_BIN="$(command -v tailscale 2>/dev/null || true)"
if [ -z "$TS_BIN" ] && [ -x "/Applications/Tailscale.app/Contents/MacOS/Tailscale" ]; then
  TS_BIN="/Applications/Tailscale.app/Contents/MacOS/Tailscale"
fi
if [ -n "$TS_BIN" ]; then
  "$TS_BIN" serve --https="$PORT" off >/dev/null 2>&1 || true
fi

# 4. Remove local node files & peer links (keeps user's settings.json intact)
rm -rf "$NODE_DIR" "$HOME/.config/flesh/mesh/peers.json" "$HOME/.config/flesh/mesh/node-meta.json"

echo "FLESH node cleanly offboarded and removed from cluster."
