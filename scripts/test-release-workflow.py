#!/usr/bin/env python3
"""Verify .github/workflows/release.yml gating, test coverage, and invariants.

Proves against a baseline release workflow (default: git HEAD or release/v0.3.2):
  - publish-release waits for every build and test job and refuses to publish
    when any job fails, is cancelled, or is skipped, or on default manual runs.
  - Every Blood and Cargo test that ran in the baseline runs exactly once on
    Linux and Windows afterwards, with Linux daemon batches bounded for memory.
  - Permissions, pinned action versions, macOS AppleDouble guard, and output
    archive names remain intact.

Run with --self-test to mutate copies of the workflow and verify every check
catches its corresponding breakage.
"""

from __future__ import annotations

import argparse
import copy
import glob
import itertools
import json
import os
import re
import shlex
import shutil
import stat
import subprocess
import sys
import tempfile
from collections import Counter
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_WORKFLOW = REPO_ROOT / ".github" / "workflows" / "release.yml"


def load_yaml_text(text: str, label: str = "<yaml>") -> dict[str, Any]:
    try:
        import yaml  # type: ignore

        data = yaml.safe_load(text)
        if not isinstance(data, dict):
            raise ValueError(f"{label}: top-level YAML is not a mapping")
        return data
    except ModuleNotFoundError:
        pass

    yq = shutil.which("yq")
    cmd = [yq, "-o=json", "."] if yq else ["nix", "shell", "nixpkgs#yq-go", "-c", "yq", "-o=json", "."]
    res = subprocess.run(cmd, input=text, text=True, capture_output=True)
    if res.returncode != 0:
        raise RuntimeError(f"Failed to parse {label} with yq: {res.stderr.strip()}")
    data = json.loads(res.stdout)
    if not isinstance(data, dict):
        raise ValueError(f"{label}: top-level YAML is not a mapping")
    return data


def dump_yaml_json(data: dict[str, Any]) -> str:
    # Valid JSON is valid YAML 1.2 (accepted by both yq and PyYAML).
    return json.dumps(data, indent=2) + "\n"


def get_on_block(doc: dict[str, Any]) -> dict[str, Any]:
    on_block = doc.get("on")
    if on_block is None:
        on_block = doc.get(True)
    if not isinstance(on_block, dict):
        raise AssertionError("Workflow is missing 'on' trigger block")
    return on_block


# ---------------------------------------------------------------------------
# Minimal GitHub Actions `if:` expression parser & evaluator
# ---------------------------------------------------------------------------

TOKEN_RE = re.compile(
    r"""
    \s*(?:
        (?P<OP>&&|\|\||==|!=|[()!])
      | '(?P<STR>(?:[^']|'')*)'
      | (?P<IDENT>[A-Za-z_][A-Za-z0-9_.-]*)
    )
    """,
    re.VERBOSE,
)


def tokenize_expr(expr: str) -> list[tuple[str, str]]:
    tokens: list[tuple[str, str]] = []
    pos = 0
    while pos < len(expr):
        if expr[pos].isspace():
            pos += 1
            continue
        m = TOKEN_RE.match(expr, pos)
        if not m:
            raise ValueError(f"Unexpected token in expression at {pos}: {expr[pos:]!r}")
        pos = m.end()
        if m.group("OP"):
            tokens.append(("OP", m.group("OP")))
        elif m.group("STR") is not None:
            tokens.append(("STR", m.group("STR").replace("''", "'")))
        else:
            tokens.append(("IDENT", m.group("IDENT")))
    return tokens


