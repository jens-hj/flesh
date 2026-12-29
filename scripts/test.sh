#!/usr/bin/env bash
# Runs the Blood tests one part at a time under a memory limit. The compiler needs up to 12 GB for all
# daemon tests at once, but about 5 GB for a few of them, so those run in groups.
#
#   scripts/test.sh                      everything
#   scripts/test.sh pkg/ui apps/daemon   only these packages
#
# FLESH_TEST_GB=6      memory for a part; what does not fit is swapped to disk
# FLESH_TEST_GROUP=6   daemon tests per group; a group that needs more memory is split in two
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

part() { # label, blood test arguments; returns 3 when it ran out of memory and SPLIT is set
  local label="$1" start=$SECONDS free code=0
  shift
  if [[ -r /proc/meminfo ]]; then
    free=$(awk '/^MemAvailable/ {print int($2 / 1048576)}' /proc/meminfo)
    if ((free < GB)); then
      echo "STOPPED before $label: $free GB of memory is free, this needs $GB. Close something or set FLESH_TEST_GB." >&2
      exit 2
    fi
  fi
  "${limit[@]}" nix run --override-input nixpkgs nixpkgs .#fhs -- -c 'exec "$@"' _ blood test "$@" >"$LOG" 2>&1 || code=$?
  if ((code == 0)); then
    local n
    n=$(sed -n 's/.* passed=\([0-9]*\) .*/\1/p' "$LOG" | tail -1)
    passed=$((passed + ${n:-0}))
    echo "ok    $label: ${n:-0} passed, $((SECONDS - start)) s"
  elif ((code == 137 || code == 143)) && [[ -n "${SPLIT:-}" ]]; then
    return 3
  else
    failed=1
    echo "FAIL  $label"
    grep -vE '^warning|narHash|Updated input' "$LOG" | tail -60 || true
  fi
}

daemon_tests() { # first test, number of tests
  local pick=() name half=$(($2 / 2)) split=""
  for name in "${names[@]:$1:$2}"; do pick+=(-k "$name"); done
  (($2 > 1)) && split=1
  SPLIT=$split part "apps/daemon $(($1 + 1))-$(($1 + $2)) of ${#names[@]}" apps/daemon "${pick[@]}" && return
  echo "      apps/daemon $(($1 + 1))-$(($1 + $2)) needs more than $GB GB, in two halves now"
  daemon_tests "$1" "$half"
  daemon_tests $(($1 + half)) $(($2 - half))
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
    n=$((${#names[@]} - i))
    daemon_tests "$i" $((n < GROUP ? n : GROUP))
  done
done
echo "$passed tests passed"
exit "$failed"
