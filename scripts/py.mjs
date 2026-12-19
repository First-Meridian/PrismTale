// Run a Python script with the project venv when it exists.
// `python` on this machine is 3.9 without the server deps, so bare `python`
// silently breaks contract export; inherit stdio keeps output unwrapped.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

const candidates =
  process.platform === "win32"
    ? [".venv/Scripts/python.exe", ".venv/Scripts/python"]
    : [".venv/bin/python3", ".venv/bin/python"];

const python = candidates.find((candidate) => existsSync(candidate)) ?? (process.platform === "win32" ? "python" : "python3");
const result = spawnSync(python, process.argv.slice(2), { stdio: "inherit", windowsHide: true });
process.exit(result.status ?? 1);
