#!/usr/bin/env sh
# FLESH <30s Zero-Account Machine Onboarder (macOS & Linux)
# Usage: curl -fsSL https://<host>:8787/join.sh | sh -s -- 'flesh-pair://v1/...'
set -eu

PAIR_URI="${1:-}"
PORT="${FLESH_PORT:-8787}"
NODE_DIR="$HOME/.flesh-node"

if [ -z "$PAIR_URI" ]; then
  echo "Usage: curl -fsSL https://flesh.sh/install.sh | sh -s -- 'flesh-pair://v1/...'" >&2
  exit 2
fi

# Prefer the zero-dependency native FLESH binary on supported platforms (no Node.js needed).
OS_NAME="$(uname -s)"
ARCH_NAME="$(uname -m)"
if [ "${FLESH_FORCE_NODE:-0}" != "1" ]; then
  case "${OS_NAME}/${ARCH_NAME}" in
    Darwin/arm64|Linux/x86_64)
      echo "==> Installing native FLESH (${OS_NAME}/${ARCH_NAME}, zero Node.js required)..."
      exec sh -c 'curl -fsSL https://flesh.sh/install.sh | sh -s -- --yes "$1"' _ "$PAIR_URI"
      ;;
  esac
fi

# Extract host base URL from flesh-pair://v1/<host:port>/<fp>/<token>
BODY="${PAIR_URI#flesh-pair://v1/}"
HP="${BODY%%/*}"
case "$HP" in
  https+*) HOST_URL="https://${HP#https+}" ;;
  *)       HOST_URL="http://${HP}" ;;
esac

# Fallback for architectures without a prebuilt native binary (e.g. Intel Mac / ARM Linux):
# requires Node.js 18+ to run the wire-compatible flesh-node.mjs shim.
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$HOME/.cargo/bin:$HOME/.bun/bin:$HOME/.npm-global/bin:/Applications/Tailscale.app/Contents/MacOS:$PATH"
NODE_BIN="$(command -v node 2>/dev/null || true)"
if [ -z "$NODE_BIN" ]; then
  echo "ERROR: No native FLESH binary for ${OS_NAME}/${ARCH_NAME} yet; the fallback peer shim requires Node.js 18+." >&2
  exit 1
fi

# Validate the bare origin before fetching any executable from the invite.
"$NODE_BIN" -e '
  const ep = process.argv[1];
  const m = /^https?:\/\/([a-z0-9.-]{1,253})(?::([1-9]\d{0,4}))?$/i.exec(ep);
  if (!m || /[\s\x00-\x1f\x7f]/.test(ep) || Number(m[2]) > 65535 ||
      !m[1].split(".").every(l => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(l)) ||
      new URL(ep).hostname !== m[1].toLowerCase()) process.exit(1);
' "$HOST_URL" || { echo "Invalid FLESH host" >&2; exit 2; }

echo "==> Installing FLESH mesh node into $NODE_DIR..."
mkdir -p "$NODE_DIR"
curl -q -fsS --max-redirs 0 "$HOST_URL/node/flesh-node.mjs" -o "$NODE_DIR/flesh-node.mjs"
curl -q -fsS --max-redirs 0 "$HOST_URL/leave.sh" -o "$NODE_DIR/leave.sh"
chmod +x "$NODE_DIR/flesh-node.mjs" "$NODE_DIR/leave.sh"

# Detect best reachable endpoint (Tailscale HTTPS serve > Tailscale IPv4 > LAN IPv4)
ENDPOINT=""
BIND="127.0.0.1"
TS_BIN="$(command -v tailscale 2>/dev/null || true)"
if [ -z "$TS_BIN" ] && [ -x "/Applications/Tailscale.app/Contents/MacOS/Tailscale" ]; then
  TS_BIN="/Applications/Tailscale.app/Contents/MacOS/Tailscale"
fi