class ExprParser:
    def __init__(self, tokens: list[tuple[str, str]], ctx: dict[str, Any]):
        self.tokens = tokens
        self.pos = 0
        self.ctx = ctx
        self.called_funcs: set[str] = set()

    def peek(self) -> tuple[str, str] | None:
        return self.tokens[self.pos] if self.pos < len(self.tokens) else None

    def take(self, expected: tuple[str, str] | None = None) -> tuple[str, str]:
        tok = self.peek()
        if tok is None:
            raise ValueError("Unexpected end of expression")
        if expected is not None and tok != expected:
            raise ValueError(f"Expected {expected}, got {tok}")
        self.pos += 1
        return tok

    def parse(self) -> Any:
        val = self.parse_or()
        if self.peek() is not None:
            raise ValueError(f"Trailing tokens in expression: {self.tokens[self.pos:]}")
        return val

    def parse_or(self) -> Any:
        val = self.parse_and()
        while self.peek() == ("OP", "||"):
            self.take()
            rhs = self.parse_and()
            val = bool(val) or bool(rhs)
        return val

    def parse_and(self) -> Any:
        val = self.parse_cmp()
        while self.peek() == ("OP", "&&"):
            self.take()
            rhs = self.parse_cmp()
            val = bool(val) and bool(rhs)
        return val

    def parse_cmp(self) -> Any:
        val = self.parse_unary()
        while self.peek() in (("OP", "=="), ("OP", "!=")):
            _, op = self.take()
            rhs = self.parse_unary()
            val = (val == rhs) if op == "==" else (val != rhs)
        return val

    def parse_unary(self) -> Any:
        if self.peek() == ("OP", "!"):
            self.take()
            return not bool(self.parse_unary())
        return self.parse_primary()

    def parse_primary(self) -> Any:
        tok = self.peek()
        if tok is None:
            raise ValueError("Unexpected end of expression")
        if tok == ("OP", "("):
            self.take()
            val = self.parse_or()
            self.take(("OP", ")"))
            return val
        if tok[0] == "STR":
            self.take()
            return tok[1]
        if tok[0] == "IDENT":
            _, ident = self.take()
            if self.peek() == ("OP", "("):
                self.take()
                args: list[Any] = []
                if self.peek() != ("OP", ")"):
                    args.append(self.parse_or())
                self.take(("OP", ")"))
                self.called_funcs.add(ident)
                return self.call_func(ident, args)
            if ident == "true":
                return True
            if ident == "false":
                return False
            return self.resolve(ident)
        raise ValueError(f"Unexpected token {tok}")

    def call_func(self, name: str, args: list[Any]) -> Any:
        results = [v["result"] for v in self.ctx["needs"].values()]
        if name == "always":
            return True
        if name == "success":
            return all(r == "success" for r in results)
        if name == "failure":
            return any(r == "failure" for r in results)
        if name == "cancelled":
            return any(r == "cancelled" for r in results)
        raise ValueError(f"Unsupported function in if expression: {name}()")

    def resolve(self, path: str) -> Any:
        cur: Any = self.ctx
        for part in path.split("."):
            if isinstance(cur, dict) and part in cur:
                cur = cur[part]
            else:
                return None
        return cur


def eval_gha_if(expr: str, ctx: dict[str, Any]) -> tuple[bool, set[str]]:
    cleaned = expr.strip()
    if cleaned.startswith("${{") and cleaned.endswith("}}"):
        cleaned = cleaned[3:-2].strip()
    parser = ExprParser(tokenize_expr(cleaned), ctx)
    val = bool(parser.parse())
    return val, parser.called_funcs


# ---------------------------------------------------------------------------
# Test inventory extraction (executes Linux bash steps with a stub `blood`)
# ---------------------------------------------------------------------------

def list_blood_tests_in_dir(rel_dir: str) -> list[str]:
    files = sorted(glob.glob(str(REPO_ROOT / rel_dir / "*.blood")))
    names: list[str] = []
    for path in files:
        with open(path, encoding="utf-8") as fh:
            for line in fh:
                m = re.match(r'^\s*test "([^"]+)"', line)
                if m:
                    names.append(m.group(1))
    return names


def list_cargo_tests_in_linux_shell() -> list[str]:
    names: list[str] = []
    for path in sorted((REPO_ROOT / "apps" / "linux-shell" / "src").rglob("*.rs")):
        rel = path.relative_to(REPO_ROOT)
        lines = path.read_text(encoding="utf-8").splitlines()
        pending = False
        for line in lines:
            if re.match(r"^\s*#\[test\]", line):
                pending = True
                continue
            if pending:
                m = re.match(r"^\s*(?:pub\s+)?(?:async\s+)?fn\s+([A-Za-z0-9_]+)", line)
                if m:
                    names.append(f"{rel}::{m.group(1)}")
                    pending = False
    return names


