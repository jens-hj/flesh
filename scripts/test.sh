#!/usr/bin/env bash
# Runs the Blood tests one part at a time under a memory limit. The compiler needs up to 12 GB for all
# daemon tests at once, but about 5 GB for a few of them, so those run in groups.
#
#   scripts/test.sh                      everything
#   scripts/test.sh pkg/ui apps/daemon   only these packages
#
# FLESH_TEST_GB=6      memory for a part; what does not fit is swapped to disk
# FLESH_TEST_GROUP=6   daemon tests per group
set -euo pipefail
GB="${FLESH_TEST_GB:-6}"
# One turn covers all groups. The agent launcher recognises an enclosing turn,
# including one whose environment was filtered. A terminal needs no daemon.
if [[ ${1:-} == --in-build ]]; then
  shift
elif [[ -n ${FLESH_RUN_TOKEN:-} && -x ${FLESH_HEAVY:-} ]]; then
  exec "$FLESH_HEAVY" heavy --gb "$GB" -- bash "${BASH_SOURCE[0]}" --in-build "$@"
fi
cd "$(dirname "${BASH_SOURCE[0]}")/.."

GROUP="${FLESH_TEST_GROUP:-6}"
LOG="$(mktemp)"
trap 'rm -f "$LOG"' EXIT
limit=()
if systemd-run --user --scope --quiet --collect true 2>/dev/null; then
  limit=(systemd-run --user --scope --quiet --collect -p "MemoryMax=${GB}G" -p "MemorySwapMax=${GB}G")
  if [[ -n ${FLESH_AGENT_SLICE:-} ]]; then limit+=("--slice=$FLESH_AGENT_SLICE"); fi
fi
failed=0 passed=0

part() { # label, blood test arguments
  local label="$1" start=$SECONDS free
  shift
  if [[ -r /proc/meminfo ]]; then
    free=$(awk '/^MemAvailable/ {print int($2 / 1048576)}' /proc/meminfo)
    if ((free < GB)); then
      echo "STOPPED before $label: $free GB of memory is free, this needs $GB. Close something or set FLESH_TEST_GB." >&2
      exit 2
    fi
  fi
  if "${limit[@]}" nix run --override-input nixpkgs nixpkgs .#fhs -- -c 'exec "$@"' _ blood test "$@" >"$LOG" 2>&1; then
    local n
    n=$(sed -n 's/.* passed=\([0-9]*\) .*/\1/p' "$LOG" | tail -1)
    passed=$((passed + ${n:-0}))
    echo "ok    $label: ${n:-0} passed, $((SECONDS - start)) s"
  else
    failed=1
    echo "FAIL  $label"
    grep -vE '^warning|narHash|Updated input' "$LOG" | tail -60
  fi
}

targets=("$@")
if ((${#targets[@]} == 0)); then
  while IFS= read -r dir; do targets+=("$dir"); done < <(grep -l '^test "' pkg/*/*.blood apps/*/*.blood | xargs -n1 dirname | sort -u)
fi
for target in "${targets[@]}"; do
  target="${target%/}"
  if [[ "$target" != apps/daemon ]]; then
    part "$target" "$target"
    continue
  fi
  names=()
  while IFS= read -r name; do names+=("$name"); done < <(sed -n 's/^test "\(.*\)" {.*/\1/p' apps/daemon/*.blood)
  for ((i = 0; i < ${#names[@]}; i += GROUP)); do
    pick=()
    for name in "${names[@]:i:GROUP}"; do pick+=(-k "$name"); done
    part "$target $((i + 1))-$((i + ${#pick[@]} / 2)) of ${#names[@]}" "$target" "${pick[@]}"
  done
done
echo "$passed tests passed"
exit "$failed"