if [ -n "$TS_BIN" ]; then
  TS_DNS="$("$TS_BIN" status --json 2>/dev/null | "$NODE_BIN" -e '
    try {
      const s = JSON.parse(require("fs").readFileSync(0, "utf8"));
      const d = (s.Self && s.Self.DNSName ? s.Self.DNSName : "").replace(/\.$/, "");
      if (d) process.stdout.write(d);
    } catch {}
  ' || true)"
  if [ -n "$TS_DNS" ]; then
    if "$TS_BIN" serve --bg --https="$PORT" "http://127.0.0.1:$PORT" >/dev/null 2>&1; then
      ENDPOINT="https://${TS_DNS}:${PORT}"
      BIND="127.0.0.1"
    else
      TS_IP="$("$TS_BIN" ip -4 2>/dev/null | head -n 1 || true)"
      if [ -n "$TS_IP" ]; then
        ENDPOINT="http://${TS_IP}:${PORT}"
        BIND="0.0.0.0"
      fi
    fi
  fi
fi

echo "==> Pairing with $HOST_URL..."
if [ -n "$ENDPOINT" ]; then
  "$NODE_BIN" "$NODE_DIR/flesh-node.mjs" --port "$PORT" --bind "$BIND" --endpoint "$ENDPOINT" --pair "$PAIR_URI" --once
else
  "$NODE_BIN" "$NODE_DIR/flesh-node.mjs" --port "$PORT" --bind "0.0.0.0" --pair "$PAIR_URI" --once
fi

# Install persistent background daemon (macOS LaunchAgent or Linux systemd --user)
OS_NAME="$(uname -s)"
if [ "$OS_NAME" = "Darwin" ]; then
  PLIST_DIR="$HOME/Library/LaunchAgents"
  PLIST="$PLIST_DIR/io.flesh.node.plist"
  mkdir -p "$PLIST_DIR"
  cat >"$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>io.flesh.node</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE_BIN</string>
    <string>$NODE_DIR/flesh-node.mjs</string>
    <string>--port</string><string>$PORT</string>
    <string>--bind</string><string>$BIND</string>
$(if [ -n "$ENDPOINT" ]; then printf '    <string>--endpoint</string><string>%s</string>\n' "$ENDPOINT"; fi)
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>$PATH</string>
    <key>HOME</key><string>$HOME</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$NODE_DIR/node.log</string>
  <key>StandardErrorPath</key><string>$NODE_DIR/node.log</string>
</dict>
</plist>
EOF
  UID_NUM="$(id -u)"
  launchctl bootout "gui/$UID_NUM/io.flesh.node" >/dev/null 2>&1 || true
  launchctl bootstrap "gui/$UID_NUM" "$PLIST"
  echo "==> Started macOS LaunchAgent (io.flesh.node)"
else
  UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
  UNIT="$UNIT_DIR/flesh-node.service"
  mkdir -p "$UNIT_DIR"
  EP_FLAG=""
  if [ -n "$ENDPOINT" ]; then EP_FLAG="--endpoint $ENDPOINT"; fi
  cat >"$UNIT" <<EOF
[Unit]
Description=FLESH Mesh Peer Node
After=network-online.target

[Service]
Type=simple
Environment=HOME=$HOME
Environment=PATH=$PATH
ExecStart=$NODE_BIN $NODE_DIR/flesh-node.mjs --port $PORT --bind $BIND $EP_FLAG
Restart=on-failure
RestartSec=1

[Install]
WantedBy=default.target
EOF
  systemctl --user daemon-reload
  systemctl --user enable --now flesh-node.service
  echo "==> Started Linux systemd user service (flesh-node.service)"
fi

# Verify local health
sleep 0.6
if curl -sf "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1; then
  echo ""
  echo "FLESH node is ONLINE and linked to the cluster!"
  echo "  Open UI:  $HOST_URL"
  echo "  Offboard: sh $NODE_DIR/leave.sh"
else
  echo "WARNING: node started; check logs at $NODE_DIR/node.log" >&2
fi