def expand_matrix(job: dict[str, Any]) -> list[dict[str, Any]]:
    matrix = job.get("strategy", {}).get("matrix")
    if not isinstance(matrix, dict):
        return [{}]
    keys = [k for k in matrix.keys() if k not in ("include", "exclude")]
    if not keys:
        return [{}]
    values = [matrix[k] for k in keys]
    return [dict(zip(keys, combo)) for combo in itertools.product(*values)]


def substitute_matrix_vars(val: Any, combo: dict[str, Any]) -> str:
    text = str(val)
    for k, v in combo.items():
        text = text.replace(f"${{{{ matrix.{k} }}}}", str(v))
    return text


def runs_on_kind(runs_on: Any) -> str:
    if isinstance(runs_on, list):
        joined = " ".join(str(x).lower() for x in runs_on)
    else:
        joined = str(runs_on).lower()
    if "ubuntu" in joined or "linux" in joined:
        return "linux"
    if "windows" in joined:
        return "windows"
    if "macos" in joined:
        return "macos"
    return "other"


STUB_BLOOD = """#!/usr/bin/env python3
import glob, json, os, re, sys

if len(sys.argv) < 2 or sys.argv[1] != "test":
    sys.exit(0)

args = sys.argv[2:]
pkgs = []
filters = []
i = 0
while i < len(args):
    if args[i] == "-k":
        filters.append(args[i + 1])
        i += 2
    else:
        pkgs.append(args[i])
        i += 1

trace_path = os.environ["STUB_BLOOD_TRACE"]
job_label = os.environ["STUB_JOB_LABEL"]
records = []

if filters:
    if len(pkgs) != 1:
        sys.stderr.write(f"expected single package with -k, got {pkgs}\\n")
        sys.exit(2)
    pkg = pkgs[0]
    declared = []
    for path in sorted(glob.glob(os.path.join(pkg, "*.blood"))):
        with open(path, encoding="utf-8") as fh:
            for line in fh:
                m = re.match(r'^\\s*test "([^"]+)"', line)
                if m:
                    declared.append(m.group(1))
    declared_set = set(declared)
    for name in filters:
        if name not in declared_set:
            sys.stderr.write(f"filter {name!r} not found in {pkg}\\n")
            sys.exit(3)
        records.append({"job": job_label, "pkg": pkg, "test": name, "batch_size": len(filters)})
    count = len(filters)
else:
    count = 0
    for pkg in pkgs:
        for path in sorted(glob.glob(os.path.join(pkg, "*.blood"))):
            with open(path, encoding="utf-8") as fh:
                for line in fh:
                    m = re.match(r'^\\s*test "([^"]+)"', line)
                    if m:
                        records.append({"job": job_label, "pkg": pkg, "test": m.group(1), "batch_size": None})
                        count += 1

with open(trace_path, "a", encoding="utf-8") as out:
    for rec in records:
        out.write(json.dumps(rec) + "\\n")

print(f"picked={count} executed={count} passed={count} failed=0 skipped=0 refused=0")
"""


