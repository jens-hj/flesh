#!/usr/bin/env sh
# FLESH One-Line Installer (macOS Apple Silicon & Linux x86_64)
# Usage:
#   curl -fsSL https://flesh.sh/install.sh | sh
#   curl -fsSL https://flesh.sh/install.sh | sh -s -- 'flesh-pair://v1/...'
#   curl -fsSL https://flesh.sh/install.sh | sh -s -- --yes
#   curl -fsSL https://flesh.sh/install.sh | sh -s -- --uninstall
#   FLESH_VERSION=0.1.2 curl -fsSL https://flesh.sh/install.sh | sh
set -eu

REPO="${FLESH_REPO:-jens-hj/flesh}"
FLESH_HOME="${FLESH_HOME:-$HOME/.flesh}"
BIN_DIR="${FLESH_BIN_DIR:-$HOME/.local/bin}"
PORT="${FLESH_PORT:-8787}"
PAIR_URI=""
SERVER_URL=""
NONINTERACTIVE="${FLESH_NONINTERACTIVE:-0}"
REQUESTED_ACTION=""

while [ "$#" -gt 0 ]; do
  case "$1" in
    flesh-pair://*)
      PAIR_URI="$1"
      shift
      ;;
    --server)
      SERVER_URL="${2:-}"
      shift 2
      ;;
    --version)
      FLESH_VERSION="${2:-}"
      shift 2
      ;;
    --port)
      PORT="${2:-8787}"
      shift 2
      ;;
    -y|--yes|--force)
      NONINTERACTIVE=1
      shift
      ;;
    --update)
      REQUESTED_ACTION="update"
      NONINTERACTIVE=1
      shift
      ;;
    --reinstall)
      REQUESTED_ACTION="reinstall"
      NONINTERACTIVE=1
      shift
      ;;
    --uninstall)
      REQUESTED_ACTION="uninstall"
      shift
      ;;
    *)
      shift
      ;;
  esac
done

say()  { printf '\033[1;37m==>\033[0m %s\n' "$*"; }
note() { printf '    \033[0;37m%s\033[0m\n' "$*"; }
warn() { printf '\033[1;33mwarn:\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31merror:\033[0m %s\n' "$*" >&2; exit 1; }

OS="$(uname -s)"
ARCH="$(uname -m)"

case "${OS}/${ARCH}" in
  Darwin/arm64)
    TARGET="macos-arm64"
    ;;
  Linux/x86_64)
    TARGET="linux-x86_64"
    ;;
  Darwin/x86_64)
    die "FLESH native macOS binaries require Apple Silicon (arm64). On Intel Macs, link as a zero-build Node peer: curl -fsSL https://<host>:8787/join.sh | sh -s -- 'flesh-pair://v1/...'"
    ;;
  *)
    die "Unsupported platform: ${OS}/${ARCH} (currently supported: macOS arm64, Linux x86_64)"
    ;;
esac

command -v curl >/dev/null 2>&1 || die "curl is required"
command -v tar >/dev/null 2>&1 || die "tar is required"

can_prompt() {
  [ "$NONINTERACTIVE" != "1" ] && [ -r /dev/tty ] && [ -w /dev/tty ]
}

prompt_tty() {
  # Usage: prompt_tty "Prompt text: " -> echoes answer to stdout
  _p="$1"
  _ans=""
  printf '%s' "$_p" >/dev/tty
  IFS= read -r _ans </dev/tty || _ans=""
  printf '%s' "$_ans"
}

