#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${FLESH_PORT:-8787}"
PROJECT_PATH="${FLESH_PROJECT:-$ROOT}"
UNIT_NAME="flesh-daemon.service"
UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
UNIT_FILE="$UNIT_DIR/$UNIT_NAME"

detect_ts_url() {
  if command -v tailscale >/dev/null 2>&1; then
    local dns
    dns="$(tailscale status --json 2>/dev/null | node -e '
      try {
        const s = JSON.parse(require("fs").readFileSync(0, "utf8"));
        const d = (s.Self && s.Self.DNSName ? s.Self.DNSName : "").replace(/\.$/, "");
        if (d) process.stdout.write(d);
      } catch {}
    ' || true)"
    if [[ -n "$dns" ]]; then
      echo "https://${dns}:${PORT}"
      return 0
    fi
  fi
  echo "http://127.0.0.1:${PORT}"
}

ensure_tailscale_serve() {
  if command -v tailscale >/dev/null 2>&1; then
    tailscale serve --bg --https="${PORT}" "http://127.0.0.1:${PORT}" >/dev/null 2>&1 || true
  fi
}

install_unit() {
  local ep
  ep="$(detect_ts_url)"
  mkdir -p "$UNIT_DIR"
  cat >"$UNIT_FILE" <<EOF
[Unit]
Description=Flesh Dynamic A2UI Agent Orchestrator Daemon
After=network-online.target

[Service]
Type=simple
WorkingDirectory=$ROOT
Environment=HOME=$HOME
Environment=PATH=$PATH:$HOME/.opencode/bin
ExecStart=$ROOT/flesh-daemon --port $PORT --web-root $ROOT/apps/web --endpoint $ep $PROJECT_PATH
Restart=on-failure
RestartSec=1
TimeoutStopSec=30

[Install]
WantedBy=default.target
EOF
  systemctl --user daemon-reload
  systemctl --user enable "$UNIT_NAME" >/dev/null 2>&1 || true
}

stop_daemon() {
  systemctl --user stop "$UNIT_NAME" 2>/dev/null || true
  pkill -f "flesh-daemon.*--port ${PORT}" 2>/dev/null || true
  sleep 0.15
}

start_daemon() {
  local ep
  ep="$(detect_ts_url)"
  ensure_tailscale_serve
  install_unit
  pkill -f "flesh-daemon.*--port ${PORT}" 2>/dev/null || true
  systemctl --user restart "$UNIT_NAME"
  for _ in $(seq 1 150); do
    if curl -sf "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1; then
      echo "flesh-daemon online (systemd user service: $UNIT_NAME)"
      echo "  Local:     http://127.0.0.1:${PORT}"
      echo "  Tailscale: ${ep}"
      return 0
    fi
    sleep 0.1
  done
  echo "ERROR: flesh-daemon failed to come up on port ${PORT}; recent logs:" >&2
  journalctl --user -u "$UNIT_NAME" -n 30 --no-pager >&2 || true
  return 1
}

build_all() {
  cd "$ROOT"
  nix run --override-input nixpkgs nixpkgs .#fhs -- -c \
    "blood check && blood build flesh.daemon.main -o ./flesh-daemon.next && blood build flesh.web --emit cdylib --target wasm32-unknown-unknown -o apps/web/surface.wasm.next"
  mv -f "$ROOT/apps/web/surface.wasm.next" "$ROOT/apps/web/surface.wasm"
  mv -f "$ROOT/flesh-daemon.next" "$ROOT/flesh-daemon"
}

build_ui() {
  cd "$ROOT"
  nix run --override-input nixpkgs nixpkgs .#fhs -- -c \
    "blood check && blood build flesh.web --emit cdylib --target wasm32-unknown-unknown -o apps/web/surface.wasm.next"
  mv -f "$ROOT/apps/web/surface.wasm.next" "$ROOT/apps/web/surface.wasm"
  echo "Updated apps/web/surface.wasm live (zero downtime; refresh browser)."
}

build_desktop() {
  [[ "$(uname -s)" == Linux ]] || { echo "ERROR: desktop builds the Linux app only" >&2; exit 1; }
  local home="${FLESH_HOME:-$HOME/.flesh}" bin="$ROOT/apps/linux-shell/target/release/flesh-desktop"
  cd "$ROOT"
  CARGO_TARGET_DIR="$ROOT/apps/linux-shell/target" nix develop .#linux-shell -c \
    cargo build --release --locked --manifest-path apps/linux-shell/Cargo.toml
  # The app links to the Nix store: register its libraries so garbage collection keeps them.
  local roots="$home/desktop-libs" libs
  mapfile -t libs < <({ ldd "$bin"; cat "$bin"; } | grep -aoE '/nix/store/[a-z0-9]{32}-[A-Za-z0-9+._?=-]+' | sort -u)
  mkdir -p "$home/bin" "$roots"
  find "$roots" -maxdepth 1 -type l -name 'lib*' -delete
  [[ ${#libs[@]} -eq 0 ]] || nix-store --realise "${libs[@]}" --add-root "$roots/lib" >/dev/null
  # A rename also works while the app is running.
  install -m755 "$bin" "$home/bin/flesh-desktop.next"
  mv -f "$home/bin/flesh-desktop.next" "$home/bin/flesh-desktop"
  echo "Updated $home/bin/flesh-desktop (close and reopen the FLESH window)."
}

cmd="${1:-status}"
case "$cmd" in
  start|restart)
    start_daemon
    ;;
  stop)
    stop_daemon
    echo "flesh-daemon stopped"
    ;;
  ui)
    build_ui
    ;;
  desktop)
    build_desktop
    ;;
  deploy|update|rebuild)
    build_all
    start_daemon
    ;;
  logs)
    journalctl --user -u "$UNIT_NAME" -n 50 --no-pager
    ;;
  status)
    systemctl --user status "$UNIT_NAME" --no-pager | head -n 12 || true
    curl -sf "http://127.0.0.1:${PORT}/api/health" && echo "" || true
    tailscale serve status 2>&1 | grep -A2 "${PORT}" || true
    ;;
  *)
    echo "Usage: $0 {start|stop|restart|ui|desktop|deploy|logs|status}" >&2
    exit 2
    ;;
esac
