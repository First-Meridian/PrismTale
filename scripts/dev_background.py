"""Run Windows dev services independently of a terminal, until the desktop exits."""

from __future__ import annotations

import argparse
import asyncio
import ctypes
from ctypes import wintypes as wt
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import shutil
import signal
import socket
import subprocess
import sys
import threading
import time
import uuid

ROOT = Path(__file__).resolve().parents[1]
RUNTIME = Path(os.environ.get("APP_DEV_RUNTIME", ROOT / "out" / "dev-background")).resolve()
STATE = RUNTIME / "state.json"
PREFIX = "Local\\AppDev-" + hashlib.sha256(os.fsencode(str(RUNTIME).lower())).hexdigest()[:20]
SYNCHRONIZE = 0x00100000
WAIT_TIMEOUT = 258
DEFAULT_HOST = os.environ.get("APP_DEV_HOST", "0.0.0.0")


class BasicLimits(ctypes.Structure):
    _fields_ = [
        ("process_time", ctypes.c_int64), ("job_time", ctypes.c_int64),
        ("flags", wt.DWORD), ("min_working_set", ctypes.c_size_t),
        ("max_working_set", ctypes.c_size_t), ("active_processes", wt.DWORD),
        ("affinity", ctypes.c_size_t), ("priority", wt.DWORD),
        ("scheduling", wt.DWORD),
    ]


class ExtendedLimits(ctypes.Structure):
    _fields_ = [
        ("basic", BasicLimits), ("io_counters", ctypes.c_uint64 * 6),
        ("process_memory", ctypes.c_size_t), ("job_memory", ctypes.c_size_t),
        ("peak_process_memory", ctypes.c_size_t), ("peak_job_memory", ctypes.c_size_t),
    ]


def winapi():
    api = ctypes.WinDLL("kernel32", use_last_error=True)
    signatures = {
        "CreateJobObjectW": ([wt.LPVOID, wt.LPCWSTR], wt.HANDLE),
        "SetInformationJobObject": ([wt.HANDLE, ctypes.c_int, wt.LPVOID, wt.DWORD], wt.BOOL),
        "AssignProcessToJobObject": ([wt.HANDLE, wt.HANDLE], wt.BOOL),
        "GetCurrentProcess": ([], wt.HANDLE),
        "CreateMutexW": ([wt.LPVOID, wt.BOOL, wt.LPCWSTR], wt.HANDLE),
        "OpenMutexW": ([wt.DWORD, wt.BOOL, wt.LPCWSTR], wt.HANDLE),
        "CreateEventW": ([wt.LPVOID, wt.BOOL, wt.BOOL, wt.LPCWSTR], wt.HANDLE),
        "OpenEventW": ([wt.DWORD, wt.BOOL, wt.LPCWSTR], wt.HANDLE),
        "SetEvent": ([wt.HANDLE], wt.BOOL),
        "OpenProcess": ([wt.DWORD, wt.BOOL, wt.DWORD], wt.HANDLE),
        "WaitForSingleObject": ([wt.HANDLE, wt.DWORD], wt.DWORD),
        "WaitForMultipleObjects": ([wt.DWORD, ctypes.POINTER(wt.HANDLE), wt.BOOL, wt.DWORD], wt.DWORD),
        "CloseHandle": ([wt.HANDLE], wt.BOOL),
    }
    for name, (args, result) in signatures.items():
        function = getattr(api, name)
        function.argtypes, function.restype = args, result
    return api


def checked(result):
    if not result:
        raise ctypes.WinError(ctypes.get_last_error())
    return result


def own_process_tree(api):
    # The OS closes this non-inherited handle even after a forced exit.
    # Each service also uses a nested job to clean up its children on restart.
    job = checked(api.CreateJobObjectW(None, None))
    limits = ExtendedLimits()
    limits.basic.flags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    checked(api.SetInformationJobObject(job, 9, ctypes.byref(limits), ctypes.sizeof(limits)))
    checked(api.AssignProcessToJobObject(job, api.GetCurrentProcess()))
    return job