run_uninstall() {
  say "Uninstalling FLESH..."
  if [ "$OS" = "Darwin" ]; then
    UID_NUM="$(id -u)"
    launchctl bootout "gui/${UID_NUM}/sh.flesh.daemon" >/dev/null 2>&1 || true
    rm -f "$HOME/Library/LaunchAgents/sh.flesh.daemon.plist"
    pkill -x flesh-desktop >/dev/null 2>&1 || true
    pkill -x flesh-daemon >/dev/null 2>&1 || true
    rm -rf "/Applications/FLESH.app" "$HOME/Applications/FLESH.app"
  else
    if command -v systemctl >/dev/null 2>&1; then
      systemctl --user disable --now flesh-daemon.service >/dev/null 2>&1 || true
      rm -f "${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/flesh-daemon.service"
      systemctl --user daemon-reload >/dev/null 2>&1 || true
    fi
    pkill -x flesh-daemon >/dev/null 2>&1 || true
    rm -f "$HOME/.local/share/applications/flesh.desktop"
    rm -f "$HOME/.local/share/icons/hicolor/scalable/apps/flesh.svg" \
          "$HOME/.local/share/icons/hicolor/512x512/apps/flesh.png"
    command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$HOME/.local/share/applications" >/dev/null 2>&1 || true
  fi
  rm -rf "$FLESH_HOME" "$HOME/.local/share/flesh"
  rm -f "$BIN_DIR/flesh" "$BIN_DIR/flesh-daemon" "$BIN_DIR/flesh-desktop"

  if [ -d "$HOME/.config/flesh" ] && can_prompt; then
    _wipe="$(prompt_tty "Also delete saved config, projects & Ed25519 mesh keys in ~/.config/flesh? [y/N]: ")"
    case "$_wipe" in
      y|Y|yes|YES)
        rm -rf "$HOME/.config/flesh" "$HOME/.cache/flesh"
        say "Removed ~/.config/flesh and ~/.cache/flesh."
        ;;
      *)
        note "Kept ~/.config/flesh (projects, settings, and Ed25519 keys preserved)."
        ;;
    esac
  else
    note "Kept ~/.config/flesh (projects, settings, and Ed25519 keys preserved)."
  fi
  say "FLESH uninstalled."
  exit 0
}

if [ "$REQUESTED_ACTION" = "uninstall" ]; then
  run_uninstall
fi

# ---------------------------------------------------------------------------
# Detect existing FLESH installation (full or partial) before downloading
# ---------------------------------------------------------------------------
EXISTING_FOUND=0
EXISTING_PARTIAL=0
EXISTING_VER=""
EXISTING_APP=""
EXISTING_CLI=0
EXISTING_DAEMON=0
EXISTING_SERVICE=0
EXISTING_DESKTOP_ENTRY=0
EXISTING_RUNNING=0
EXISTING_CONFIG=0

if [ -f "$FLESH_HOME/.version" ]; then
  EXISTING_VER="$(tr -d ' \r\n' < "$FLESH_HOME/.version" 2>/dev/null || true)"
  EXISTING_VER="${EXISTING_VER#v}"
fi

if [ -x "$BIN_DIR/flesh" ] || [ -L "$BIN_DIR/flesh" ]; then
  EXISTING_CLI=1
  EXISTING_FOUND=1
fi

if [ "$OS" = "Darwin" ]; then
  if [ -d "/Applications/FLESH.app" ]; then
    EXISTING_APP="/Applications/FLESH.app"
    EXISTING_FOUND=1
  elif [ -d "$HOME/Applications/FLESH.app" ]; then
    EXISTING_APP="$HOME/Applications/FLESH.app"
    EXISTING_FOUND=1
  fi
  if [ -n "$EXISTING_APP" ] && [ -z "$EXISTING_VER" ] && [ -f "$EXISTING_APP/Contents/Info.plist" ]; then
    EXISTING_VER="$(sed -n '/CFBundleShortVersionString/{n;s/.*<string>\(.*\)<\/string>.*/\1/p;}' "$EXISTING_APP/Contents/Info.plist" 2>/dev/null | head -n 1 || true)"
  fi
  if [ -n "$EXISTING_APP" ] && [ -x "$EXISTING_APP/Contents/MacOS/flesh-daemon" ]; then
    EXISTING_DAEMON=1
  fi
  if [ -f "$HOME/Library/LaunchAgents/sh.flesh.daemon.plist" ]; then
    EXISTING_SERVICE=1
    EXISTING_FOUND=1
  fi
  if [ "$EXISTING_FOUND" = "1" ] && { [ -z "$EXISTING_APP" ] || [ "$EXISTING_CLI" != "1" ] || [ "$EXISTING_SERVICE" != "1" ]; }; then
    EXISTING_PARTIAL=1
  fi