def extract_inventory(doc: dict[str, Any]) -> dict[str, Any]:
    jobs = doc.get("jobs", {})
    linux_blood: list[dict[str, Any]] = []
    linux_cargo: list[dict[str, Any]] = []
    windows_blood: list[dict[str, Any]] = []

    with tempfile.TemporaryDirectory(prefix="flesh-ci-verify-") as tmp:
        tmp_path = Path(tmp)
        bin_dir = tmp_path / "bin"
        bin_dir.mkdir()
        stub_path = bin_dir / "blood"
        stub_path.write_text(STUB_BLOOD, encoding="utf-8")
        stub_path.chmod(stub_path.stat().st_mode | stat.S_IXUSR)

        for job_id, job in jobs.items():
            kind = runs_on_kind(job.get("runs-on", ""))
            combos = expand_matrix(job)
            steps = job.get("steps", [])

            for combo in combos:
                suffix = (
                    f"[{','.join(f'{k}={v}' for k, v in combo.items())}]"
                    if combo
                    else ""
                )
                job_label = f"{job_id}{suffix}"

                if kind == "linux":
                    runner_temp = tmp_path / f"rt-{job_id}-{len(linux_blood)}-{suffix}"
                    runner_temp.mkdir(parents=True, exist_ok=True)
                    trace_file = runner_temp / "trace.jsonl"

                    for step in steps:
                        run_cmd = step.get("run")
                        if not isinstance(run_cmd, str):
                            continue
                        if "blood test" in run_cmd or "check_tests" in run_cmd:
                            env = os.environ.copy()
                            env["PATH"] = f"{bin_dir}:{env.get('PATH', '')}"
                            env["RUNNER_TEMP"] = str(runner_temp)
                            env["STUB_BLOOD_TRACE"] = str(trace_file)
                            env["STUB_JOB_LABEL"] = job_label
                            for ek, ev in (step.get("env") or {}).items():
                                env[ek] = substitute_matrix_vars(ev, combo)
                            script = substitute_matrix_vars(run_cmd, combo)
                            res = subprocess.run(
                                ["bash", "-eo", "pipefail", "-c", script],
                                cwd=REPO_ROOT,
                                env=env,
                                text=True,
                                capture_output=True,
                            )
                            if res.returncode != 0:
                                raise AssertionError(
                                    f"Linux test step failed in {job_label} "
                                    f"({step.get('name', '<unnamed>')}): "
                                    f"rc={res.returncode}\nstdout:\n{res.stdout}\nstderr:\n{res.stderr}"
                                )
                        if "cargo test" in run_cmd and "apps/linux-shell/Cargo.toml" in run_cmd:
                            for test_name in list_cargo_tests_in_linux_shell():
                                linux_cargo.append(
                                    {"job": job_label, "pkg": "apps/linux-shell", "test": test_name}
                                )

                    if trace_file.exists():
                        for line in trace_file.read_text(encoding="utf-8").splitlines():
                            if line.strip():
                                linux_blood.append(json.loads(line))

                elif kind == "windows":
                    for step in steps:
                        run_cmd = step.get("run")
                        if not isinstance(run_cmd, str):
                            continue
                        for raw_line in run_cmd.splitlines():
                            stripped = raw_line.strip()
                            if stripped.startswith("#"):
                                continue
                            if re.match(r"^blood(?:\.exe)?\s+test\b", stripped):
                                parts = shlex.split(stripped)
                                targets = [p for p in parts[2:] if not p.startswith("-")]
                                for target in targets:
                                    for name in list_blood_tests_in_dir(target):
                                        windows_blood.append(
                                            {"job": job_label, "pkg": target, "test": name}
                                        )

    return {
        "linux_blood": linux_blood,
        "linux_cargo": linux_cargo,
        "windows_blood": windows_blood,
    }


# ---------------------------------------------------------------------------
# Verification checks (Points 2, 3, and 5)
# ---------------------------------------------------------------------------

