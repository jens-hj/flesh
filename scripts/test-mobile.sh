#!/usr/bin/env bash
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
args=()
e2e=false
while (($#)); do
  case $1 in
    --e2e) e2e=true ;;
    --update) e2e=true; export FLESH_UPDATE_SCREENSHOTS=1 ;;
    --strict|--write-baseline) args+=("$1") ;;
    --wasm)
      export FLESH_TEST_WASM=$(realpath "${2:?--wasm requires a file}")
      args+=(--wasm "$FLESH_TEST_WASM")
      shift ;;
    *) echo "Usage: $0 [--wasm PATH] [--strict|--write-baseline] [--e2e|--update]" >&2; exit 2 ;;
  esac
  shift
done
cd "$root/tests/mobile"
node layout.mjs "${args[@]}"
if "$e2e"; then
  node e2e/run.mjs
fi
