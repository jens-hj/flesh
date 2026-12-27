"""Staged FLESH ship workflow: review -> checks+tests -> fix loop -> deploy.

Invoke via `run_workflow`:
    run_workflow(
        ScriptPath="/home/j/.t3/projects/relay-blood/.agents/workflows/ship-batch.py",
        Description="Review, test, fix, and deploy current FLESH batch",
        Args={"deploy_mode": "auto", "deploy_site": False, "scope": ""},
    )
"""

deploy_mode = args.get("deploy_mode", "auto")
deploy_site = bool(args.get("deploy_site", False))
scope = args.get("scope", "")
max_fix_rounds = int(args.get("max_fix_rounds", 3))

phase("1. Discover & Classify Diff")
discovery = await agent(
    f"""Inspect `git status --short` and `git diff --stat` in the workspace.
Scope hint: {scope or '(inspect all uncommitted changes)'}

Classify touched files into groups:
- backend_files: apps/daemon/, pkg/a2ui/, pkg/agents/, pkg/mesh/, pkg/project/, pkg/discover/
- ui_files: pkg/ui/, apps/web/
- site_files: site/, assets/
- shell_files: apps/linux-shell/
- js_files: modified .js and .mjs files
- asset_files: modified .svg, .json, .webmanifest files

Also decide recommended_deploy:
- "deploy" if backend_files is non-empty
- "ui" if backend_files is empty and ui_files is non-empty
- "none" otherwise
""",
    schema={
        "type": "object",
        "properties": {
            "backend_files": {"type": "array", "items": {"type": "string"}},
            "ui_files": {"type": "array", "items": {"type": "string"}},
            "site_files": {"type": "array", "items": {"type": "string"}},
            "shell_files": {"type": "array", "items": {"type": "string"}},
            "js_files": {"type": "array", "items": {"type": "string"}},
            "asset_files": {"type": "array", "items": {"type": "string"}},
            "recommended_deploy": {"type": "string", "enum": ["deploy", "ui", "none"]},
        },
        "required": [
            "backend_files",
            "ui_files",
            "site_files",
            "shell_files",
            "js_files",
            "asset_files",
            "recommended_deploy",
        ],
    },
    role="Diff Classifier",
    model="flash",
)
log("Classified diff:", discovery)

review_buckets = []
if discovery["backend_files"]:
    review_buckets.append(("Backend & Daemon", discovery["backend_files"]))
if discovery["ui_files"]:
    review_buckets.append(("UI & Web", discovery["ui_files"]))
if discovery["site_files"]:
    review_buckets.append(("Site & Assets", discovery["site_files"]))
if discovery["shell_files"]:
    review_buckets.append(("Linux Shell", discovery["shell_files"]))

phase("2. Parallel Code Review")
review_findings = []
if review_buckets:
    reviews = await parallel(
        review_buckets,
        lambda b: agent(
            f"""Review ONLY the uncommitted diff for these {b[0]} files: {b[1]}.
Look for real bugs, Blood borrow/move issues, missing CORS OPTIONS routes, unserved static routes,
JS runtime/syntax bugs, broken SVGs, contrast regressions, or AGENTS.md invariant violations.
Ignore nitpicks and style preferences. Return only concrete actionable findings.""",
            schema={
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "file": {"type": "string"},
                        "severity": {"type": "string", "enum": ["high", "medium", "low"]},
                        "issue": {"type": "string"},
                        "fix": {"type": "string"},
                    },
                    "required": ["file", "severity", "issue", "fix"],
                },
            },
            role=f"Review: {b[0]}",
            type_name="research",
        ),
    )
    for bucket_findings in reviews:
        review_findings.extend(bucket_findings)
log(f"Review findings: {len(review_findings)}")

fixer = agent(
    "You are the FLESH verification, fix, and deploy engineer. Follow .agents/skills/ship-batch/SKILL.md and AGENTS.md strictly. Do not commit or push git unless instructed.",
    role="Verify & Fix Engineer",
)

if review_findings:
    phase("3. Fix Review Findings")
    fix_summary = await fixer(
        f"""Address all high and medium review findings (and trivial low ones) from Stage 2:
{review_findings}

Make clean targeted edits now. Do not run nix/blood builds yet — the next phase runs full checks and tests.""",
        schema={"type": "string"},
    )
    log("Review fixes:", fix_summary)

phase("4. Checks, Tests & Fix Loop")
green = False
last_check_report = {}
for attempt in range(1, max_fix_rounds + 1):
    last_check_report = await fixer(
        f"""Verification round {attempt}/{max_fix_rounds}.
Run all applicable checks and tests:
1. `node --check` on JS/MJS files: {discovery['js_files']}
2. XML/JSON syntax parse on SVG/JSON files: {discovery['asset_files']}
3. If shell_files non-empty ({discovery['shell_files']}): `cargo check --manifest-path apps/linux-shell/Cargo.toml`
4. `nix run --override-input nixpkgs nixpkgs .#fhs -- -c 'blood check && blood test pkg/a2ui pkg/project pkg/agents pkg/mesh apps/daemon'`

If ANYTHING fails, fix ALL reported errors in this turn and report passed=false with a concise summary so the next round re-verifies cleanly.
Only return passed=true if every command exited 0 with 0 failures.""",
        schema={
            "type": "object",
            "properties": {
                "passed": {"type": "boolean"},
                "summary": {"type": "string"},
                "test_counts": {"type": "string"},
            },
            "required": ["passed", "summary", "test_counts"],
        },
    )
    log(f"Round {attempt}:", last_check_report)
    if last_check_report["passed"]:
        green = True
        break

if not green:
    raise RuntimeError(f"Checks/tests still failing after {max_fix_rounds} rounds: {last_check_report}")

effective_deploy = discovery["recommended_deploy"] if deploy_mode == "auto" else deploy_mode

phase("5. Deploy & Smoke Check")
deploy_report = await fixer(
    f"""All checks and unit tests are green. Execute deployment now:
- effective_deploy = "{effective_deploy}"
  - If "deploy": run `./scripts/flesh-ctl.sh deploy`
  - If "ui": run `./scripts/flesh-ctl.sh ui`
  - If "none": skip flesh-ctl deploy
- deploy_site = {deploy_site}
  - ONLY if deploy_site is True: run `./scripts/deploy-site-k8s.sh`
- If effective_deploy != "none": verify `./scripts/flesh-ctl.sh status` and `curl -sf http://127.0.0.1:8787/api/health`, plus HTTP 200 on any new static assets in apps/web/.

Return the final ship report.""",
    schema={
        "type": "object",
        "properties": {
            "deployed": {"type": "string"},
            "healthy": {"type": "boolean"},
            "notes": {"type": "string"},
        },
        "required": ["deployed", "healthy", "notes"],
    },
)
del fixer
log("Deploy result:", deploy_report)
print(
    f"SHIP COMPLETE | review_findings={len(review_findings)} | tests={last_check_report['test_counts']} | deploy={deploy_report['deployed']} | healthy={deploy_report['healthy']}"
)