def verify_gating(doc: dict[str, Any]) -> None:
    jobs = doc.get("jobs", {})
    if "publish-release" not in jobs:
        raise AssertionError("Missing publish-release job")

    pub = jobs["publish-release"]
    needs_raw = pub.get("needs", [])
    needs = [needs_raw] if isinstance(needs_raw, str) else list(needs_raw)
    other_jobs = sorted(j for j in jobs if j != "publish-release")

    missing_needs = sorted(set(other_jobs) - set(needs))
    if missing_needs:
        raise AssertionError(f"publish-release.needs is missing jobs: {missing_needs}")

    # No test job may have a job-level `if:` or `continue-on-error: true`,
    # and no `blood test` step may have an `if:` or `continue-on-error: true`.
    for job_id, job in jobs.items():
        if job_id == "publish-release":
            continue
        steps = job.get("steps", [])
        runs_blood_test = any(
            isinstance(s.get("run"), str)
            and ("blood test" in s["run"] or "check_tests" in s["run"])
            for s in steps
        )
        if runs_blood_test or job_id.startswith("test-"):
            if "if" in job:
                raise AssertionError(f"Test job {job_id!r} must not have a job-level 'if' condition")
            if job.get("continue-on-error") is True:
                raise AssertionError(f"Test job {job_id!r} must not set continue-on-error: true")
            for step in steps:
                if isinstance(step.get("run"), str) and (
                    "blood test" in step["run"] or "check_tests" in step["run"]
                ):
                    if "if" in step:
                        raise AssertionError(
                            f"Test step in {job_id!r} must not have an 'if' condition"
                        )
                    if step.get("continue-on-error") is True:
                        raise AssertionError(
                            f"Test step in {job_id!r} must not set continue-on-error: true"
                        )

    if_expr = pub.get("if")
    if not isinstance(if_expr, str) or not if_expr.strip():
        raise AssertionError("publish-release must define an explicit 'if' expression")

    all_ok_needs = {j: {"result": "success"} for j in needs}

    # 1. Manual dispatch default (publish=false) must NOT publish.
    val, funcs = eval_gha_if(
        if_expr,
        {
            "github": {"event_name": "workflow_dispatch"},
            "inputs": {"publish": False},
            "needs": all_ok_needs,
        },
    )
    forbidden = funcs & {"always", "failure", "cancelled"}
    if forbidden:
        raise AssertionError(f"publish-release.if must not call {sorted(forbidden)}")
    if val:
        raise AssertionError("publish-release must NOT run for workflow_dispatch with publish=false")

    # 2. Tag push and manual publish=true must run when all jobs succeed.
    for event_name, publish_flag in (("push", False), ("workflow_dispatch", True)):
        val, _ = eval_gha_if(
            if_expr,
            {
                "github": {"event_name": event_name},
                "inputs": {"publish": publish_flag},
                "needs": all_ok_needs,
            },
        )
        if not val:
            raise AssertionError(
                f"publish-release failed to run when all jobs succeeded "
                f"(event={event_name}, publish={publish_flag})"
            )

    # 3. Every needed job failing, cancelled, or skipped MUST block publishing
    #    in the explicit expression itself (not just via implicit defaults).
    for job_id in other_jobs:
        for bad_result in ("failure", "cancelled", "skipped"):
            bad_needs = copy.deepcopy(all_ok_needs)
            bad_needs[job_id]["result"] = bad_result
            for event_name, publish_flag in (("push", False), ("workflow_dispatch", True)):
                val, _ = eval_gha_if(
                    if_expr,
                    {
                        "github": {"event_name": event_name},
                        "inputs": {"publish": publish_flag},
                        "needs": bad_needs,
                    },
                )
                if val:
                    raise AssertionError(
                        f"publish-release.if allowed publishing when {job_id}={bad_result} "
                        f"(event={event_name}, publish={publish_flag})"
                    )


def verify_test_coverage(
    before_inv: dict[str, Any], after_inv: dict[str, Any]
) -> None:
    for suite in ("linux_blood", "linux_cargo", "windows_blood"):
        before_counts = Counter((r["pkg"], r["test"]) for r in before_inv[suite])
        after_counts = Counter((r["pkg"], r["test"]) for r in after_inv[suite])

        missing = sorted(set(before_counts) - set(after_counts))
        extra = sorted(set(after_counts) - set(before_counts))
        dups = sorted(k for k, c in after_counts.items() if c != 1)

        if missing:
            raise AssertionError(f"{suite}: missing {len(missing)} tests: {missing[:5]}")
        if extra:
            raise AssertionError(f"{suite}: unexpected {len(extra)} extra tests: {extra[:5]}")
        if dups:
            raise AssertionError(
                f"{suite}: {len(dups)} tests did not run exactly once: "
                f"{[(k, after_counts[k]) for k in dups[:5]]}"
            )
        if before_counts != after_counts:
            raise AssertionError(f"{suite}: before/after counts differ")

    # Verify bounded-group memory limits on Linux daemon tests.
    daemon_declared = list_blood_tests_in_dir("apps/daemon")
    large_fixture_tests = set(daemon_declared[30:36])  # cases 31-36 (1-indexed)
    daemon_records = [r for r in after_inv["linux_blood"] if r["pkg"] == "apps/daemon"]
    if not daemon_records:
        raise AssertionError("No Linux daemon tests recorded")
    for rec in daemon_records:
        bs = rec.get("batch_size")
        if bs is None or bs > 6:
            raise AssertionError(
                f"Linux daemon test {rec['test']!r} ran in unbounded/oversized batch ({bs})"
            )
        if rec["test"] in large_fixture_tests and bs > 3:
            raise AssertionError(
                f"Large-fixture daemon test {rec['test']!r} ran in batch of {bs} (> 3)"
            )