def running(api):
    handle = api.OpenMutexW(SYNCHRONIZE, False, PREFIX)
    if handle:
        api.CloseHandle(handle)
    return bool(handle)


def read_state():
    try:
        return json.loads(STATE.read_text(encoding="utf-8"))
    except (FileNotFoundError, json.JSONDecodeError):
        return {}


def services_ready(state):
    for port, path in ((state.get("server_port", 8000), "/api/health"),
                       (state.get("web_port", 5173), "/")):
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=3.0)
        try:
            connection.request("GET", path, headers={"Connection": "close"})
            response = connection.getresponse()
            body = response.read()
            if response.status != 200:
                return False
            if path == "/api/health" and json.loads(body).get("status") != "ok":
                return False
        except (OSError, ValueError, http.client.HTTPException):
            return False
        finally:
            connection.close()
    return True


def status(api):
    active = running(api)
    state = read_state() if active else {}
    return {**state, "running": active, "ready": active and services_ready(state)}


def save_state(state):
    pending = STATE.with_suffix(".tmp")
    pending.write_text(json.dumps(state, indent=2) + "\n", encoding="utf-8")
    # Windows readers can briefly prevent replacing an open status file.
    for attempt in range(20):
        try:
            pending.replace(STATE)
            return
        except PermissionError:
            if attempt == 19:
                raise
            time.sleep(0.05)


def select_desktop_owner(ancestors):
    """Return the top-most supported desktop PID (Codex or Antigravity) from child-to-root ancestors."""
    family = None
    owner_pid = None
    for entry in ancestors:
        pid = entry.get("ProcessId")
        name = (entry.get("Name") or "").lower()
        path = entry.get("ExecutablePath") or ""
        in_resources = bool(re.search(r"[\\/]resources[\\/]", path, re.IGNORECASE))
        matched = None
        if not in_resources:
            if name in ("chatgpt.exe", "codex.exe") and "codex" in path.lower():
                matched = "codex"
            elif name == "antigravity.exe":
                matched = "antigravity"
        if matched is not None:
            if family is None:
                family = matched
            if matched == family and isinstance(pid, int) and pid > 0:
                owner_pid = pid
        elif family is not None:
            break
    if owner_pid is None:
        raise RuntimeError(
            "Cannot find a supported desktop process (Codex or Antigravity); use --owner-pid explicitly."
        )
    return owner_pid


def desktop_owner():
    # Inspect only our ancestors to find the owning desktop app (Codex / ChatGPT or Antigravity).
    script = r"""
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$processId = %d
$seen = [System.Collections.Generic.HashSet[int]]::new()
$ancestors = [System.Collections.Generic.List[object]]::new()
while ($processId -gt 0 -and $seen.Add($processId)) {
    $entry = Get-CimInstance Win32_Process -Filter "ProcessId = $processId"
    if (-not $entry) { break }
    $ancestors.Add(@{
        ProcessId = [int]$entry.ProcessId
        Name = [string]$entry.Name
        ExecutablePath = [string]$entry.ExecutablePath
    })
    $processId = [int]$entry.ParentProcessId
}
@{ ancestors = $ancestors } | ConvertTo-Json -Compress -Depth 3
""" % os.getpid()
    result = subprocess.run(
        ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script],
        capture_output=True, text=True, encoding="utf-8", errors="replace",
        creationflags=subprocess.CREATE_NO_WINDOW,
        timeout=30,
    )
    if result.returncode or not result.stdout.strip():
        raise RuntimeError(
            "Cannot inspect ancestor processes; use --owner-pid explicitly."
        )
    payload = json.loads(result.stdout)
    ancestors = payload.get("ancestors", []) if isinstance(payload, dict) else payload
    if isinstance(ancestors, dict):
        ancestors = [ancestors]
    return select_desktop_owner(ancestors)


def reload_paths():
    reload_root = os.environ.get("APP_DEV_RELOAD_ROOT")
    if reload_root:
        return [Path(reload_root)]
    return [path for path in (ROOT / "apps/server/app", ROOT / "packages/engine") if path.exists()]


