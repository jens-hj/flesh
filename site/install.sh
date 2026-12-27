#!/usr/bin/env sh
# FLESH One-Line Installer (macOS Apple Silicon & Linux x86_64)
# Usage:
#   curl -fsSL https://flesh.sh/install.sh | sh
#   curl -fsSL https://flesh.sh/install.sh | sh -s -- 'flesh-pair://v1/...'
#   curl -fsSL https://flesh.sh/install.sh | sh -s -- --yes
#   curl -fsSL https://flesh.sh/install.sh | sh -s -- --uninstall          # keeps projects & settings
#   curl -fsSL https://flesh.sh/install.sh | sh -s -- --uninstall --purge  # removes everything
#   curl -fsSL https://flesh.sh/install.sh | sh -s -- --dry-run            # shows the plan, changes nothing
# Options:
#   -n, --dry-run   Print every action this run would take, then stop. Works with install, --update,
#                   --reinstall, --uninstall, --purge, and a flesh-pair:// URI. Nothing is downloaded,
#                   written, stopped, or removed. FLESH_DRY_RUN=1 does the same.
# Uninstall options:
#   --uninstall     Remove the app: services, Tailscale Serve rule, binaries, launchers, and cache.
#                   Keeps user data: ~/.flesh/projects and ~/.config/flesh (settings, mesh keys).
#   --purge         Also remove all user data, leaving nothing behind (alias: --complete).
#   --yes           Do not ask. Required for --purge when there is no terminal to ask on.
#   --keep-config   Accepted for compatibility; keeping user data is the default.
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
KEEP_CONFIG=0
PURGE=0
UNKNOWN_ARG=""
PORT_SET=0
DRY_RUN=0
if [ "${FLESH_DRY_RUN:-0}" = "1" ]; then DRY_RUN=1; fi
[ -z "${FLESH_PORT:-}" ] || PORT_SET=1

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
      PORT_SET=1
      shift 2
      ;;
    -n|--dry-run)
      DRY_RUN=1
      shift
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
    --purge|--complete)
      REQUESTED_ACTION="uninstall"
      PURGE=1
      shift
      ;;
    --keep-config)
      KEEP_CONFIG=1
      shift
      ;;
    *)
      UNKNOWN_ARG="$1"
      shift
      ;;
  esac
done

# >>> FLESH terminal identity (keep identical in scripts/flesh and site/install.sh)
# Colour and animation appear only on a terminal, and never with NO_COLOR or TERM=dumb.
NO_GORE=0
case "${FLESH_NO_GORE:-}" in
  1|true|yes) NO_GORE=1 ;;
  0|false|no) ;;
  *)
    if grep -Eq '"no_gore"[[:space:]]*:[[:space:]]*true' "$HOME/.config/flesh/settings.json" 2>/dev/null; then
      NO_GORE=1
    fi
    ;;
esac

UTF8=0
case "${LC_ALL:-${LC_CTYPE:-${LANG:-}}}" in
  *[Uu][Tt][Ff]*) UTF8=1 ;;
  "") if [ "$(uname -s)" = "Darwin" ]; then UTF8=1; fi ;;
esac

COLOR=0
if [ -z "${NO_COLOR:-}" ] && [ "${TERM:-dumb}" != "dumb" ]; then
  case "${COLORTERM:-}:${TERM}" in
    truecolor:*|24bit:*|*:*-direct) COLOR=2 ;;
    *) COLOR=1 ;;
  esac
fi

# Usage: tone <38|48> <r;g;b> <256-colour index>
tone() {
  if [ "$COLOR" = "2" ]; then printf '\033[%s;2;%sm' "$1" "$2"; else printf '\033[%s;5;%sm' "$1" "$3"; fi
}

if [ "$NO_GORE" = "1" ]; then
  T_HOT="96;165;250 75"; T_BLOOD="59;130;246 69"; T_VEIN="29;78;216 26"; T_CLOT="23;37;84 17"; T_PALE="191;219;254 153"
else
  T_HOT="224;58;82 197"; T_BLOOD="196;44;68 161"; T_VEIN="142;20;40 88"; T_CLOT="90;13;24 52"; T_PALE="214;145;155 174"
fi
# Bone is unreadable on a light terminal, so use dried ink there.
case "${COLORFGBG:-}" in
  *";7"|*";15") T_BONE="42;32;30 235"; T_ASH="110;98;94 242" ;;
  *)            T_BONE="239;232;223 254"; T_ASH="154;142;138 245" ;;
esac

C_HOT=""; C_BLOOD=""; C_VEIN=""; C_CLOT=""; C_PALE=""; C_BONE=""; C_ASH=""; C_OK=""; C_BOLD=""; C_0=""; B_VEIN=""; C_ONRED=""
E_HOT=""; E_WARN=""; E_0=""
ANIM=0
TTY_OUT=0
if [ -t 1 ]; then TTY_OUT=1; fi
# shellcheck disable=SC2086
if [ "$COLOR" != "0" ] && [ "$TTY_OUT" = "1" ]; then
  C_HOT="$(tone 38 $T_HOT)"; C_BLOOD="$(tone 38 $T_BLOOD)"; C_VEIN="$(tone 38 $T_VEIN)"; C_CLOT="$(tone 38 $T_CLOT)"
  C_PALE="$(tone 38 $T_PALE)"; C_BONE="$(tone 38 $T_BONE)"; C_ASH="$(tone 38 $T_ASH)"; C_OK="$(tone 38 "92;184;138" 72)"
  B_VEIN="$(tone 48 $T_VEIN)"; C_ONRED="$(tone 38 "239;232;223" 254)"
  C_BOLD="$(printf '\033[1m')"; C_0="$(printf '\033[0m')"
  ANIM=1
fi
# shellcheck disable=SC2086
if [ "$COLOR" != "0" ] && [ -t 2 ]; then
  E_HOT="$(tone 38 $T_HOT)"; E_WARN="$(tone 38 "214;158;80" 179)"; E_0="$(printf '\033[0m')"
fi

if [ "$UTF8" = "1" ]; then
  G_STEP="◆"; G_OK="✓"; G_SUB="▸"; G_ERR="✕"; G_KEEP="◇"
else
  G_STEP="*"; G_OK="+"; G_SUB=">"; G_ERR="x"; G_KEEP="-"
fi

# Usage: gore <visceral wording> <plain wording>
gore() { if [ "$NO_GORE" = "1" ]; then printf '%s' "$2"; else printf '%s' "$1"; fi; }