def verify_invariants(before_doc: dict[str, Any], after_doc: dict[str, Any]) -> None:
    # 1. Manual runs publish nothing by default.
    on_block = get_on_block(after_doc)
    publish_input = on_block["workflow_dispatch"]["inputs"]["publish"]
    if publish_input.get("default") is not False:
        raise AssertionError(f"workflow_dispatch publish default must be false, got {publish_input}")

    # 2. Permissions preserved.
    if after_doc.get("permissions") != {"contents": "read"}:
        raise AssertionError(f"Top-level permissions changed: {after_doc.get('permissions')}")
    for job_id, job in after_doc["jobs"].items():
        perms = job.get("permissions")
        if job_id == "publish-release":
            if perms != {"contents": "write"}:
                raise AssertionError(f"publish-release permissions changed: {perms}")
        elif perms is not None and perms != {"contents": "read"}:
            raise AssertionError(f"Job {job_id!r} escalated permissions: {perms}")

    # 3. Pinned action versions unchanged.
    def collect_uses(doc: dict[str, Any]) -> set[str]:
        found: set[str] = set()
        for job in doc.get("jobs", {}).values():
            for step in job.get("steps", []):
                if "uses" in step:
                    found.add(step["uses"])
        return found

    before_uses = collect_uses(before_doc)
    after_uses = collect_uses(after_doc)
    if after_uses != before_uses:
        raise AssertionError(f"Action versions changed: before={sorted(before_uses)} after={sorted(after_uses)}")

    # 4. macOS AppleDouble cleaning and guard preserved.
    mac_steps = "\n".join(
        s.get("run", "") for s in after_doc["jobs"]["build-macos-arm64"]["steps"]
    )
    if "COPYFILE_DISABLE=1" not in mac_steps or r"/(^|\/)\._/" not in mac_steps:
        raise AssertionError("macOS AppleDouble cleaning/guard missing in build-macos-arm64")

    # 5. Published archive names preserved.
    all_runs = "\n".join(
        s.get("run", "")
        for job in after_doc["jobs"].values()
        for s in job.get("steps", [])
    )
    for filename in (
        "artifacts/flesh-${VER}-macos-arm64.tar.gz",
        "artifacts/FLESH-${VER}-macos-arm64.dmg",
        "artifacts/flesh-${VER}-linux-x86_64.tar.gz",
        "artifacts/flesh-$ver-windows-x86_64.zip",
    ):
        if filename not in all_runs:
            raise AssertionError(f"Expected published archive name missing: {filename}")

    # 6. `blood check` still runs on Linux, macOS, and Windows.
    for platform in ("linux", "macos", "windows"):
        found = any(
            runs_on_kind(job.get("runs-on", "")) == platform
            and any(
                isinstance(step.get("run"), str) and re.search(r"\bblood\s+check\b", step["run"])
                for step in job.get("steps", [])
            )
            for job in after_doc["jobs"].values()
        )
        if not found:
            raise AssertionError(f"Missing 'blood check' on {platform}")


