// One command for both processes: uvicorn (FastAPI) + vite (SPA).
// Zero dependencies on purpose -- the repo should not need a task runner to boot.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import process from "node:process";

const root = path.resolve(import.meta.dirname, "..");
const isWin = process.platform === "win32";
const onlyIndex = process.argv.indexOf("--only");
const only = onlyIndex === -1 ? null : process.argv[onlyIndex + 1];

const py = path.join(root, ".venv", isWin ? "Scripts/python.exe" : "bin/python");
const host = process.env.APP_DEV_HOST || "0.0.0.0";

function spawnServer() {
  if (!existsSync(py)) {
    console.error(`[server] missing ${py}\n[server] run: uv sync`);
    process.exit(1);
  }
  if (isWin) {
    // Uvicorn's built-in Windows reloader broadcasts CTRL_C_EVENT to the shared
    // console, which kills sibling dev processes and host tools (e.g. Antigravity).
    return spawn(
      py,
      [
        path.join(root, "scripts/dev_background.py"),
        "_dev_server",
        "--host",
        host,
        "--server-port",
        "8000",
      ],
      { cwd: root, stdio: "inherit" },
    );
  }
  return spawn(
    py,
    ["-m", "uvicorn", "app.main:app", "--reload", "--host", host, "--port", "8000"],
    { cwd: path.join(root, "apps/server"), stdio: "inherit" },
  );
}

function spawnWeb() {
  if (isWin) {
    // cmd.exe is needed to resolve pnpm.cmd without shell:true (DEP0190)
    return spawn("cmd.exe", ["/d", "/s", "/c", `pnpm -C apps/web dev -- --host ${host}`], {
      cwd: root,
      stdio: "inherit",
    });
  }
  return spawn("pnpm", ["-C", "apps/web", "dev"], { cwd: root, stdio: "inherit" });
}

const children = [];
let closing = false;

function killTree(child) {
  if (!child || child.killed || child.exitCode !== null) return;
  if (isWin) {
    spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  } else {
    child.kill("SIGTERM");
  }
}

function shutdown(code) {
  if (closing) return;
  closing = true;
  for (const child of children) killTree(child);
  setTimeout(() => process.exit(code), 150);
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

function track(name, child) {
  children.push(child);
  child.on("exit", (code) => {
    if (closing) return;
    console.error(`[${name}] exited with code ${code}`);
    shutdown(code ?? 0);
  });
}

if (only !== "web") track("server", spawnServer());
if (only !== "server") track("web", spawnWeb());

console.log(
  `[dev] server -> http://127.0.0.1:8000/api/health (bind ${host})\n[dev] web    -> http://127.0.0.1:5173/ (bind ${host})`,
);