step()   { printf '%s%s%s %s\n' "$C_HOT" "$G_STEP" "$C_0" "$*"; }
good()   { printf '%s%s%s %s\n' "$C_OK" "$G_OK" "$C_0" "$*"; }
detail() { printf '  %s%s %s%s\n' "$C_ASH" "$G_SUB" "$*" "$C_0"; }
warn()   { spin_stop; printf '%swarn:%s %s\n' "$E_WARN" "$E_0" "$*" >&2; }
die()    { spin_stop; printf '%s%s error:%s %s\n' "$E_HOT" "$G_ERR" "$E_0" "$*" >&2; exit 1; }

# Usage: pill <NAME>. Prints a coloured [NAME].
pill() {
  case "$1" in
    ONLINE|DONE)     _c="${C_BOLD}${C_OK}" ;;
    OFFLINE|KEPT|SKIPPED) _c="$C_ASH" ;;
    DRY-RUN|PURGE)   _c="${C_BOLD}${B_VEIN}${C_ONRED}" ;;
    REMOVE|REMOVED|MISSING) _c="${C_BOLD}${C_HOT}" ;;
    RUN)             _c="$C_PALE" ;;
    *)               _c="${C_BOLD}${C_BONE}" ;;
  esac
  printf '%s[%s]%s' "$_c" "$1" "$C_0"
}

# Usage: item <PILL> <text>. One line of a plan or a removal report.
item() {
  _name="$1"
  shift
  case "$_name" in KEPT|SKIPPED) _mark="${C_ASH}${G_KEEP}" ;; *) _mark="${C_HOT}${G_SUB}" ;; esac
  _gap="$(printf '%*s' "$((10 - ${#_name}))" "")"
  printf '  %s%s %s%s%s\n' "$_mark" "$C_0" "$(pill "$_name")" "$_gap" "$*"
}

# Usage: more <text>. Explains the item above it, in line with its text.
more() { printf '                %s%s%s\n' "$C_ASH" "$*" "$C_0"; }

# Bayer-dithered divider that bleeds out from arterial to ash.
dither() {
  if [ "$UTF8" = "1" ]; then
    printf '%s· ░ %s▒ ▓ %s▓ ▓ ▓ ▓ ▓ %s▓ ▒ ▓ ▓ ▒ ▓ %s▒ ▒ ░ ▒ ▒ ░ %s░ · ░ ░ · ░ %s· · ░ · · ·%s\n' \
      "$C_VEIN" "$C_BLOOD" "$C_HOT" "$C_BLOOD" "$C_VEIN" "$C_CLOT" "$C_ASH" "$C_0"
  else
    printf '%s. : %s= # %s# # # # # %s# = # # = # %s= = : = = : %s: . : : . : %s. . : . . .%s\n' \
      "$C_VEIN" "$C_BLOOD" "$C_HOT" "$C_BLOOD" "$C_VEIN" "$C_CLOT" "$C_ASH" "$C_0"
  fi
}

# Usage: banner <tagline> <detail>. Emblem and wordmark on a terminal, one plain line in a pipe.
banner() {
  if [ "$TTY_OUT" = "1" ] && [ "$UTF8" = "1" ]; then
    printf '\n'
    printf '   %s⣰⣆%s\n' "$C_BONE" "$C_0"
    printf '  %s⣠⣿⣿⣄%s     %s█▀▀ █   █▀▀ █▀▀ █ █%s\n' "$C_PALE" "$C_0" "${C_BOLD}${C_BONE}" "$C_0"
    printf ' %s⢸⡟⣿⣿⣿⡇%s    %s█▀  █   █▀  ▀▀█ █▀█%s   %s\n' "$C_HOT" "$C_0" "${C_BOLD}${C_BONE}" "$C_0" "$1"
    printf ' %s⠘⢿⣾⣿⡿⠃%s    %s▀   ▀▀▀ ▀▀▀ ▀▀▀ ▀ ▀%s   %s%s%s\n' "$C_VEIN" "$C_0" "${C_BOLD}${C_BONE}" "$C_0" "$C_ASH" "$2" "$C_0"
    printf '\n'
  else
    printf '%sFLESH%s  %s (%s)\n' "${C_BOLD}${C_BONE}" "$C_0" "$1" "$2"
  fi
  dither
}

# Usage: spin_start <message> [file] [expected bytes]. With a file it draws a filling bar.
# Prints a plain step line when there is no terminal to animate on.
SPIN_PID=""
spin_start() {
  spin_stop
  if [ "$ANIM" != "1" ]; then
    step "$1..."
    return 0
  fi
  printf '\033[?25l'
  (
    trap 'exit 0' INT TERM
    if [ "$UTF8" = "1" ]; then
      _frames="⠋ ⠙ ⠹ ⠸ ⠼ ⠴ ⠦ ⠧ ⠇ ⠏"; _full="▓"; _edge="▒"; _void="·"
    else
      _frames="| / - \\"; _full="#"; _edge="="; _void="."
    fi
    # Stop if the script itself was killed.
    while kill -0 "$$" 2>/dev/null; do
      for _f in $_frames; do
        _bar=""
        if [ -n "${2:-}" ] && [ "${3:-0}" -gt 0 ]; then
          _have=0
          if [ -f "$2" ]; then _have="$(wc -c < "$2" 2>/dev/null | tr -d ' ')"; fi
          _pct=$((${_have:-0} * 100 / $3))
          if [ "$_pct" -gt 100 ]; then _pct=100; fi
          _n=0
          _bar="  $C_HOT"
          while [ "$_n" -lt 24 ]; do
            if [ "$_n" -lt "$((_pct * 24 / 100))" ]; then _bar="${_bar}${_full}"
            elif [ "$_n" -eq "$((_pct * 24 / 100))" ]; then _bar="${_bar}${C_VEIN}${_edge}${C_ASH}"
            else _bar="${_bar}${_void}"; fi
            _n=$((_n + 1))
          done
          _bar="${_bar}${C_0} ${_pct}%"
        fi
        printf '\r\033[K%s%s%s %s%s' "$C_HOT" "$_f" "$C_0" "$1" "$_bar"
        sleep 0.09 2>/dev/null || sleep 1
      done
    done
  ) &
  SPIN_PID=$!
}
spin_stop() {
  [ -n "$SPIN_PID" ] || return 0
  kill "$SPIN_PID" 2>/dev/null || true
  wait "$SPIN_PID" 2>/dev/null || true
  SPIN_PID=""
  printf '\r\033[K\033[?25h'
}

TMP_PATH=""
on_exit() {
  spin_stop
  if [ -n "$TMP_PATH" ]; then rm -rf "$TMP_PATH"; fi
}
trap on_exit EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

dry_header() {
  printf '%s %s\n' "$(pill DRY-RUN)" "Plan for: ${C_BOLD}$1${C_0}"
  detail "Preview only. Nothing is downloaded, written, stopped, or removed."
}
dry_footer() {
  printf '%s %s\n' "$(pill DRY-RUN)" "$(gore 'No blood spilled: nothing was changed.' 'Nothing was changed.') Run again without --dry-run to do it."
}
# Usage: pair_target <flesh-pair://v1/host:port/fingerprint/token>. Prints host:port, never the token.
pair_target() {
  _t="${1#flesh-pair://v1/}"
  printf '%s' "${_t%%/*}"
}
pair_redacted() {
  _t="${1#flesh-pair://v1/}"
  case "$_t" in
    */*/*) _r="${_t#*/}"; printf 'flesh-pair://v1/%s/%s/<token hidden>' "${_t%%/*}" "${_r%%/*}" ;;
    *) printf 'flesh-pair://v1/%s' "${_t%%/*}" ;;
  esac
}
# <<< FLESH terminal identity

say()  { step "$*"; }
note() { detail "$*"; }
is_dry() { [ "$DRY_RUN" = "1" ]; }
would()  { item RUN "$*"; }

OS="$(uname -s)"
ARCH="$(uname -m)"

can_prompt() {
  [ "$NONINTERACTIVE" != "1" ] && [ "$DRY_RUN" != "1" ] && ( : </dev/tty >/dev/tty ) 2>/dev/null
}

prompt_tty() {
  # Usage: prompt_tty "Prompt text: " -> echoes answer to stdout
  _p="$1"
  _ans=""
  printf '%s%s%s %s' "$C_HOT" "$G_SUB" "$C_0" "$_p" >/dev/tty
  IFS= read -r _ans </dev/tty || _ans=""
  printf '%s' "$_ans"
}

# Usage: menu_item <number> <title> <explanation>
menu_item() {
  printf '  %s%s%s  %s%s%s  %s%s%s\n' "${C_BOLD}${C_HOT}" "$1" "$C_0" "${C_BOLD}${C_BONE}" "$2" "$C_0" "$C_ASH" "$3" "$C_0" >/dev/tty
}

# ---------------------------------------------------------------------------
# Uninstall: removes every artifact FLESH (or the legacy Node peer) creates
# ---------------------------------------------------------------------------
REMOVED_COUNT=0
FAILED_COUNT=0
PLANNED=""

removed() { REMOVED_COUNT=$((REMOVED_COUNT + 1)); item REMOVED "$*"; }
# Dry-run counterpart of removed().
planned() { REMOVED_COUNT=$((REMOVED_COUNT + 1)); item REMOVE "$*"; }
failed()  { FAILED_COUNT=$((FAILED_COUNT + 1)); warn "could not remove $*"; }

# True only for an absolute path that is neither /, $HOME, nor a parent of $HOME.
is_safe_target() {
  _t="$(printf '%s' "$1" | tr -s /)"
  case "$_t" in
    */./*|*/../*|*/.|*/..) return 1 ;;
    /?*) ;;
    *) return 1 ;;
  esac
  case "$HOME/" in
    "${_t%/}/"*) return 1 ;;
  esac
  return 0
}