else
  if [ -x "$FLESH_HOME/bin/flesh-daemon" ]; then
    EXISTING_DAEMON=1
    EXISTING_FOUND=1
  fi
  if [ -f "$HOME/.local/share/applications/flesh.desktop" ]; then
    EXISTING_DESKTOP_ENTRY=1
    EXISTING_FOUND=1
  fi
  if [ -f "${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/flesh-daemon.service" ]; then
    EXISTING_SERVICE=1
    EXISTING_FOUND=1
  fi
  if [ "$EXISTING_FOUND" = "1" ] && { [ "$EXISTING_DAEMON" != "1" ] || [ "$EXISTING_CLI" != "1" ] || [ "$EXISTING_DESKTOP_ENTRY" != "1" ] || [ "$EXISTING_SERVICE" != "1" ]; }; then
    EXISTING_PARTIAL=1
  fi
fi

if curl -sf "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1; then
  EXISTING_RUNNING=1
fi
if [ -d "$HOME/.config/flesh" ]; then
  EXISTING_CONFIG=1
fi

# Resolve latest release version from GitHub Releases unless pinned via FLESH_VERSION
VER="${FLESH_VERSION:-}"
if [ -z "$VER" ]; then
  say "Resolving latest FLESH release from github.com/${REPO}..."
  TAG="$(curl -fsSL "https://api.github.com/repos/${REPO}/releases/latest" \
    | sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' \
    | head -n 1 || true)"
  [ -n "$TAG" ] || die "Could not determine latest release for ${REPO}. Check https://github.com/${REPO}/releases"
  VER="${TAG#v}"
fi
TAG="v${VER}"

# Fast-path: if pairing onto an already-installed, up-to-date, running FLESH daemon, join directly
if [ -n "$PAIR_URI" ] && [ -z "$REQUESTED_ACTION" ] && [ "$EXISTING_FOUND" = "1" ] && [ "$EXISTING_PARTIAL" = "0" ] && [ "$EXISTING_RUNNING" = "1" ] && [ -n "$EXISTING_VER" ] && [ "$EXISTING_VER" = "$VER" ]; then
  say "FLESH ${TAG} is already installed and running — joining mesh cluster..."
  if [ -s "$HOME/.config/flesh/mesh/owner.header" ] && curl -q -H "@$HOME/.config/flesh/mesh/owner.header" -sfX POST "http://127.0.0.1:${PORT}/api/mesh/join" \
    -H 'Content-Type: application/json' \
    -d "{\"uri\":\"${PAIR_URI}\"}" >/dev/null; then
    say "Linked cleanly into cluster!"
    exit 0
  fi
  warn "Direct join failed; continuing with installer repair..."
fi

