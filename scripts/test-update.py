#!/usr/bin/env python3
"""Exercise the shipped updater against local releases, real sockets and fake service managers."""
import hashlib
import http.client
import json
import os
from pathlib import Path
import shutil
import signal
import socket
import subprocess
import sys
import tarfile
import tempfile
import time
import unittest

ROOT = Path(__file__).resolve().parents[1]
SOURCE = Path(sys.argv.pop(1)) if len(sys.argv) > 1 and not sys.argv[1].startswith('-') else None
INSTALLER = (SOURCE / "install.sh" if SOURCE else ROOT / "site/install.sh").read_text()
CLI = (SOURCE / "flesh" if SOURCE else ROOT / "scripts/flesh").read_text()

SERVER = '''
import http.server, json, os, signal, sys, time
from pathlib import Path
home = Path(os.environ["HOME"])
version = sys.argv[1]
class Health(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.end_headers()
        self.wfile.write(json.dumps({"ok": True, "daemon_version": version}).encode())
    def log_message(self, *args): pass
def stop(*args):
    if (home/"loaded").exists():
        time.sleep(0.45)
        (home/"loaded").unlink()
    (home/"terminated").touch()
    sys.exit(0)
signal.signal(signal.SIGTERM, stop)
if version == "slow":
    time.sleep(1.0)
    version = "2.0.0"
if version == "silent": sys.exit(0)
http.server.HTTPServer(("127.0.0.1", int(os.environ["FLESH_PORT"])), Health).serve_forever()
'''

MANAGER = '''
echo "$0 $*" >> "$HOME/calls"
[ "$MODE" != direct ] || exit 1
case "$1" in --user) shift;; esac
case "$1" in
    print) [ -e "$HOME/loaded" ]; exit $? ;;
    is-active) [ "$MODE" = active ]; exit $? ;;
    bootout)
        [ -e "$HOME/loaded" ] || exit 3
        kill -TERM "$(cat "$HOME/loaded")"
        exit 0 ;;
    bootstrap|restart|start|kickstart)
        [ "$MODE" != fail ] || exit 42
        if [ -e "$HOME/fail-once" ]; then rm "$HOME/fail-once"; exit 42; fi
        [ ! -e "$HOME/loaded" ] || exit 43
        "$HOME/.local/bin/flesh-daemon" --port "$FLESH_PORT" >"$HOME/log" 2>&1 </dev/null & ;;
esac
exit 0
'''

CURL = '''
for arg do
    case "$arg" in
        "http://127.0.0.1:$FLESH_PORT/"*) exec "$REAL_CURL" -q --noproxy '*' "$@" ;;
        https://flesh.sh/install.sh) file="$HOME/install.sh" ;;
        https://github.com/*/releases/download/*) file="$HOME/${arg##*/}" ;;
        https://api.github.com/*) echo '{"tag_name":"v2.0.0"}'; exit 0 ;;
    esac
done
[ -n "${file:-}" ] || exit 2
case "$1" in -*I*) echo "Content-Length: 42"; exit 0;; esac
while [ "$#" -gt 0 ]; do
    if [ "$1" = -o ]; then cp "$file" "$2"; exit $?; fi
    shift
done
cat "$file"
'''


def script(path, body):
    path.write_text("#!/bin/sh\n" + body)
    path.chmod(0o755)