# Usage: remove_path <label> <path>. Silent when the path does not exist.
remove_path() {
  if [ ! -e "$2" ] && [ ! -L "$2" ]; then return 0; fi
  if ! is_safe_target "$2"; then
    failed "$1: refusing unsafe path '$2'"
    return 0
  fi
  if is_dry; then
    # A real run finds each path gone the second time, so list it once.
    case "$PLANNED" in *"|$2|"*) return 0 ;; esac
    PLANNED="${PLANNED}|$2|"
    planned "$1: $2"
    return 0
  fi
  rm -rf "$2" 2>/dev/null || true
  if [ -e "$2" ] || [ -L "$2" ]; then failed "$1: $2"; else removed "$1: $2"; fi
}

# Usage: run_bounded <seconds> <command...>. macOS has no timeout(1).
run_bounded() {
  _secs="$1"
  shift
  "$@" </dev/null &
  _pid=$!
  ( sleep "$_secs"; kill "$_pid" ) >/dev/null 2>&1 &
  _watch=$!
  _rc=0
  wait "$_pid" 2>/dev/null || _rc=$?
  kill "$_watch" >/dev/null 2>&1 || true
  wait "$_watch" 2>/dev/null || true
  return "$_rc"
}

# Waits for exit so a daemon that is shutting down cannot write its config back after removal.
stop_process() {
  if is_dry; then
    _pids="$(pgrep -u "$UID_NUM" -x "$1" 2>/dev/null | tr '\n' ' ' || true)"
    if [ -n "$_pids" ]; then planned "process: $1 (pid ${_pids% })"; fi
    return 0
  fi
  pkill -u "$UID_NUM" -x "$1" >/dev/null 2>&1 || return 0
  _i=0
  while pgrep -u "$UID_NUM" -x "$1" >/dev/null 2>&1; do
    _i=$((_i + 1))
    if [ "$_i" -eq 25 ]; then pkill -9 -u "$UID_NUM" -x "$1" >/dev/null 2>&1 || true; fi
    if [ "$_i" -ge 40 ]; then failed "process $1 (still running)"; return 0; fi
    sleep 0.2
  done
  removed "process: $1"
}

add_port() {
  case " $PORTS " in *" $1 "*) ;; *) PORTS="${PORTS:+$PORTS }$1" ;; esac
}