# Report existing install and ask the user what they want to do
ACTION="install"
if [ "$EXISTING_FOUND" = "1" ]; then
  echo ""
  if [ "$EXISTING_PARTIAL" = "1" ]; then
    say "Partial FLESH installation detected:"
  elif [ -n "$EXISTING_VER" ] && [ "$EXISTING_VER" != "$VER" ]; then
    say "FLESH v${EXISTING_VER} is already installed (update available: v${EXISTING_VER} -> ${TAG}):"
  elif [ -n "$EXISTING_VER" ]; then
    say "FLESH v${EXISTING_VER} is already installed (matches target ${TAG}):"
  else
    say "Existing FLESH installation detected (target: ${TAG}):"
  fi

  if [ "$OS" = "Darwin" ]; then
    if [ -n "$EXISTING_APP" ]; then note "[present] App bundle:  ${EXISTING_APP}"; else note "[missing] App bundle:  /Applications/FLESH.app"; fi
    if [ "$EXISTING_CLI" = "1" ]; then note "[present] CLI:         ${BIN_DIR}/flesh"; else note "[missing] CLI:         ${BIN_DIR}/flesh"; fi
    if [ "$EXISTING_SERVICE" = "1" ]; then note "[present] LaunchAgent: ~/Library/LaunchAgents/sh.flesh.daemon.plist"; else note "[missing] LaunchAgent: ~/Library/LaunchAgents/sh.flesh.daemon.plist"; fi
  else
    if [ "$EXISTING_DAEMON" = "1" ]; then note "[present] Daemon bin:  ${FLESH_HOME}/bin/flesh-daemon"; else note "[missing] Daemon bin:  ${FLESH_HOME}/bin/flesh-daemon"; fi
    if [ "$EXISTING_CLI" = "1" ]; then note "[present] CLI:         ${BIN_DIR}/flesh"; else note "[missing] CLI:         ${BIN_DIR}/flesh"; fi
    if [ "$EXISTING_DESKTOP_ENTRY" = "1" ]; then note "[present] Launcher:    ~/.local/share/applications/flesh.desktop"; else note "[missing] Launcher:    ~/.local/share/applications/flesh.desktop"; fi
    if [ "$EXISTING_SERVICE" = "1" ]; then note "[present] Service:     ~/.config/systemd/user/flesh-daemon.service"; else note "[missing] Service:     ~/.config/systemd/user/flesh-daemon.service"; fi
  fi
  if [ "$EXISTING_RUNNING" = "1" ]; then note "[active]  Daemon:      http://127.0.0.1:${PORT} is currently running"; fi
  if [ "$EXISTING_CONFIG" = "1" ]; then note "[kept]    Config/mesh: ~/.config/flesh (preserved on update/reinstall)"; fi
  echo ""

  IS_UPDATE=0
  if [ -n "$EXISTING_VER" ] && [ "$EXISTING_VER" != "$VER" ]; then
    IS_UPDATE=1
  fi

  if [ -n "$REQUESTED_ACTION" ]; then
    ACTION="$REQUESTED_ACTION"
  elif can_prompt; then
    if [ "$IS_UPDATE" = "1" ]; then
      printf 'What would you like to do?\n' >/dev/tty
      printf '  1) Update FLESH v%s -> %s (Recommended, keeps config & mesh)\n' "$EXISTING_VER" "$TAG" >/dev/tty
      printf '  2) Clean reinstall %s (keeps config & mesh)\n' "$TAG" >/dev/tty
      printf '  3) Uninstall FLESH\n' >/dev/tty
      printf '  4) Cancel\n' >/dev/tty
      _choice="$(prompt_tty 'Choose [1-4] (default 1): ')"
      case "$_choice" in
        ""|1) ACTION="update" ;;
        2) ACTION="reinstall" ;;
        3) run_uninstall ;;
        4|q|Q) say "Cancelled — no changes made."; exit 0 ;;
        *) die "Invalid selection: $_choice" ;;
      esac
    else
      printf 'What would you like to do?\n' >/dev/tty
      if [ "$EXISTING_PARTIAL" = "1" ]; then
        printf '  1) Repair / complete installation with %s (Recommended, keeps config & mesh)\n' "$TAG" >/dev/tty
      else
        printf '  1) Reinstall %s (Recommended, keeps config & mesh)\n' "$TAG" >/dev/tty
      fi
      printf '  2) Uninstall FLESH\n' >/dev/tty
      printf '  3) Cancel\n' >/dev/tty
      _choice="$(prompt_tty 'Choose [1-3] (default 1): ')"
      case "$_choice" in
        ""|1) ACTION="reinstall" ;;
        2) run_uninstall ;;
        3|q|Q) say "Cancelled — no changes made."; exit 0 ;;
        *) die "Invalid selection: $_choice" ;;
      esac
    fi
    echo ""
  else
    if [ "$IS_UPDATE" = "1" ]; then
      ACTION="update"
      say "Non-interactive mode: updating FLESH v${EXISTING_VER} -> ${TAG}..."
    else
      ACTION="reinstall"
      say "Non-interactive mode: reinstalling / repairing FLESH ${TAG}..."
    fi
  fi
