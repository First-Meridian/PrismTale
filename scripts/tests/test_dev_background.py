"""Windows lifecycle integration checks, using a disposable database and owner."""

import json
import importlib.util
import os
from pathlib import Path
import re
import socket
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.request

from cryptography.fernet import Fernet

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts/dev_background.py"
HTTP = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def eventually(check, seconds=25):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        try:
            if check():
                return
        except (OSError, ValueError, KeyError):
            pass
        time.sleep(0.3)
    raise AssertionError("Timed out waiting for lifecycle transition")


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def responds(port, path="/"):
    with HTTP.open(f"http://127.0.0.1:{port}{path}", timeout=1) as response:
        return response.status == 200


def closed(port):
    with socket.socket() as sock:
        return sock.connect_ex(("127.0.0.1", port)) != 0


def visible_console_hosts(root_pid):
    script = r"""
$ErrorActionPreference = 'Stop'
$entries = @(Get-CimInstance Win32_Process)
$ids = [System.Collections.Generic.HashSet[uint32]]::new()
[void]$ids.Add([uint32]%d)
do {
    $before = $ids.Count
    foreach ($entry in $entries) {
        if ($ids.Contains([uint32]$entry.ParentProcessId)) {
            [void]$ids.Add([uint32]$entry.ProcessId)
        }
    }
} while ($ids.Count -gt $before)
$hosts = @($entries | Where-Object {
    $ids.Contains([uint32]$_.ProcessId) -and $_.Name -in @('conhost.exe', 'OpenConsole.exe')
})
@($hosts | Where-Object {
    $process = Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue
    $process -and $process.MainWindowHandle -ne 0
} | Select-Object ProcessId,ParentProcessId,Name) | ConvertTo-Json -Compress
""" % root_pid
    result = subprocess.run(
        ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script],
        capture_output=True, text=True, check=True, timeout=15,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    return json.loads(result.stdout) if result.stdout.strip() else []


@unittest.skipUnless(sys.platform == "win32", "Windows lifecycle only")
class BackgroundLifecycle(unittest.TestCase):
    def test_reload_recovery_and_owner_exit(self):
        (ROOT / "out").mkdir(exist_ok=True)
        runtime = Path(tempfile.mkdtemp(prefix="dev-background-test-", dir=ROOT / "out"))
        env = {**os.environ, "LOOM_DEV_RUNTIME": str(runtime),
               "LOOM_DEV_RELOAD_ROOT": str(runtime),
               "LOOM_DB": str(runtime / "test.db"), "LOOM_SECRET": Fernet.generate_key().decode()}
        env.pop("LOOM_SECRET_FILE", None)
        server_port, web_port = free_port(), free_port()
        owner = subprocess.Popen(
            [sys.executable, "-c", "import time; time.sleep(180)"],
            creationflags=subprocess.CREATE_NO_WINDOW,
        )

        def invoke(action):
            result = subprocess.run(
                [sys.executable, str(SCRIPT), action, "--owner-pid", str(owner.pid),
                 "--server-port", str(server_port), "--web-port", str(web_port)],
                cwd=ROOT, env=env, text=True, capture_output=True, timeout=30,
            )
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            return result.stdout

        def state():
            return json.loads((runtime / "state.json").read_text())

        def workers():
            return re.findall(r"Started server process \[(\d+)\]", (runtime / "server.log").read_text())

        print(f"Test logs: {runtime}", flush=True)
        terminal = None
        try:
            with (runtime / "terminal.log").open("w") as terminal_log:
                terminal = subprocess.Popen(
                    [sys.executable, str(Path(__file__).resolve()), "_terminal",
                     "--owner-pid", str(owner.pid), "--server-port", str(server_port),
                     "--web-port", str(web_port)], cwd=ROOT, env=env,
                    stdout=terminal_log, stderr=subprocess.STDOUT,
                    creationflags=subprocess.CREATE_NO_WINDOW,
                )
            eventually(lambda: "READY" in (runtime / "terminal.log").read_text())
            first = state()
            eventually(lambda: responds(server_port, "/api/health") and responds(web_port))
            self.assertFalse(visible_console_hosts(first["pid"]), "Background processes opened console windows")
            print("PASS no visible console windows in the background service tree", flush=True)
            terminal.terminate()
            terminal.wait(timeout=5)
            time.sleep(2)
            self.assertTrue(responds(server_port, "/api/health") and responds(web_port))
            self.assertEqual(state()["pid"], first["pid"])
            print("PASS closing the launch terminal/job leaves services responding", flush=True)
            self.assertEqual(json.loads(invoke("start"))["pid"], first["pid"])
            print("PASS detached startup and duplicate prevention", flush=True)

            original_worker = workers()[-1]
            original_web = state()["services"]["web"]
            # Add an unimported probe to trigger the actual WatchFiles reload path.
            probe = runtime / "reload_probe.py"
            try:
                probe.write_text("# Generated lifecycle probe.\n", encoding="ascii")
                eventually(lambda: workers()[-1] != original_worker)
                eventually(lambda: responds(server_port, "/api/health") and responds(web_port))
                self.assertEqual(state()["pid"], first["pid"])
                self.assertEqual(state()["services"]["web"], original_web)
                self.assertFalse(visible_console_hosts(first["pid"]), "Reload opened a console window")
                print("PASS backend reload leaves supervisor and frontend alive", flush=True)
            finally:
                probe.unlink(missing_ok=True)
            eventually(lambda: responds(server_port, "/api/health"))

            # Only terminate the test worker recorded in this isolated runtime.
            subprocess.run(["taskkill", "/PID", str(original_web), "/F"],
                           check=True, capture_output=True, creationflags=subprocess.CREATE_NO_WINDOW)
            eventually(lambda: state()["services"]["web"] != original_web)
            eventually(lambda: responds(web_port))
            print("PASS unexpected frontend exit is recovered", flush=True)

            owner.terminate()
            owner.wait(timeout=5)
            eventually(lambda: closed(server_port) and closed(web_port))
            eventually(lambda: not json.loads(invoke("status"))["running"])
            print("PASS owner exit closes both service trees", flush=True)

            owner = subprocess.Popen(
                [sys.executable, "-c", "import time; time.sleep(180)"],
                creationflags=subprocess.CREATE_NO_WINDOW,
            )
            invoke("start")
            eventually(lambda: responds(server_port, "/api/health") and responds(web_port))
            invoke("stop")
            eventually(lambda: closed(server_port) and closed(web_port))
            print("PASS explicit stop releases all ports", flush=True)
        finally:
            invoke("stop")
            if terminal is not None and terminal.poll() is None:
                terminal.terminate()
                terminal.wait(timeout=5)
            if owner.poll() is None:
                owner.terminate()
            owner.wait(timeout=5)


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "_terminal":
        spec = importlib.util.spec_from_file_location("dev_background", SCRIPT)
        background = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(background)
        terminal_job = background.own_process_tree(background.winapi())
        subprocess.run([sys.executable, str(SCRIPT), "start", *sys.argv[2:]], check=True)
        print("READY", flush=True)
        time.sleep(180)
    else:
        unittest.main()