run_uninstall() {
  while [ "${HOME%/}" != "$HOME" ]; do HOME="${HOME%/}"; done
  case "$HOME" in
    /?*) ;;
    *) die "Refusing to uninstall: \$HOME is empty, relative, or /" ;;
  esac
  [ -z "$UNKNOWN_ARG" ] || die "Unknown uninstall option: ${UNKNOWN_ARG} (nothing was removed)"
  [ "$KEEP_CONFIG" != "1" ] || [ "$PURGE" != "1" ] || die "Use only one of --keep-config and --purge"
  case "$PORT" in ""|*[!0-9]*) die "Invalid port: $PORT" ;; esac

  FLESH_HOME="${FLESH_HOME%/}"
  if [ "$FLESH_HOME" != "$HOME/.flesh" ]; then
    is_safe_target "$FLESH_HOME" || die "Refusing to uninstall: unsafe FLESH_HOME '${FLESH_HOME:-/}'"
    # FLESH_HOME is user-supplied, so prove it is a FLESH install before deleting from it.
    if [ -e "$FLESH_HOME" ] && [ ! -f "$FLESH_HOME/.version" ] && [ ! -f "$FLESH_HOME/bin/flesh-daemon" ]; then
      die "Refusing to delete '$FLESH_HOME': it does not look like a FLESH install"
    fi
  fi

  # The daemon always keeps projects under ~/.flesh, even when FLESH_HOME points elsewhere.
  DATA_HOME="$HOME/.flesh"
  PROJECTS_DIR="$DATA_HOME/projects"
  CONFIG_DIR="$HOME/.config/flesh"
  CACHE_DIR="$HOME/.cache/flesh"
  UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
  AGENT_DIR="$HOME/Library/LaunchAgents"
  UID_NUM="$(id -u)"
  cd "$HOME" 2>/dev/null || cd /

  if is_dry; then
    perform_uninstall
    exit 0
  fi

  # Ask what to do, unless the command line already said.
  if can_prompt && [ "$PURGE" != "1" ]; then
    if [ "$KEEP_CONFIG" = "1" ]; then
      _answer="$(prompt_tty "Uninstall FLESH? Projects and settings are kept. [Y/n]: ")"
      case "$_answer" in
        ""|y|Y|yes|YES|Yes) ;;
        *) say "Cancelled — no changes made."; exit 0 ;;
      esac
    else
      banner "$(gore 'Cut FLESH out of this machine' 'Uninstall FLESH')" "nothing is removed until you choose"
      while :; do
        printf '\n' >/dev/tty
        menu_item 1 "Uninstall" "keeps ~/.flesh/projects and ~/.config/flesh"
        menu_item 2 "Purge everything" "also deletes projects, settings, mesh keys"
        menu_item 3 "Dry-run preview" "lists every item, removes nothing"
        menu_item 4 "Cancel" ""
        _choice="$(prompt_tty 'Choose [1-4] (default 1): ')"
        case "$_choice" in
          ""|1) break ;;
          2) PURGE=1; break ;;
          3) ( DRY_RUN=1; perform_uninstall ) || true ;;
          4|q|Q) say "Cancelled — no changes made."; exit 0 ;;
          *) die "Invalid selection: $_choice (nothing was removed)" ;;
        esac
      done
    fi
  fi

  if [ "$PURGE" = "1" ]; then
    warn_dirty_worktrees
    if can_prompt; then
      warn "~/.flesh/projects and ~/.config/flesh (projects, worktrees, settings, mesh keys) will be permanently deleted."
      _answer="$(prompt_tty "Permanently delete FLESH and all of its data? [y/N]: ")"
      case "$_answer" in
        y|Y|yes|YES|Yes) ;;
        *) say "Cancelled — no changes made."; exit 0 ;;
      esac
    elif [ "$NONINTERACTIVE" != "1" ]; then
      die "--purge permanently deletes ~/.flesh/projects and ~/.config/flesh; add --yes to confirm (nothing was removed)"
    fi
  fi

  perform_uninstall
  exit 0
}