fi

ARCHIVE="flesh-${VER}-${TARGET}.tar.gz"
BASE_URL="https://github.com/${REPO}/releases/download/${TAG}"

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/flesh-install.XXXXXX")"
cleanup() { rm -rf "$TMP_DIR"; }
trap cleanup EXIT

say "Downloading FLESH ${TAG} (${TARGET})..."
curl -fsSL "${BASE_URL}/${ARCHIVE}" -o "${TMP_DIR}/${ARCHIVE}" \
  || die "Failed to download ${BASE_URL}/${ARCHIVE}"
curl -fsSL "${BASE_URL}/SHA256SUMS.txt" -o "${TMP_DIR}/SHA256SUMS.txt" \
  || die "Failed to download SHA256SUMS.txt"

say "Verifying SHA-256 checksum..."
(
  cd "$TMP_DIR"
  grep "  ${ARCHIVE}\$" SHA256SUMS.txt > check.sha256 || die "Checksum entry missing for ${ARCHIVE}"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum -c check.sha256 >/dev/null
  else
    shasum -a 256 -c check.sha256 >/dev/null
  fi
)

mkdir -p "$TMP_DIR/extract" "$BIN_DIR" "$FLESH_HOME/bin" "$HOME/.cache/flesh" "$HOME/.config/flesh"
tar -xzf "${TMP_DIR}/${ARCHIVE}" -C "$TMP_DIR/extract"

# Expose over Tailscale HTTPS :8787 BEFORE starting flesh-daemon so its first-boot
# endpoint probe discovers https://<host>.ts.net:8787 immediately.
TS_BIN="$(command -v tailscale 2>/dev/null || true)"
if [ -z "$TS_BIN" ] && [ -x "/Applications/Tailscale.app/Contents/MacOS/Tailscale" ]; then
  TS_BIN="/Applications/Tailscale.app/Contents/MacOS/Tailscale"
fi
if [ -n "$TS_BIN" ]; then
  "$TS_BIN" serve --bg --https="$PORT" "http://127.0.0.1:$PORT" >/dev/null 2>&1 || true
fi

if [ "$OS" = "Darwin" ]; then
  APP_DST="/Applications/FLESH.app"
  if [ ! -w "/Applications" ]; then
    mkdir -p "$HOME/Applications"
    APP_DST="$HOME/Applications/FLESH.app"
  fi
  if [ "$ACTION" = "update" ] || [ "$ACTION" = "reinstall" ]; then
    pkill -x flesh-desktop >/dev/null 2>&1 || true
  fi
  say "Installing native Metal GPU app to ${APP_DST}..."
  rm -rf "$APP_DST"
  mv "$TMP_DIR/extract/FLESH.app" "$APP_DST"
  # Remove quarantine attribute if present so ad-hoc signed app opens cleanly from Dock/Spotlight
  xattr -dr com.apple.quarantine "$APP_DST" >/dev/null 2>&1 || true

  install -m 755 "$TMP_DIR/extract/flesh" "$BIN_DIR/flesh"
  ln -sfn "$APP_DST/Contents/MacOS/flesh-daemon" "$BIN_DIR/flesh-daemon"
  ln -sfn "$APP_DST/Contents/MacOS/flesh-desktop" "$BIN_DIR/flesh-desktop"

  # Register persistent background macOS LaunchAgent for flesh-daemon
  PLIST_DIR="$HOME/Library/LaunchAgents"
  PLIST="$PLIST_DIR/sh.flesh.daemon.plist"
  mkdir -p "$PLIST_DIR"
  FULL_PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$HOME/.cargo/bin:$HOME/.bun/bin:$HOME/.npm-global/bin:$HOME/.blood/bin:/Applications/Tailscale.app/Contents/MacOS:/usr/bin:/bin:/usr/sbin:/sbin"
  cat >"$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>sh.flesh.daemon</string>
  <key>ProgramArguments</key>
  <array>
    <string>${APP_DST}/Contents/MacOS/flesh-daemon</string>
    <string>--port</string><string>${PORT}</string>
    <string>--web-root</string><string>${APP_DST}/Contents/Resources/web</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>${FULL_PATH}</string>
    <key>HOME</key><string>${HOME}</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${HOME}/.cache/flesh/daemon.log</string>
  <key>StandardErrorPath</key><string>${HOME}/.cache/flesh/daemon.log</string>