def service_command(name, node, host, server_port, web_port, stop_event=None):
    if name == "server":
        return [
            sys.executable, str(Path(__file__).resolve()), "_uvicorn",
            "--host", host, "--server-port", str(server_port),
            "--stop-event", stop_event,
        ], ROOT / "apps/server"
    return [
        node, str(ROOT / "apps/web/node_modules/vite/bin/vite.js"),
        "--host", host, "--port", str(web_port), "--strictPort",
    ], ROOT / "apps/web"


def stop_uvicorn(child, stop, api, timeout=10):
    try:
        if child.poll() is None:
            checked(api.SetEvent(stop))
            try:
                child.wait(timeout=timeout)
            except subprocess.TimeoutExpired:
                print("[server] Shutdown timed out; terminating worker", flush=True)
                child.terminate()
                try:
                    child.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait(timeout=5)
    finally:
        api.CloseHandle(stop)


def dev_server(args, api):
    """Run the backend in the foreground with event-based reloads (no Ctrl+C broadcast)."""
    with socket.socket() as probe:
        if probe.connect_ex(("127.0.0.1", args.server_port)) == 0:
            raise RuntimeError(f"Port {args.server_port} is occupied; stop the old dev server first.")
    job = own_process_tree(api)
    stopping = threading.Event()

    def handle_signal(_signum, _frame):
        stopping.set()

    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, handle_signal)

    from watchfiles import PythonFilter, watch

    paths = reload_paths()
    print(f"[server] Watching for Python changes in: {[str(p) for p in paths]}", flush=True)
    seq = 0
    child = None
    stop = None
    try:
        while not stopping.is_set():
            seq += 1
            stop_name = PREFIX + f"-dev-reload-{os.getpid()}-{seq}"
            stop = checked(api.CreateEventW(None, True, False, stop_name))
            command, cwd = service_command(
                "server", args.node, args.host, args.server_port, args.web_port, stop_name,
            )
            child = subprocess.Popen(
                command, cwd=cwd, stdin=subprocess.DEVNULL,
                creationflags=subprocess.CREATE_NO_WINDOW,
            )
            print(f"[server] worker pid={child.pid}", flush=True)
            reloading = False
            waiting_for_fix = False
            for changes in watch(
                *paths,
                watch_filter=PythonFilter(), debounce=500, rust_timeout=500,
                yield_on_timeout=True, stop_event=stopping, raise_interrupt=False,
            ):
                if stopping.is_set():
                    break
                if child.poll() is not None:
                    if not waiting_for_fix:
                        print(
                            f"[server] worker exited ({child.returncode}); waiting for Python changes to reload...",
                            flush=True,
                        )
                        waiting_for_fix = True
                    if changes:
                        print("[server] Python changes detected; restarting worker", flush=True)
                        reloading = True
                        break
                    continue
                if changes:
                    print("[server] Python changes detected; requesting reload", flush=True)
                    reloading = True
                    break
            stop_uvicorn(child, stop, api, timeout=10 if reloading else 5)
            child = None
            stop = None
            if not reloading:
                break
    finally:
        if child is not None and stop is not None:
            stop_uvicorn(child, stop, api, timeout=5)
    # Keep the job open until interpreter exit, so any descendants are terminated.
    return 0 if job else 0