class Update(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        home = self.home = Path(tmp.name)
        self.marker = home / ".flesh/.version"
        self.marker.parent.mkdir()
        self.marker.write_text("1.0.0\n")
        self.cli = home / ".local/bin/flesh"
        self.cli.parent.mkdir(parents=True)
        self.cli.write_text(CLI)
        self.cli.chmod(0o755)
        # Even a writable /Applications must never be selected on a Mac.
        installer = INSTALLER.replace('"/Applications', '"$HOME/absent/Applications')
        (home / "install.sh").write_text(installer.replace('/etc/NIXOS', '"$HOME/NIXOS"'))
        (home / "server.py").write_text(SERVER)
        shutil.copy(sys.executable, home / "flesh-daemon")
        (home / ".config/flesh/mesh").mkdir(parents=True)
        (home / ".config/flesh/mesh/owner.header").write_text("fixture")
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            self.port = sock.getsockname()[1]
        assert self.port > 1024 and self.port != 8787
        fake = home / "mock"
        fake.mkdir()
        self.env = dict(HOME=str(home), TMPDIR=str(home), PATH=str(fake) + ":" + os.environ["PATH"],
                        FLESH_PORT=str(self.port), FLESH_NO_GORE="1", LC_ALL="C", MODE="ok",
                        REAL_CURL=shutil.which("curl"), PLATFORM="Linux", REPLY="2.0.0")
        for cmd in ("pkill", "pgrep", "tailscale", "xattr", "update-desktop-database"):
            script(fake / cmd, "exit 0")
        for cmd in ("systemctl", "launchctl"):
            script(fake / cmd, MANAGER)
        script(fake / "curl", CURL)
        script(fake / "uname", '''case "$1:$PLATFORM" in
            -s:*) echo "$PLATFORM";; -m:Darwin) echo arm64;; *) echo x86_64;; esac''')
        for target in ("linux-x86_64", "macos-arm64"):
            root = home / target
            mac = target.startswith("macos")
            binary = root / ("FLESH.app/Contents/MacOS" if mac else "bin")
            binary.mkdir(parents=True)
            script(binary / "flesh-daemon", 'exec "$HOME/flesh-daemon" "$HOME/server.py" "$REPLY"')
            if not mac:
                script(binary / "flesh-desktop", """
                    if [ -f "$HOME/NIXOS" ]; then
                        case "${NIX_LD_LIBRARY_PATH:-}" in *desktop-libs/lib-1/lib*) ;; *) exit 1 ;; esac
                    fi
                    echo "flesh-desktop 2.0.0" """)
            shutil.copy(self.cli, (root if mac else binary) / "flesh")
            (root / "web").mkdir()
            (root / "icon.svg").touch()
            archive = home / f"flesh-2.0.0-{target}.tar.gz"
            with tarfile.open(archive, "w:gz") as tar:
                tar.add(root, arcname=".")
            with (home / "SHA256SUMS.txt").open("a") as sums:
                sums.write(hashlib.sha256(archive.read_bytes()).hexdigest() + "  " + archive.name + "\n")

    def holder(self, name="flesh-daemon", managed=False):
        if name != "flesh-daemon":
            shutil.copy(sys.executable, self.home / name)
        p = subprocess.Popen([self.home / name, self.home / "server.py", "1.0.0"], env=self.env)
        self.addCleanup(p.wait, 3)
        self.addCleanup(p.kill)
        if managed:
            (self.home / "loaded").write_text(str(p.pid))
        for _ in range(100):
            with socket.socket() as s:
                if not s.connect_ex(("127.0.0.1", self.port)):
                    return p
            time.sleep(.02)
        self.fail("fixture did not bind")

    def invoke(self, *args, success=True):
        cmd = [self.cli, *args] if args else ["sh", self.home / "install.sh", "--yes", "--version", "2.0.0"]
        p = subprocess.Popen(cmd, cwd=self.home, env=self.env, stdout=subprocess.PIPE,
                             stderr=subprocess.STDOUT, text=True, start_new_session=True)
        def cleanup():
            try:
                os.killpg(p.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            p.wait()
        self.addCleanup(cleanup)
        output = p.communicate(timeout=28)[0]
        if os.getenv("SHOW_UPDATE_OUTPUT"):
            print(self._testMethodName, args, p.returncode, output, flush=True)
        self.assertEqual(p.returncode == 0, success, output)
        if not success:
            self.assertNotIn("updated to", output)
            self.assertNotIn("Started ", output)
        return output

    @unittest.skipIf(SOURCE, "baseline predates the shared checks")
    def test_standalone_checks_match(self):
        def checks(text):
            return text.split("# >>> Local daemon checks")[1].split("# <<< Local daemon checks")[0]
        self.assertEqual(checks(CLI), checks(INSTALLER))

    def test_preview(self):
        self.assertIn("DRY-RUN", self.invoke("update", "--dry-run"))
        self.assertEqual(self.marker.read_text().strip(), "1.0.0")
        self.assertFalse((self.home / ".flesh/.version.pending").exists())
        if (self.home / "calls").exists():
            self.assertNotIn("restart", (self.home / "calls").read_text())

    def test_managed_bad_checksum(self):
        old = self.holder()
        (self.home / "flesh-2.0.0-linux-x86_64.tar.gz").write_bytes(b"damaged")
        output = self.invoke("update", "--managed", "--version", "2.0.0", success=False)
        self.assertIn("unchanged and running", output)
        self.assertIsNone(old.poll())
        self.assertFalse(list(self.marker.parent.glob(".rollback.*")))

    def test_success(self):
        self.assertIn("updated to v2.0.0", self.invoke("update"))
        self.assertEqual(self.marker.read_text().strip(), "2.0.0")
        self.assertIn("already up to date", self.invoke("update"))

    def source_unit(self):
        unit = self.home / ".config/systemd/user/flesh-daemon.service"
        unit.parent.mkdir(parents=True)
        args = f"--endpoint https://example.invalid:{self.port} /checkout"
        unit.write_text(f"[Service]\nExecStart=/checkout/flesh-daemon --port {self.port} "
                        f"--web-root /checkout/apps/web {args}\n")
        return unit, args

    def test_source_service(self):
        unit, args = self.source_unit()
        self.invoke("update")
        expected = (f"ExecStart={self.home}/.flesh/bin/flesh-daemon --port {self.port} "
                    f"--web-root {self.home}/.flesh/web {args}")
        self.assertIn(expected, unit.read_text().splitlines())
        self.invoke("update", "--force")
        self.assertIn(expected, unit.read_text().splitlines())

    def running_install(self):
        self.env["MODE"] = "active"
        self.holder()
        root = self.marker.parent
        (root / "web").mkdir()
        (root / "web/index.html").write_text("previous")
        (root / "bin").mkdir()
        daemon = root / "bin/flesh-daemon"
        script(daemon, 'exec "$HOME/flesh-daemon" "$HOME/server.py" 1.0.0')
        (self.cli.parent / "flesh-daemon").symlink_to(daemon)
        unit, _ = self.source_unit()
        return unit, unit.read_text()

    def check_restored(self, unit, original):
        output = self.invoke("update", success=False)
        self.assertIn("Restored FLESH v1.0.0", output)
        self.assertEqual(self.marker.read_text(), "1.0.0\n")
        self.assertFalse(self.marker.with_name(".version.pending").exists())
        self.assertEqual((self.marker.parent / "web/index.html").read_text(), "previous")
        self.assertEqual(unit.read_text(), original)
        client = http.client.HTTPConnection("127.0.0.1", self.port, timeout=2)
        self.addCleanup(client.close)
        client.request("GET", "/api/health")
        self.assertEqual(json.load(client.getresponse())["daemon_version"], "1.0.0")

    def test_restore_after_restart_failure(self):
        unit, original = self.running_install()
        (self.home / "fail-once").touch()
        self.check_restored(unit, original)
        self.assertIn("updated to v2.0.0", self.invoke("update"))

    def test_restore_after_partial_copy(self):
        unit, original = self.running_install()
        script(self.home / "mock/install", "exit 32")
        self.check_restored(unit, original)
        self.assertFalse((self.home / "terminated").exists())

    def test_nix_desktop(self):
        (self.home / "NIXOS").touch()
        (self.marker.parent / "desktop-libs/lib-1/lib").mkdir(parents=True)
        self.assertIn("existing Nix desktop libraries", self.invoke("update"))
        app = self.cli.parent / "flesh-desktop"
        self.assertEqual(subprocess.check_output([app, "--version"], env=self.env, text=True).strip(),
                         "flesh-desktop 2.0.0")

    def test_legacy_nix_launcher(self):
        # The public installer copied web and the CLI but kept the old window.
        desktop = self.marker.parent / "web/.linux/flesh-desktop"
        desktop.parent.mkdir(parents=True)
        (self.marker.parent / "desktop-libs/lib-1/lib").mkdir(parents=True)
        script(desktop, 'case "$NIX_LD_LIBRARY_PATH" in *desktop-libs/lib-1/lib*) exit 0 ;; *) exit 1 ;; esac')
        previous = self.cli.parent / "flesh-desktop"
        script(previous, "exit 0")
        pinned = hashlib.sha256(desktop.read_bytes()).hexdigest()
        self.cli.write_text(CLI.replace("/etc/NIXOS", '"$HOME"').replace("@LINUX_DESKTOP_SHA256@", pinned))
        self.assertIn(str(desktop), self.invoke("--dry-run"))
        script(desktop, 'touch "$HOME/unverified"')
        self.assertIn(str(previous), self.invoke("--dry-run"))
        self.assertFalse((self.home / "unverified").exists())

    def test_first_direct(self):
        self.cli.unlink()
        self.marker.unlink()
        self.env["MODE"] = "direct"
        out = self.invoke()
        self.assertIn("v2.0.0 installed", out)
        self.assertIn("online at", out)
        self.assertNotIn("Started Linux", out)
        self.assertEqual(self.marker.read_text().strip(), "2.0.0")

    def restart_failure(self, manager):
        self.env["MODE"] = "fail"
        out = self.invoke("update", success=False)
        self.assertIn(manager, out)
        self.assertIn("flesh daemon restart", out)
        self.assertEqual(self.marker.read_text().strip(), "1.0.0")

    def test_systemd_failure(self):
        self.restart_failure("systemctl --user restart")

    def test_bootstrap_failure(self):
        self.env["PLATFORM"] = "Darwin"
        self.restart_failure("launchctl bootstrap")

    def test_stale(self):
        self.env["REPLY"] = "1.0.0"
        out = self.invoke("update", success=False)
        self.assertIn("installed but not running", out)
        self.assertEqual(self.marker.read_text().strip(), "1.0.0")
        for args in (("status",), ("update", "--check")):
            out = self.invoke(*args, success=args[0] == "status")
            self.assertIn("warn:", out)
            self.assertIn("v1.0.0", out)
            self.assertNotIn("up to date", out)
        self.env["REPLY"] = "2.0.0"
        self.invoke("daemon", "restart")
        self.assertIn("already up to date", self.invoke("update"))

    def test_no_answer(self):
        self.env["REPLY"] = "silent"
        self.assertIn("installed but not running", self.invoke("update", success=False))
        self.assertEqual(self.marker.read_text().strip(), "1.0.0")

    def test_stray(self):
        self.holder()
        self.invoke("update")
        self.assertTrue((self.home / "terminated").exists())

    def test_foreign(self):
        p = self.holder("other-server")
        out = self.invoke("update", success=False)
        self.assertIn(str(p.pid), out)
        self.assertIn("other-server", out)
        self.assertIsNone(p.poll())

    def test_other_user(self):
        self.env["PLATFORM"] = "Darwin"
        p = self.holder()
        # Simulate macOS lsof output and a daemon owned by another user.
        script(self.home / "mock/lsof", f'echo p{p.pid}\necho n127.0.0.1:{self.port}')
        script(self.home / "mock/ps", 'case "$4" in uid=) echo 999999;; *) echo flesh-daemon;; esac')
        out = self.invoke("update", success=False)
        self.assertIn(f"PID {p.pid}", out)
        self.assertIsNone(p.poll())

    def test_launchd(self):
        self.env["PLATFORM"] = "Darwin"
        self.holder(managed=True)
        out = self.invoke("update")
        self.assertIn("Started macOS", out)
        self.assertIn("online at", out)
        self.assertFalse((self.home / "loaded").exists())

    def test_slow(self):
        self.env["REPLY"] = "slow"
        self.assertIn("updated to v2.0.0", self.invoke("update"))

    def test_offline_current(self):
        self.marker.write_text("2.0.0\n")
        script(self.cli.parent / "flesh-daemon", 'exec "$HOME/flesh-daemon" "$HOME/server.py" "$REPLY"')
        self.assertNotIn("up to date", self.invoke("update"))
        self.assertIn("already up to date", self.invoke("update"))

    def test_false_marker(self):
        self.marker.write_text("2.0.0\n")
        script(self.cli.parent / "flesh-daemon", 'exec "$HOME/flesh-daemon" "$HOME/server.py" "$REPLY"')
        old = self.holder()
        self.assertIn("warn:", self.invoke("status"))
        self.assertIn("daemon_version=2.0.0", self.invoke("update", "--dry-run"))
        self.assertIsNone(old.poll())
        self.assertNotIn("up to date", self.invoke("update"))
        self.assertIn("already up to date", self.invoke("update"))


if __name__ == "__main__":
    unittest.main(verbosity=2)