</dict>
</plist>
EOF
  UID_NUM="$(id -u)"
  launchctl bootout "gui/${UID_NUM}/sh.flesh.daemon" >/dev/null 2>&1 || true
  launchctl bootstrap "gui/${UID_NUM}" "$PLIST" >/dev/null 2>&1 || true
  say "Started macOS LaunchAgent (sh.flesh.daemon)"
else
  say "Installing FLESH binaries into ${FLESH_HOME} and ${BIN_DIR}..."
  rm -rf "$FLESH_HOME/web"
  cp -R "$TMP_DIR/extract/web" "$FLESH_HOME/web"
  cp "$TMP_DIR/extract/icon.svg" "$FLESH_HOME/icon.svg"
  install -m 755 "$TMP_DIR/extract/bin/flesh-daemon" "$FLESH_HOME/bin/flesh-daemon"
  install -m 755 "$TMP_DIR/extract/bin/flesh" "$BIN_DIR/flesh"
  ln -sfn "$FLESH_HOME/bin/flesh-daemon" "$BIN_DIR/flesh-daemon"

  if [ -x "$TMP_DIR/extract/bin/flesh-desktop" ]; then
    if "$TMP_DIR/extract/bin/flesh-desktop" --version >/dev/null 2>&1; then
      install -m 755 "$TMP_DIR/extract/bin/flesh-desktop" "$FLESH_HOME/bin/flesh-desktop"
      ln -sfn "$FLESH_HOME/bin/flesh-desktop" "$BIN_DIR/flesh-desktop"
    elif [ -x "$FLESH_HOME/bin/flesh-desktop" ] && "$FLESH_HOME/bin/flesh-desktop" --version >/dev/null 2>&1; then
      warn "Downloaded flesh-desktop requires system GTK4/WebKitGTK6 (missing here); keeping your existing working flesh-desktop."
      ln -sfn "$FLESH_HOME/bin/flesh-desktop" "$BIN_DIR/flesh-desktop"
    else
      warn "Downloaded flesh-desktop requires system GTK4/WebKitGTK6 (libgtk-4.so.1, libwebkitgtk-6.0.so.4); skipping desktop binary (flesh will launch via browser/PWA)."
    fi
  fi

  # Always install Linux XDG desktop entry + hicolor icons so launchers (Vicinae, Rofi, GNOME, KDE) find FLESH
  mkdir -p "$HOME/.local/share/applications" "$HOME/.local/share/icons/hicolor/scalable/apps" "$HOME/.local/share/icons/hicolor/512x512/apps"
  cp "$FLESH_HOME/icon.svg" "$HOME/.local/share/icons/hicolor/scalable/apps/flesh.svg"
  if [ -f "$FLESH_HOME/web/icons/icon-512.png" ]; then
    cp "$FLESH_HOME/web/icons/icon-512.png" "$HOME/.local/share/icons/hicolor/512x512/apps/flesh.png"
  fi
  cat >"$HOME/.local/share/applications/flesh.desktop" <<EOF
