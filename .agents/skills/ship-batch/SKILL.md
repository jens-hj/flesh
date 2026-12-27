---
name: ship-batch
description: >-
  End-to-end verification and deployment pipeline for batched FLESH work:
  diff review -> fast JS/SVG/Cargo checks -> Blood typecheck & unit tests ->
  iterative fixes until green -> atomic live deploy & smoke check. Use whenever
  delegating or running a post-iteration verification and deploy pass.
---

# Ship Batch — Review + Checks + Tests + Fixes -> Deploy

Use this runbook to take a batch of unverified edits (e.g. after rapid `iterate-fast` passes) all the way to a verified live deployment without skipping checks or shipping broken builds.

## Inputs (override in prompt if needed)

- `deploy_mode`: `"auto"` (default — picks `deploy` if backend/daemon changed, `ui` if only `pkg/ui`/`apps/web` changed), `"deploy"`, `"ui"`, or `"none"`.
- `deploy_site`: `false` (default). Set `true` only when explicitly asked to push `site/` to Flux GitOps via `./scripts/deploy-site-k8s.sh`.
- `scope`: optional summary of what changed in this batch so review focuses on those files.

## Stage 1 — Scope & Diff Review

1. Run `git status --short` and `git diff --stat` to list all modified and untracked files.
2. Classify changed areas:
   - **Backend / Shared Blood:** `apps/daemon/`, `pkg/a2ui/`, `pkg/agents/`, `pkg/mesh/`, `pkg/project/`, `pkg/discover/`
   - **UI / Web:** `pkg/ui/`, `apps/web/`
   - **Linux Shell:** `apps/linux-shell/`
   - **Website / Assets:** `site/`, `assets/`
3. Read the diff of changed files and check for:
   - Logic bugs, broken references, missing `OPTIONS` CORS routes, or unserved static asset paths.
   - Blood ownership/borrow errors (e.g. moving out of read params without `move` or `.clone()`).
   - `AGENTS.md` invariants: concentric corner radii, icon-only controls (`v.describe`, no `v.label`), dark/light contrast, no blocking CLI work under the `Orchestrator` mutex.
   - Leftover syntax errors, half-written edits from interrupted tasks, or stale cache-busters.
4. Fix all real review findings immediately before running slow builds.

## Stage 2 — Fast Local Checks

Run fast syntax and static checks first so trivial issues fail in seconds:

- **JS / MJS syntax:** run `node --check <files...>` on every modified `.js` and `.mjs` file (`apps/web/ui-web/*.js`, `site/*.js`, `scripts/*.mjs`).
- **SVG / JSON validity:** parse every modified `.svg` (XML) and `.json` / `.webmanifest` file with `python3`.
- **Rust shell (only if `apps/linux-shell/` changed):** `cargo check --manifest-path apps/linux-shell/Cargo.toml`.

## Stage 3 — Blood Typecheck & Unit Tests

Run inside the Nix flake FHS shell:

```sh
nix run --override-input nixpkgs nixpkgs .#fhs -- -c \
  'blood check && blood test pkg/a2ui pkg/project pkg/agents pkg/mesh apps/daemon'
```

*(Note: `pkg/ui` native Linux tests are skipped on Linux due to upstream Blood `v0.0.23` `-fno-gnu-inline-asm` vs `ui_linux.h`; `pkg/ui` is verified by `blood check` + the WASM build in Stage 5.)*

## Stage 4 — Fix Loop (until 100% green)

- If any check, review item, or test fails: fix **all** reported errors in one batch, then re-run Stages 2–3.
- Repeat up to 3 fix cycles. **Never proceed to Stage 5 while checks or tests are red.** If blocked after 3 cycles, stop and report the exact failure.

## Stage 5 — Atomic Live Deploy & Smoke Verification

Pick the deploy command from `deploy_mode` (or auto-detect from Stage 1):

- **Full daemon + WASM deploy** (any backend/shared Blood change, or `deploy_mode="deploy"`):
  ```sh
  ./scripts/flesh-ctl.sh deploy
  ```
- **Zero-downtime UI-only hot swap** (only `pkg/ui/` and/or `apps/web/` changed, or `deploy_mode="ui"`):
  ```sh
  ./scripts/flesh-ctl.sh ui
  ```
- **Website deploy** (ONLY when `deploy_site=true` was explicitly requested):
  ```sh
  ./scripts/deploy-site-k8s.sh
  ```

Then smoke-verify the live service (skip if `deploy_mode="none"`):

```sh
./scripts/flesh-ctl.sh status
curl -sf http://127.0.0.1:8787/api/health
```

Also `curl -sfI` any newly added static web files (e.g. new favicons or scripts under `apps/web/`) to confirm HTTP 200.

## Stage 6 — Concise Ship Report

Return a compact summary covering:
1. **Review findings fixed** (or `None`).
2. **Checks & tests:** JS/SVG/Cargo checks, `blood check`, and `blood test` pass/fail counts.
3. **Deploy & live health:** exact command run (`ui` / `deploy` / `site`), systemd status, and health check result.
4. **Follow-ups / risks:** any manual visual checks or unshipped surfaces (e.g. `site/` local-only if `deploy_site=false`).

Do **not** `git commit` or `git push` unless the caller explicitly asked to commit/push.