def verify_all(
    before_doc: dict[str, Any],
    after_doc: dict[str, Any],
    before_inv: dict[str, Any] | None = None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    if before_inv is None:
        before_inv = extract_inventory(before_doc)
    after_inv = extract_inventory(after_doc)
    verify_gating(after_doc)
    verify_test_coverage(before_inv, after_inv)
    verify_invariants(before_doc, after_doc)
    return before_inv, after_inv


# ---------------------------------------------------------------------------
# Self-test: break copies of the workflow and confirm every check catches it
# ---------------------------------------------------------------------------

def run_self_test(before_doc: dict[str, Any], after_doc: dict[str, Any]) -> None:
    before_inv = extract_inventory(before_doc)

    # Sanity: unmodified candidate must pass.
    verify_all(before_doc, after_doc, before_inv=before_inv)

    mutations: list[tuple[str, Any]] = []

    def mutate_drop_need(d: dict[str, Any]) -> None:
        d["jobs"]["publish-release"]["needs"].remove("test-linux-daemon")

    def mutate_allow_skipped(d: dict[str, Any]) -> None:
        d["jobs"]["publish-release"]["if"] = d["jobs"]["publish-release"]["if"].replace(
            "&& needs.test-linux-packages.result == 'success'", ""
        )

    def mutate_allow_skipped_only(d: dict[str, Any]) -> None:
        d["jobs"]["publish-release"]["if"] = d["jobs"]["publish-release"]["if"].replace(
            "needs.test-linux-packages.result == 'success'",
            "(needs.test-linux-packages.result == 'success' || needs.test-linux-packages.result == 'skipped')",
        )

    def mutate_use_always(d: dict[str, Any]) -> None:
        d["jobs"]["publish-release"]["if"] = "always() && github.event_name == 'push'"

    def mutate_conditional_test_job(d: dict[str, Any]) -> None:
        d["jobs"]["test-windows-x86_64"]["if"] = "github.event_name == 'push'"

    def mutate_missing_shard(d: dict[str, Any]) -> None:
        d["jobs"]["test-linux-daemon"]["strategy"]["matrix"]["shard"] = [1]

    def mutate_duplicate_shard(d: dict[str, Any]) -> None:
        d["jobs"]["test-linux-daemon"]["strategy"]["matrix"]["shard"] = [1, 2, 2]

    def mutate_missing_linux_pkg(d: dict[str, Any]) -> None:
        for step in d["jobs"]["test-linux-packages"]["steps"]:
            if "pkg/mesh" in step.get("run", ""):
                step["run"] = step["run"].replace(" pkg/mesh", "")

    def mutate_duplicate_linux_pkg(d: dict[str, Any]) -> None:
        for step in d["jobs"]["test-linux-packages"]["steps"]:
            if "pkg/a2ui" in step.get("run", ""):
                step["run"] = step["run"].replace("pkg/a2ui", "pkg/a2ui pkg/a2ui")

    def mutate_oversized_daemon_batch(d: dict[str, Any]) -> None:
        for step in d["jobs"]["test-linux-daemon"]["steps"]:
            if "size=6" in step.get("run", ""):
                step["run"] = step["run"].replace("size=6", "size=12")

    def mutate_drop_large_fixture_cap(d: dict[str, Any]) -> None:
        for step in d["jobs"]["test-linux-daemon"]["steps"]:
            if "i == 30 || i == 33" in step.get("run", ""):
                step["run"] = step["run"].replace("if ((i == 30 || i == 33)); then size=3; fi", "")

    def mutate_missing_windows_daemon(d: dict[str, Any]) -> None:
        for step in d["jobs"]["test-windows-x86_64"]["steps"]:
            if "apps/daemon" in step.get("run", ""):
                step["run"] = step["run"].replace(" apps/daemon", "")

    def mutate_default_publish_true(d: dict[str, Any]) -> None:
        get_on_block(d)["workflow_dispatch"]["inputs"]["publish"]["default"] = True

    def mutate_drop_appledouble_guard(d: dict[str, Any]) -> None:
        for step in d["jobs"]["build-macos-arm64"]["steps"]:
            if "COPYFILE_DISABLE=1" in step.get("run", ""):
                step["run"] = step["run"].replace(r"/(^|\/)\._/", "/NEVER/")

    def mutate_escalate_permissions(d: dict[str, Any]) -> None:
        d["jobs"]["test-linux-packages"]["permissions"] = {"contents": "write"}

    mutations = [
        ("drop-need", mutate_drop_need),
        ("allow-skipped", mutate_allow_skipped),
        ("allow-skipped-only", mutate_allow_skipped_only),
        ("use-always", mutate_use_always),
        ("conditional-test-job", mutate_conditional_test_job),
        ("missing-linux-shard", mutate_missing_shard),
        ("duplicate-linux-shard", mutate_duplicate_shard),
        ("missing-linux-package", mutate_missing_linux_pkg),
        ("duplicate-linux-package", mutate_duplicate_linux_pkg),
        ("oversized-daemon-batch", mutate_oversized_daemon_batch),
        ("drop-large-fixture-cap", mutate_drop_large_fixture_cap),
        ("missing-windows-daemon", mutate_missing_windows_daemon),
        ("default-publish-true", mutate_default_publish_true),
        ("drop-macos-appledouble-guard", mutate_drop_appledouble_guard),
        ("escalate-job-permissions", mutate_escalate_permissions),
    ]

    with tempfile.TemporaryDirectory(prefix="flesh-ci-mut-") as tmp:
        for name, mutator in mutations:
            broken = copy.deepcopy(after_doc)
            mutator(broken)
            copy_path = Path(tmp) / f"{name}.yml"
            copy_path.write_text(dump_yaml_json(broken), encoding="utf-8")
            reloaded = load_yaml_text(copy_path.read_text(encoding="utf-8"), str(copy_path))
            try:
                verify_all(before_doc, reloaded, before_inv=before_inv)
            except AssertionError as exc:
                print(f"CAUGHT {name}: {exc}")
            else:
                raise SystemExit(f"SELF-TEST FAILED: mutation {name!r} was NOT caught!")

    print(f"Self-test passed: all {len(mutations)} workflow breakages caught.")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--workflow", type=Path, default=DEFAULT_WORKFLOW)
    ap.add_argument("--baseline-ref", default="release/v0.3.2")
    ap.add_argument("--list", action="store_true", help="Print full before/after test listing")
    ap.add_argument("--self-test", action="store_true", help="Break copies of the workflow and assert detection")
    args = ap.parse_args()

    base_res = subprocess.run(
        ["git", "-C", str(REPO_ROOT), "show", f"{args.baseline_ref}:.github/workflows/release.yml"],
        text=True,
        capture_output=True,
    )
    if base_res.returncode != 0:
        raise SystemExit(f"Failed to read baseline {args.baseline_ref}: {base_res.stderr.strip()}")

    before_doc = load_yaml_text(base_res.stdout, f"{args.baseline_ref}:.github/workflows/release.yml")
    after_doc = load_yaml_text(args.workflow.read_text(encoding="utf-8"), str(args.workflow))

    before_inv, after_inv = verify_all(before_doc, after_doc)

    print("Release workflow verification summary:")
    for suite in ("linux_blood", "linux_cargo", "windows_blood"):
        b_jobs = Counter(r["job"] for r in before_inv[suite])
        a_jobs = Counter(r["job"] for r in after_inv[suite])
        b_pkgs = Counter(r["pkg"] for r in before_inv[suite])
        a_pkgs = Counter(r["pkg"] for r in after_inv[suite])
        print(
            f"  {suite}: before={len(before_inv[suite])} {dict(sorted(b_jobs.items()))} "
            f"-> after={len(after_inv[suite])} {dict(sorted(a_jobs.items()))}"
        )
        pkg_summary = ", ".join(
            f"{pkg}:{b_pkgs[pkg]}->{a_pkgs[pkg]}" for pkg in sorted(set(b_pkgs) | set(a_pkgs))
        )
        print(f"    packages: {pkg_summary}")

    per_job_batches: dict[str, list[int]] = {}
    for job in sorted({r["job"] for r in after_inv["linux_blood"] if r["pkg"] == "apps/daemon"}):
        # Group contiguous runs by looking at records in order.
        recs = [r for r in after_inv["linux_blood"] if r["pkg"] == "apps/daemon" and r["job"] == job]
        sizes: list[int] = []
        idx = 0
        while idx < len(recs):
            bs = recs[idx]["batch_size"]
            sizes.append(bs)
            idx += bs
        per_job_batches[job] = sizes
    print(f"  linux daemon bounded batches: {per_job_batches}")

    if args.list:
        for suite in ("linux_blood", "linux_cargo", "windows_blood"):
            print(f"\n--- {suite} BEFORE ({len(before_inv[suite])}) ---")
            for idx, rec in enumerate(before_inv[suite], 1):
                print(f"  {idx:3d}. [{rec['job']}] {rec['pkg']} :: {rec['test']}")
            print(f"\n--- {suite} AFTER ({len(after_inv[suite])}) ---")
            for idx, rec in enumerate(after_inv[suite], 1):
                print(f"  {idx:3d}. [{rec['job']}] {rec['pkg']} :: {rec['test']}")

    if args.self_test:
        print()
        run_self_test(before_doc, after_doc)

    print("OK: release workflow gating, test coverage, and invariants verified.")


if __name__ == "__main__":
    main()