# Commits made in agent worktrees stay in the source repository; uncommitted edits do not.
warn_dirty_worktrees() {
  command -v git >/dev/null 2>&1 || return 0
  for _wt in "$PROJECTS_DIR"/*/worktrees/*; do
    [ -e "$_wt/.git" ] || continue
    if [ -n "$(GIT_OPTIONAL_LOCKS=0 git -C "$_wt" status --porcelain 2>/dev/null | head -n 1)" ]; then
      warn "agent worktree has uncommitted changes: $_wt"
    fi
  done
}

# Removes everything, or with DRY_RUN=1 walks the same checklist and only reports it.
perform_uninstall() {
  if is_dry; then
    if [ "$PURGE" = "1" ]; then
      dry_header "uninstall FLESH and purge all data"
      warn_dirty_worktrees
    else
      dry_header "uninstall FLESH, keep projects and settings"
    fi
  else
    dither
    if [ "$PURGE" = "1" ]; then
      say "$(gore 'Flaying FLESH to the bone (purge)...' 'Uninstalling FLESH and all of its data...')"
    else
      say "$(gore 'Cutting FLESH out of this machine...' 'Uninstalling FLESH...')"
    fi
  fi

  # The installed services know which port was used, unless the caller named one.
  PORTS=""
  if [ "$PORT_SET" = "1" ]; then
    add_port "$PORT"
  else
    for _svc in "$AGENT_DIR/sh.flesh.daemon.plist" "$AGENT_DIR/io.flesh.node.plist" \
                "$UNIT_DIR/flesh-daemon.service" "$UNIT_DIR/flesh-node.service"; do
      [ -f "$_svc" ] || continue
      _p="$(sed -n 's/.*--port[ <>/a-z]*\([0-9][0-9]*\).*/\1/p' "$_svc" 2>/dev/null | head -n 1)"
      [ -z "$_p" ] || add_port "$_p"
    done
    [ -n "$PORTS" ] || add_port "$PORT"
  fi

  # Tell linked peers this machine is leaving while its keys still exist (legacy Node peer only).
  if [ "$PURGE" = "1" ] && [ -f "$HOME/.flesh-node/flesh-node.mjs" ]; then
    _node="$(PATH="/opt/homebrew/bin:/usr/local/bin:$PATH" command -v node 2>/dev/null || true)"
    if [ -n "$_node" ]; then
      if is_dry; then
        would "node $HOME/.flesh-node/flesh-node.mjs --leave (tell linked peers this machine is leaving)"
      else
        run_bounded 8 "$_node" "$HOME/.flesh-node/flesh-node.mjs" --leave >/dev/null 2>&1 || true
      fi
    fi
  fi

  # Services first, so nothing restarts the processes stopped below.
  if [ "$OS" = "Darwin" ]; then
    for _label in sh.flesh.daemon io.flesh.node; do
      if ! is_dry; then
        launchctl bootout "gui/${UID_NUM}/${_label}" >/dev/null 2>&1 || true
      elif [ -f "$AGENT_DIR/${_label}.plist" ]; then
        would "launchctl bootout gui/${UID_NUM}/${_label}"
      fi
      remove_path "LaunchAgent" "$AGENT_DIR/${_label}.plist"
    done
  else
    for _unit in flesh-daemon.service flesh-node.service; do
      if command -v systemctl >/dev/null 2>&1; then
        if ! is_dry; then
          systemctl --user disable --now "$_unit" >/dev/null 2>&1 || true
        elif [ -e "$UNIT_DIR/$_unit" ]; then
          would "systemctl --user disable --now $_unit"
        fi
      fi
      remove_path "systemd service" "$UNIT_DIR/$_unit"
      remove_path "systemd overrides" "$UNIT_DIR/$_unit.d"
      remove_path "systemd autostart" "$UNIT_DIR/default.target.wants/$_unit"
    done
    if ! is_dry && command -v systemctl >/dev/null 2>&1; then
      systemctl --user daemon-reload >/dev/null 2>&1 || true
      systemctl --user reset-failed flesh-daemon.service flesh-node.service >/dev/null 2>&1 || true
    fi
  fi
  stop_process flesh-desktop
  stop_process flesh-daemon
  if ! is_dry; then
    pkill -u "$UID_NUM" -f "$HOME/.flesh-node/flesh-node.mjs" >/dev/null 2>&1 || true
  fi

  TS_BIN="$(command -v tailscale 2>/dev/null || true)"
  if [ -z "$TS_BIN" ] && [ -x "/Applications/Tailscale.app/Contents/MacOS/Tailscale" ]; then
    TS_BIN="/Applications/Tailscale.app/Contents/MacOS/Tailscale"
  fi
  if [ -n "$TS_BIN" ]; then
    for _p in $PORTS; do
      _before="$(run_bounded 5 "$TS_BIN" serve status 2>/dev/null || true)"
      if is_dry; then
        if printf '%s\n' "$_before" | grep -Eq "^https://[^ ]*:${_p}([^0-9]|\$)"; then
          planned "Tailscale Serve rule: https :${_p} (tailscale serve --https=${_p} off)"
        else
          item SKIPPED "Tailscale Serve: no rule on https :${_p}"
        fi
        continue
      fi
      run_bounded 8 "$TS_BIN" serve --https="$_p" off >/dev/null 2>&1 || true
      if printf '%s\n' "$_before" | grep -Eq "^https://[^ ]*:${_p}([^0-9]|\$)"; then
        _after="$(run_bounded 5 "$TS_BIN" serve status 2>/dev/null || true)"
        if printf '%s\n' "$_after" | grep -Eq "^https://[^ ]*:${_p}([^0-9]|\$)"; then
          failed "Tailscale Serve rule (run: sudo tailscale serve --https=${_p} off)"
        else
          removed "Tailscale Serve rule: https :${_p}"
        fi
      fi
    done
  fi

  if [ "$OS" = "Darwin" ]; then
    remove_path "app" "/Applications/FLESH.app"
    remove_path "app" "$HOME/Applications/FLESH.app"
    remove_path "app data" "$HOME/Library/Application Support/FLESH"
    remove_path "app cache" "$HOME/Library/Caches/FLESH"
    for _d in "Caches/sh.flesh.desktop" "WebKit/sh.flesh.desktop" "HTTPStorages/sh.flesh.desktop" \
              "HTTPStorages/sh.flesh.desktop.binarycookies" "Preferences/sh.flesh.desktop.plist" \
              "Saved Application State/sh.flesh.desktop.savedState"; do
      remove_path "app data" "$HOME/Library/$_d"
    done
  else
    _icons="$HOME/.local/share/icons/hicolor"
    remove_path "launcher" "$HOME/.local/share/applications/flesh.desktop"
    remove_path "icon" "$_icons/scalable/apps/flesh.svg"
    remove_path "icon" "$_icons/512x512/apps/flesh.png"
    if ! is_dry && [ -d "$HOME/.local/share/applications" ] && command -v update-desktop-database >/dev/null 2>&1; then
      update-desktop-database "$HOME/.local/share/applications" >/dev/null 2>&1 || true
    fi
    # Only refresh an existing cache; creating one here would leave a new file behind.
    if ! is_dry && [ -f "$_icons/icon-theme.cache" ] && command -v gtk-update-icon-cache >/dev/null 2>&1; then
      gtk-update-icon-cache -q -t -f "$_icons" >/dev/null 2>&1 || true
    fi
  fi
  for _b in flesh flesh-daemon flesh-desktop; do
    remove_path "command" "$BIN_DIR/$_b"
  done

  if [ "$PURGE" = "1" ] && command -v git >/dev/null 2>&1; then
    # Unregister agent worktrees so the user's repositories keep no stale entries.
    for _wt in "$PROJECTS_DIR"/*/worktrees/*; do
      [ -f "$_wt/.git" ] || continue
      _repo="$(sed -n 's|^gitdir: \(.*\)/worktrees/[^/]*$|\1|p' "$_wt/.git" 2>/dev/null)"
      if is_dry; then
        [ -z "$_repo" ] || would "git --git-dir=$_repo worktree remove --force $_wt"
        continue
      fi
      [ -z "$_repo" ] || git --git-dir="$_repo" worktree remove --force "$_wt" >/dev/null 2>&1 || true
    done
  fi
  for _h in "$FLESH_HOME" "$DATA_HOME"; do
    for _c in bin lib web fonts icon.svg .version desktop-gio desktop-webkit; do
      remove_path "program files" "$_h/$_c"
    done
  done
  if [ "$PURGE" = "1" ]; then
    remove_path "projects & worktrees" "$PROJECTS_DIR"
    remove_path "program files" "$DATA_HOME"
  elif ! is_dry; then
    # rmdir only succeeds on empty directories, so user data always survives.
    rmdir "$PROJECTS_DIR" 2>/dev/null || true
    rmdir "$DATA_HOME" 2>/dev/null || true
  fi
  is_dry || rmdir "$FLESH_HOME" 2>/dev/null || true
  remove_path "program files" "$HOME/.local/share/flesh"
  remove_path "legacy node" "$HOME/.flesh-node"
  remove_path "cache" "$CACHE_DIR"
  if is_dry; then
    finish_uninstall_plan
    return 0
  fi
  KEPT=""
  if [ "$PURGE" = "1" ]; then
    remove_path "config & mesh keys" "$CONFIG_DIR"
  else
    rmdir "$CONFIG_DIR" 2>/dev/null || true
    if [ -d "$PROJECTS_DIR" ]; then
      KEPT="~/.flesh/projects"
    elif [ -d "$DATA_HOME" ]; then
      KEPT="~/.flesh"
    fi
    if [ -d "$CONFIG_DIR" ]; then KEPT="${KEPT:+$KEPT and }~/.config/flesh"; fi
  fi

  if [ "$FAILED_COUNT" -gt 0 ]; then
    die "FLESH was only partly removed: ${FAILED_COUNT} item(s) above need attention"
  elif [ "$REMOVED_COUNT" -eq 0 ]; then
    say "No FLESH installation found — nothing to remove."
  elif [ "$PURGE" = "1" ]; then
    good "FLESH completely removed (${REMOVED_COUNT} items).$(gore ' Not a drop left.' '')"
  else
    good "FLESH uninstalled (${REMOVED_COUNT} items removed)."
  fi
  if [ -n "$KEPT" ]; then item KEPT "user data in ${KEPT} (pass --purge to remove everything)"; fi
}

# Last part of the dry run: what happens to user data.
finish_uninstall_plan() {
  if [ "$PURGE" = "1" ]; then
    remove_path "config & mesh keys" "$CONFIG_DIR"
  else
    # An empty folder does not survive a real run, so only report folders with something in them.
    if [ -n "$(ls -A "$PROJECTS_DIR" 2>/dev/null)" ]; then
      item KEPT "projects & worktrees: $PROJECTS_DIR (--purge deletes this)"
    fi
    if [ -n "$(ls -A "$CONFIG_DIR" 2>/dev/null)" ]; then
      item KEPT "settings & mesh keys: $CONFIG_DIR (--purge deletes this)"
    fi
  fi
  item SKIPPED "PATH: FLESH never edits your shell profile on this platform"
  if [ "$FAILED_COUNT" -gt 0 ]; then
    warn "${FAILED_COUNT} item(s) above could not be removed by a real run"
  elif [ "$REMOVED_COUNT" -eq 0 ]; then
    say "No FLESH installation found: there is nothing to remove."
  elif [ "$PURGE" = "1" ]; then
    say "$(pill PURGE) ${REMOVED_COUNT} items would be removed, including all user data."
  else
    say "${REMOVED_COUNT} items would be removed. Your projects and settings would stay."
  fi
  dry_footer
}

if [ "$REQUESTED_ACTION" = "uninstall" ]; then
  # Runs before the platform check: legacy Node peers exist on Intel Macs and ARM Linux too.
  case "$OS" in
    Darwin|Linux) run_uninstall ;;
    *) die "Unsupported platform: ${OS}" ;;
  esac
fi

# A mistyped flag must never turn a preview into a real install.
case "$UNKNOWN_ARG" in
  "") ;;
  *) die "Unknown option: ${UNKNOWN_ARG} (nothing was changed)" ;;
esac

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

banner "$(gore 'Grafting onto this machine' 'Agent orchestrator installer')" "$TARGET"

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

find_tailscale() {
  if command -v tailscale 2>/dev/null; then return 0; fi
  if [ -x "/Applications/Tailscale.app/Contents/MacOS/Tailscale" ]; then
    echo "/Applications/Tailscale.app/Contents/MacOS/Tailscale"
  fi
}

# Prints the size in bytes from a HEAD request, or nothing when the file is not there.
remote_size() {
  curl -fsIL --max-time 10 "$1" 2>/dev/null | tr -d '\r' \
    | sed -n 's/^[Cc]ontent-[Ll]ength: *\([0-9][0-9]*\)$/\1/p' | tail -n 1 || true
}

# Resolve latest release version from GitHub Releases unless pinned via FLESH_VERSION
VER="${FLESH_VERSION:-}"
if [ -z "$VER" ]; then
  spin_start "Resolving latest FLESH release from github.com/${REPO}"
  TAG="$(curl -fsSL "https://api.github.com/repos/${REPO}/releases/latest" \
    | sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' \
    | head -n 1 || true)"
  spin_stop
  [ -n "$TAG" ] || die "Could not determine latest release for ${REPO}. Check https://github.com/${REPO}/releases"
  VER="${TAG#v}"
fi
TAG="v${VER}"
ARCHIVE="flesh-${VER}-${TARGET}.tar.gz"
BASE_URL="https://github.com/${REPO}/releases/download/${TAG}"

plan_join() {
  would "POST http://127.0.0.1:${PORT}/api/mesh/join"
  more "body: {\"uri\":\"$(pair_redacted "$PAIR_URI")\"}"
  more "pairs this machine with: $(pair_target "$PAIR_URI")"
}

# Usage: plan_write <label> <path>. UPDATE when the path exists, INSTALL when it is new.
plan_write() {
  if [ -e "$2" ] || [ -L "$2" ]; then item UPDATE "$1: $2"; else item INSTALL "$1: $2"; fi
}

# Itemized plan of the install below. Reads the system, changes nothing.
print_install_plan() {
  case "$ACTION" in
    update) dry_header "update FLESH ${EXISTING_VER:+v$EXISTING_VER -> }${TAG}" ;;
    reinstall) dry_header "reinstall FLESH ${TAG}" ;;
    *) dry_header "install FLESH ${TAG}" ;;
  esac

  step "Download and verify"
  _size="$(remote_size "${BASE_URL}/${ARCHIVE}")"
  if [ -n "$_size" ]; then
    item DOWNLOAD "${BASE_URL}/${ARCHIVE} ($((_size / 1048576)) MB)"
  else
    item DOWNLOAD "${BASE_URL}/${ARCHIVE}"
    warn "that archive did not answer: a real run could fail here, before changing anything"
  fi
  item DOWNLOAD "${BASE_URL}/SHA256SUMS.txt"
  more "into a temporary folder that is deleted afterwards"
  more "stop unless the SHA-256 checksum matches"

  step "Install files"
  if [ "$OS" = "Darwin" ]; then
    APP_DST="/Applications/FLESH.app"
    [ -w "/Applications" ] || APP_DST="$HOME/Applications/FLESH.app"
    if [ "$ACTION" != "install" ]; then would "pkill -x flesh-desktop (closes the open app)"; fi
    plan_write "app" "$APP_DST"
    would "xattr -dr com.apple.quarantine $APP_DST"
    plan_write "command" "$BIN_DIR/flesh"
    plan_write "link" "$BIN_DIR/flesh-daemon"
    plan_write "link" "$BIN_DIR/flesh-desktop"
  else
    plan_write "web app" "$FLESH_HOME/web"
    plan_write "icon" "$FLESH_HOME/icon.svg"
    plan_write "daemon" "$FLESH_HOME/bin/flesh-daemon"
    plan_write "command" "$BIN_DIR/flesh"
    plan_write "link" "$BIN_DIR/flesh-daemon"
    plan_write "desktop app" "$FLESH_HOME/bin/flesh-desktop"
    plan_write "link" "$BIN_DIR/flesh-desktop"
    more "the desktop app is skipped if this system lacks GTK4/WebKitGTK6"
    plan_write "launcher" "$HOME/.local/share/applications/flesh.desktop"
    plan_write "icon" "$HOME/.local/share/icons/hicolor/scalable/apps/flesh.svg"
    plan_write "icon" "$HOME/.local/share/icons/hicolor/512x512/apps/flesh.png"
  fi
  plan_write "version" "$FLESH_HOME/.version"
  if [ -n "$SERVER_URL" ]; then plan_write "default server ($SERVER_URL)" "$HOME/.config/flesh/desktop.json"; fi

  step "Services and network"
  if [ -n "$(find_tailscale)" ]; then
    would "tailscale serve --bg --https=${PORT} http://127.0.0.1:${PORT} (tailnet only)"
  else
    item SKIPPED "Tailscale Serve: tailscale is not installed"
  fi
  if [ "$OS" = "Darwin" ]; then
    plan_write "LaunchAgent" "$HOME/Library/LaunchAgents/sh.flesh.daemon.plist"
    would "launchctl bootout gui/$(id -u)/sh.flesh.daemon"
    would "launchctl bootstrap gui/$(id -u) $HOME/Library/LaunchAgents/sh.flesh.daemon.plist"
  elif command -v systemctl >/dev/null 2>&1; then
    plan_write "systemd service" "${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/flesh-daemon.service"
    would "systemctl --user daemon-reload"
    would "systemctl --user enable flesh-daemon.service"
    would "systemctl --user restart flesh-daemon.service"
  else
    item SKIPPED "service: systemd is not available, so start it with: flesh daemon start"
  fi
  would "wait up to 15s for GET http://127.0.0.1:${PORT}/api/health"
  if [ -n "$PAIR_URI" ]; then plan_join; fi

  step "Left alone"
  if [ -d "$HOME/.flesh/projects" ]; then item KEPT "projects: $HOME/.flesh/projects"; fi
  if [ "$EXISTING_CONFIG" = "1" ]; then item KEPT "settings & mesh keys: $HOME/.config/flesh"; fi
  case ":${PATH}:" in
    *":${BIN_DIR}:"*) item KEPT "PATH: ${BIN_DIR} is already on it" ;;
    *) item SKIPPED "PATH: ${BIN_DIR} is not on it; you would be told how to add it" ;;
  esac
  dry_footer
}

# Fast-path: if pairing onto an already-installed, up-to-date, running FLESH daemon, join directly
if [ -n "$PAIR_URI" ] && [ -z "$REQUESTED_ACTION" ] && [ "$EXISTING_FOUND" = "1" ] && [ "$EXISTING_PARTIAL" = "0" ] && [ "$EXISTING_RUNNING" = "1" ] && [ -n "$EXISTING_VER" ] && [ "$EXISTING_VER" = "$VER" ]; then
  if is_dry; then
    dry_header "pair the FLESH ${TAG} that is already running here"
    item SKIPPED "install: ${TAG} is current, so no files would change"
    plan_join
    more "if that failed, the installer would go on to reinstall ${TAG}"
    dry_footer
    exit 0
  fi
  say "FLESH ${TAG} is already installed and running — joining mesh cluster..."
  if [ -s "$HOME/.config/flesh/mesh/owner.header" ] && curl -q -H "@$HOME/.config/flesh/mesh/owner.header" -sfX POST "http://127.0.0.1:${PORT}/api/mesh/join" \
    -H 'Content-Type: application/json' \
    -d "{\"uri\":\"${PAIR_URI}\"}" >/dev/null; then
    good "Linked cleanly into cluster!$(gore ' One flesh.' '')"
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
    if [ -n "$EXISTING_APP" ]; then item PRESENT "App bundle:  ${EXISTING_APP}"; else item MISSING "App bundle:  /Applications/FLESH.app"; fi
    if [ "$EXISTING_CLI" = "1" ]; then item PRESENT "CLI:         ${BIN_DIR}/flesh"; else item MISSING "CLI:         ${BIN_DIR}/flesh"; fi
    if [ "$EXISTING_SERVICE" = "1" ]; then item PRESENT "LaunchAgent: ~/Library/LaunchAgents/sh.flesh.daemon.plist"; else item MISSING "LaunchAgent: ~/Library/LaunchAgents/sh.flesh.daemon.plist"; fi
  else
    if [ "$EXISTING_DAEMON" = "1" ]; then item PRESENT "Daemon bin:  ${FLESH_HOME}/bin/flesh-daemon"; else item MISSING "Daemon bin:  ${FLESH_HOME}/bin/flesh-daemon"; fi
    if [ "$EXISTING_CLI" = "1" ]; then item PRESENT "CLI:         ${BIN_DIR}/flesh"; else item MISSING "CLI:         ${BIN_DIR}/flesh"; fi
    if [ "$EXISTING_DESKTOP_ENTRY" = "1" ]; then item PRESENT "Launcher:    ~/.local/share/applications/flesh.desktop"; else item MISSING "Launcher:    ~/.local/share/applications/flesh.desktop"; fi
    if [ "$EXISTING_SERVICE" = "1" ]; then item PRESENT "Service:     ~/.config/systemd/user/flesh-daemon.service"; else item MISSING "Service:     ~/.config/systemd/user/flesh-daemon.service"; fi
  fi
  if [ "$EXISTING_RUNNING" = "1" ]; then item ONLINE "Daemon:      http://127.0.0.1:${PORT} is currently running"; fi
  if [ "$EXISTING_CONFIG" = "1" ]; then item KEPT "Config/mesh: ~/.config/flesh (preserved on update/reinstall)"; fi
  echo ""

  IS_UPDATE=0
  if [ -n "$EXISTING_VER" ] && [ "$EXISTING_VER" != "$VER" ]; then
    IS_UPDATE=1
  fi

  if [ -n "$REQUESTED_ACTION" ]; then
    ACTION="$REQUESTED_ACTION"
  elif can_prompt; then
    while :; do
      if [ "$IS_UPDATE" = "1" ]; then
        menu_item 1 "Update to ${TAG}" "recommended, keeps settings and mesh"
        menu_item 2 "Clean reinstall ${TAG}" "keeps settings and mesh"
        _first="update"
        _last=5
      else
        if [ "$EXISTING_PARTIAL" = "1" ]; then
          menu_item 1 "Repair with ${TAG}" "recommended, keeps settings and mesh"
        else
          menu_item 1 "Reinstall ${TAG}" "recommended, keeps settings and mesh"
        fi
        _first="reinstall"
        _last=4
      fi
      menu_item "$((_last - 2))" "Uninstall..." "asks what to keep first"
      menu_item "$((_last - 1))" "Dry-run preview" "lists every step of option 1, changes nothing"
      menu_item "$_last" "Cancel" ""
      _choice="$(prompt_tty "Choose [1-${_last}] (default 1): ")"
      # Shift the shorter menu so both share one set of choices.
      case "$_choice" in
        [2-4]) _choice=$((_choice + 5 - _last)) ;;
      esac
      case "$_choice" in
        ""|1) ACTION="$_first"; break ;;
        2) ACTION="reinstall"; break ;;
        3) run_uninstall ;;
        4) ( DRY_RUN=1; ACTION="$_first"; print_install_plan ) || true; printf '\n' >/dev/tty ;;
        5|q|Q) say "Cancelled — no changes made."; exit 0 ;;
        *) die "Invalid selection: $_choice (nothing was changed)" ;;
      esac
    done
    echo ""
  else
    if [ "$IS_UPDATE" = "1" ]; then
      ACTION="update"
      is_dry || say "Non-interactive mode: updating FLESH v${EXISTING_VER} -> ${TAG}..."
    else
      ACTION="reinstall"
      is_dry || say "Non-interactive mode: reinstalling / repairing FLESH ${TAG}..."
    fi
  fi
fi

if is_dry; then
  print_install_plan
  exit 0
fi

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/flesh-install.XXXXXX")"
TMP_PATH="$TMP_DIR"

ARCHIVE_SIZE=0
if [ "$ANIM" = "1" ]; then ARCHIVE_SIZE="$(remote_size "${BASE_URL}/${ARCHIVE}")"; fi
spin_start "$(gore 'Drawing blood: downloading' 'Downloading') FLESH ${TAG} (${TARGET})" "${TMP_DIR}/${ARCHIVE}" "${ARCHIVE_SIZE:-0}"
curl -fsSL "${BASE_URL}/${ARCHIVE}" -o "${TMP_DIR}/${ARCHIVE}" \
  || die "Failed to download ${BASE_URL}/${ARCHIVE}"
curl -fsSL "${BASE_URL}/SHA256SUMS.txt" -o "${TMP_DIR}/SHA256SUMS.txt" \
  || die "Failed to download SHA256SUMS.txt"

spin_stop
good "Downloaded FLESH ${TAG}"
(
  cd "$TMP_DIR"
  grep "  ${ARCHIVE}\$" SHA256SUMS.txt > check.sha256 || die "Checksum entry missing for ${ARCHIVE}"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum -c check.sha256 >/dev/null
  else
    shasum -a 256 -c check.sha256 >/dev/null
  fi
) || die "SHA-256 check failed for ${ARCHIVE} (nothing was installed)"
good "$(gore 'Blood type matches (SHA-256 verified)' 'SHA-256 verified')"

mkdir -p "$TMP_DIR/extract" "$BIN_DIR" "$FLESH_HOME/bin" "$HOME/.cache/flesh" "$HOME/.config/flesh"
tar -xzf "${TMP_DIR}/${ARCHIVE}" -C "$TMP_DIR/extract"

# Expose over Tailscale HTTPS :8787 BEFORE starting flesh-daemon so its first-boot
# endpoint probe discovers https://<host>.ts.net:8787 immediately.
TS_BIN="$(find_tailscale)"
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
  say "$(gore "Grafting" "Installing") native Metal GPU app to ${APP_DST}..."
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
  FULL_PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$HOME/.opencode/bin:$HOME/.cargo/bin:$HOME/.bun/bin:$HOME/.npm-global/bin:$HOME/.blood/bin:/Applications/Tailscale.app/Contents/MacOS:/usr/bin:/bin:/usr/sbin:/sbin"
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
  good "Started macOS LaunchAgent (sh.flesh.daemon)"
else
  say "$(gore "Grafting" "Installing") FLESH binaries into ${FLESH_HOME} and ${BIN_DIR}..."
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
    SVC_PATH="${HOME}/.local/bin:${HOME}/.opencode/bin:${HOME}/.cargo/bin:${HOME}/.bun/bin:${HOME}/.nix-profile/bin:/etc/profiles/per-user/${USER_NAME}/bin:/run/current-system/sw/bin:/nix/var/nix/profiles/default/bin:/usr/local/bin:/usr/bin:/bin"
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
    good "Started Linux systemd user service (flesh-daemon.service)"
  fi
fi

# Record installed version for future update/reinstall detection
printf '%s\n' "$VER" > "$FLESH_HOME/.version"

# Save remote server preference if requested
if [ -n "$SERVER_URL" ]; then
  printf '{"server_url":"%s"}\n' "$SERVER_URL" > "$HOME/.config/flesh/desktop.json"
fi

# Wait for local daemon health and owner.header before attempting mesh join
spin_start "$(gore 'Waking the heart (flesh-daemon)' 'Waiting for flesh-daemon')"
DAEMON_UP=0
i=0
while [ "$i" -lt 60 ]; do
  if curl -sf "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1 \
     && [ -s "$HOME/.config/flesh/mesh/owner.header" ]; then
    DAEMON_UP=1
    break
  fi
  sleep 0.25
  i=$((i + 1))
done
spin_stop
if [ "$DAEMON_UP" = "1" ]; then
  good "flesh-daemon online at http://127.0.0.1:${PORT}$(gore ' and beating' '')"
else
  warn "flesh-daemon is not answering yet at http://127.0.0.1:${PORT} — check: flesh daemon logs"
fi

# Auto-join existing FLESH Ed25519 mesh cluster if pairing URI was passed
if [ -n "$PAIR_URI" ]; then
  say "$(gore "Suturing into" "Joining") FLESH Ed25519 mesh cluster..."
  if [ -s "$HOME/.config/flesh/mesh/owner.header" ] && curl -q -H "@$HOME/.config/flesh/mesh/owner.header" -sfX POST "http://127.0.0.1:${PORT}/api/mesh/join" \
    -H 'Content-Type: application/json' \
    -d "{\"uri\":\"${PAIR_URI}\"}" >/dev/null; then
    good "Linked cleanly into cluster!$(gore ' One flesh.' '')"
  else
    warn "Mesh join deferred — run: flesh join '${PAIR_URI}'"
  fi
fi

# Ensure ~/.local/bin is mentioned if not on PATH
case ":${PATH}:" in
  *":${BIN_DIR}:"*) PATH_NOTE="" ;;
  *) PATH_NOTE="Add to PATH: export PATH=\"${BIN_DIR}:\$PATH\"" ;;
esac

summary_line() { printf '  %s%-9s%s %s\n' "$C_ASH" "$1" "$C_0" "$2"; }

echo ""
dither
case "$ACTION" in
  update)    good "FLESH updated to ${TAG}!" ;;
  reinstall) good "FLESH ${TAG} reinstalled!" ;;
  *)         good "FLESH ${TAG} installed!$([ "$DAEMON_UP" != "1" ] || gore ' It lives.' '')" ;;
esac
if [ "$OS" = "Darwin" ]; then
  summary_line "App:" "${APP_DST}  (open from Spotlight, Dock, or run 'flesh')"
else
  summary_line "Launch:" "flesh  (or open FLESH from your app launcher)"
fi
summary_line "Daemon:" "http://127.0.0.1:${PORT}"
summary_line "Status:" "flesh status"
summary_line "Pair:" "flesh invite  |  flesh join 'flesh-pair://v1/...'"
if [ -n "$PATH_NOTE" ]; then
  summary_line "Note:" "${PATH_NOTE}"
fi