def service(args, api):
    job = own_process_tree(api)
    stop_name = PREFIX + f"-reload-{os.getpid()}"
    stop = checked(api.CreateEventW(None, True, False, stop_name))
    command, cwd = service_command(
        args.service, args.node, args.host, args.server_port, args.web_port, stop_name,
    )
    child = subprocess.Popen(
        command, cwd=cwd, stdin=subprocess.DEVNULL,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    print(f"[{args.service}] child pid={child.pid}", flush=True)
    if args.service == "server":
        from watchfiles import watch, PythonFilter

        # Uvicorn's Windows reloader broadcasts Ctrl+C, which is unreliable in
        # detached consoles. Request shutdown with a private event instead.
        for changes in watch(
            *reload_paths(),
            watch_filter=PythonFilter(), debounce=500, rust_timeout=500,
            yield_on_timeout=True,
        ):
            if child.poll() is not None:
                return child.returncode
            if changes:
                print("[server] Python changes detected; requesting reload", flush=True)
                checked(api.SetEvent(stop))
                try:
                    child.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    print("[server] Shutdown timed out; closing service job", flush=True)
                return 75
    code = child.wait()
    # Keep the job open until interpreter exit, so any descendants are terminated.
    return code


def supervise(args, api):
    mutex = checked(api.CreateMutexW(None, False, PREFIX))
    if ctypes.get_last_error() == 183:
        api.CloseHandle(mutex)
        return 0
    owner = checked(api.OpenProcess(SYNCHRONIZE, False, args.owner_pid))
    stop = checked(api.CreateEventW(None, True, False, PREFIX + "-stop"))
    job = own_process_tree(api)
    state = {"pid": os.getpid(), "owner_pid": args.owner_pid, "services": {},
             "start_token": args.start_token, "host": args.host,
             "server_port": args.server_port,
             "web_port": args.web_port, "launcher": "windows-process-broker"}
    children = {}
    retry_at = {}
    waits = (wt.HANDLE * 2)(owner, stop)
    print(f"Supervisor pid={os.getpid()} owner={args.owner_pid}", flush=True)
    try:
        while api.WaitForMultipleObjects(2, waits, False, 500) == WAIT_TIMEOUT:
            for name in ("server", "web"):
                child = children.get(name)
                if child is not None and child.poll() is not None:
                    print(f"[{name}] exited {child.returncode}; restarting in 2s", flush=True)
                    children[name] = child = None
                    retry_at[name] = time.monotonic() + 2
                if child is None and time.monotonic() >= retry_at.get(name, 0):
                    command = [
                        sys.executable, str(Path(__file__).resolve()), "_service",
                        "--service", name, "--node", args.node,
                        "--host", args.host,
                        "--server-port", str(args.server_port), "--web-port", str(args.web_port),
                    ]
                    with (RUNTIME / f"{name}.log").open("ab", buffering=0) as log:
                        children[name] = subprocess.Popen(
                            command, cwd=ROOT, stdin=subprocess.DEVNULL,
                            stdout=log, stderr=subprocess.STDOUT,
                            creationflags=subprocess.CREATE_NO_WINDOW,
                        )
                    state["services"][name] = children[name].pid
                    save_state(state)
    finally:
        print("Owner exited or stop requested; closing project processes.", flush=True)
        STATE.unlink(missing_ok=True)
    return 0


def launch_independent(command):
    # DETACHED_PROCESS disconnects the console but still inherits terminal jobs.
    # The Windows broker creates the supervisor outside that process/job tree.
    # Send the environment via stdin, never through command-line text or files.
    script = r"""
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$ErrorActionPreference = 'Stop'
$config = [Console]::In.ReadToEnd() | ConvertFrom-Json
$startup = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{
    ShowWindow = [uint16]0
    CreateFlags = [uint32]8
    EnvironmentVariables = [string[]]$config.environment
}
$result = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
    CommandLine = [string]$config.command
    CurrentDirectory = [string]$config.cwd
    ProcessStartupInformation = $startup
}
if ($result.ReturnValue -ne 0) {
    throw "Windows process broker returned $($result.ReturnValue)"
}
Write-Output $result.ProcessId
"""
    result = subprocess.run(
        ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script],
        input=json.dumps({"command": subprocess.list2cmdline(command), "cwd": str(ROOT),
                          "environment": [f"{key}={value}" for key, value in os.environ.items()]}),
        capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    if result.returncode or not result.stdout.strip().isdigit():
        raise RuntimeError("Windows process broker failed: " + result.stderr.strip())
    return int(result.stdout.strip())


def start(args, api):
    if running(api):
        current = status(api)
        print(json.dumps(current, indent=2))
        return 0 if current["ready"] else 1
    args.node = args.node or shutil.which("node.exe")
    if not args.node or not (ROOT / "apps/web/node_modules/vite/bin/vite.js").exists():
        raise RuntimeError("Node.js or installed web dependencies are missing.")
    # The console venv launcher can allocate a console even when detached.
    # pythonw keeps the supervisor and its Python descendants windowless.
    background_python = Path(sys.executable).with_name("pythonw.exe")
    if not background_python.is_file():
        raise RuntimeError(f"Windowless Python is missing: {background_python}")
    for port in (args.server_port, args.web_port):
        with socket.socket() as probe:
            if probe.connect_ex(("127.0.0.1", port)) == 0:
                raise RuntimeError(f"Port {port} is occupied; stop the old dev server first.")
    args.owner_pid = args.owner_pid or desktop_owner()
    owner = checked(api.OpenProcess(SYNCHRONIZE, False, args.owner_pid))
    api.CloseHandle(owner)
    RUNTIME.mkdir(parents=True, exist_ok=True)
    token = uuid.uuid4().hex
    launch_independent(
        [str(background_python), str(Path(__file__).resolve()), "_run",
         "--owner-pid", str(args.owner_pid), "--node", args.node,
         "--host", args.host,
         "--server-port", str(args.server_port), "--web-port", str(args.web_port),
         "--start-token", token],
    )
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        state = read_state()
        if (running(api) and state.get("start_token") == token
                and len(state.get("services", {})) == 2 and services_ready(state)):
            print(json.dumps({**state, "running": True, "ready": True}, indent=2))
            return 0
        time.sleep(0.1)
    raise RuntimeError(f"Services did not become ready; see logs in {RUNTIME}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "action",
        choices=("start", "status", "stop", "_run", "_service", "_uvicorn", "_dev_server"),
    )
    parser.add_argument("--owner-pid", type=int)
    parser.add_argument("--node")
    parser.add_argument("--host", default=DEFAULT_HOST)
    parser.add_argument("--service", choices=("server", "web"))
    parser.add_argument("--stop-event")
    parser.add_argument("--start-token")
    parser.add_argument("--server-port", type=int, default=8000)
    parser.add_argument("--web-port", type=int, default=5173)
    args = parser.parse_args()
    if sys.platform != "win32":
        parser.error("This background launcher is for Windows; use pnpm dev on other platforms.")
    api = winapi()
    if args.action == "_uvicorn":
        import uvicorn

        stop = checked(api.OpenEventW(SYNCHRONIZE, False, args.stop_event))
        server = uvicorn.Server(uvicorn.Config(
            "app.main:app", host=args.host, port=args.server_port,
            timeout_graceful_shutdown=5,
        ))

        async def serve():
            async def observe_stop():
                while api.WaitForSingleObject(stop, 0) == WAIT_TIMEOUT:
                    await asyncio.sleep(0.2)
                server.should_exit = True

            observer = asyncio.create_task(observe_stop())
            try:
                await server.serve()
            finally:
                observer.cancel()

        asyncio.run(serve())
        return 0
    if args.action == "_service":
        return service(args, api)
    if args.action == "_dev_server":
        return dev_server(args, api)
    if args.action == "_run":
        with (RUNTIME / "supervisor.log").open("a", encoding="utf-8", buffering=1) as log:
            sys.stdout = sys.stderr = log
            try:
                return supervise(args, api)
            except BaseException:
                import traceback

                traceback.print_exc()
                raise
            finally:
                sys.stdout, sys.stderr = sys.__stdout__, sys.__stderr__
    if args.action == "start":
        return start(args, api)
    if args.action == "status":
        print(json.dumps(status(api), indent=2))
        return 0
    stop = api.OpenEventW(0x0002, False, PREFIX + "-stop")
    if stop:
        checked(api.SetEvent(stop))
        api.CloseHandle(stop)
        for _ in range(100):
            if not running(api):
                break
            time.sleep(0.1)
        else:
            raise RuntimeError("Supervisor did not stop within 10 seconds.")
    print("Background dev stopped.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