[Desktop Entry]
Name=FLESH
GenericName=Agent Orchestrator
Comment=Dynamic Multi-Device Agent Orchestrator
Exec=${BIN_DIR}/flesh %u
Icon=${FLESH_HOME}/icon.svg
Terminal=false
Type=Application
Categories=Development;Utility;
Keywords=ai;agent;orchestrator;claude;codex;flesh;
MimeType=x-scheme-handler/flesh-pair;
StartupWMClass=flesh-desktop
EOF
  command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$HOME/.local/share/applications" >/dev/null 2>&1 || true

  if command -v systemctl >/dev/null 2>&1; then
    UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
    mkdir -p "$UNIT_DIR"
    USER_NAME="$(id -un 2>/dev/null || basename "$HOME")"
    SVC_PATH="${HOME}/.local/bin:${HOME}/.cargo/bin:${HOME}/.bun/bin:${HOME}/.nix-profile/bin:/etc/profiles/per-user/${USER_NAME}/bin:/run/current-system/sw/bin:/nix/var/nix/profiles/default/bin:/usr/local/bin:/usr/bin:/bin"
    cat >"$UNIT_DIR/flesh-daemon.service" <<EOF
[Unit]
Description=FLESH Dynamic Agent Orchestrator Daemon
After=network-online.target

[Service]
Type=simple
Environment=HOME=${HOME}
Environment=PATH=${SVC_PATH}
ExecStart=${FLESH_HOME}/bin/flesh-daemon --port ${PORT} --web-root ${FLESH_HOME}/web
Restart=on-failure
RestartSec=1

[Install]
WantedBy=default.target
EOF
    systemctl --user daemon-reload >/dev/null 2>&1 || true
    systemctl --user enable flesh-daemon.service >/dev/null 2>&1 || true
    systemctl --user restart flesh-daemon.service >/dev/null 2>&1 || true
    say "Started Linux systemd user service (flesh-daemon.service)"
  fi
fi

# Record installed version for future update/reinstall detection
printf '%s\n' "$VER" > "$FLESH_HOME/.version"

# Save remote server preference if requested
if [ -n "$SERVER_URL" ]; then
  printf '{"server_url":"%s"}\n' "$SERVER_URL" > "$HOME/.config/flesh/desktop.json"
fi

# Wait for local daemon health and owner.header before attempting mesh join
i=0
while [ "$i" -lt 60 ]; do
  if curl -sf "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1 \
     && [ -s "$HOME/.config/flesh/mesh/owner.header" ]; then
    break
  fi
  sleep 0.25
  i=$((i + 1))
done

# Auto-join existing FLESH Ed25519 mesh cluster if pairing URI was passed
if [ -n "$PAIR_URI" ]; then
  say "Joining FLESH Ed25519 mesh cluster..."
  if [ -s "$HOME/.config/flesh/mesh/owner.header" ] && curl -q -H "@$HOME/.config/flesh/mesh/owner.header" -sfX POST "http://127.0.0.1:${PORT}/api/mesh/join" \
    -H 'Content-Type: application/json' \
    -d "{\"uri\":\"${PAIR_URI}\"}" >/dev/null; then
    say "Linked cleanly into cluster!"
  else
    warn "Mesh join deferred — run: flesh join '${PAIR_URI}'"
  fi
fi

# Ensure ~/.local/bin is mentioned if not on PATH
case ":${PATH}:" in
  *":${BIN_DIR}:"*) PATH_NOTE="" ;;
  *) PATH_NOTE="Add to PATH: export PATH=\"${BIN_DIR}:\$PATH\"" ;;
esac

echo ""
case "$ACTION" in
  update)    say "FLESH updated to ${TAG}!" ;;
  reinstall) say "FLESH ${TAG} reinstalled!" ;;
  *)         say "FLESH ${TAG} installed!" ;;
esac
if [ "$OS" = "Darwin" ]; then
  echo "  App:      ${APP_DST}  (open from Spotlight, Dock, or run 'flesh')"
else
  echo "  Launch:   flesh  (or open FLESH from your app launcher)"
fi
echo "  Daemon:   http://127.0.0.1:${PORT}"
echo "  Pair:     flesh invite  |  flesh join 'flesh-pair://v1/...'"
if [ -n "$PATH_NOTE" ]; then
  echo "  Note:     ${PATH_NOTE}"
fi
