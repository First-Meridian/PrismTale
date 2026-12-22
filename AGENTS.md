# Local development runtime

- In Windows Codex or Antigravity, start the shared development services with
  `pnpm dev:background`. Check `pnpm dev:status` first; repeated starts are safe.
  The launcher exits when its owning desktop process (Codex or Antigravity) exits.
  Services bind `0.0.0.0`; the frontend is reachable at http://127.0.0.1:5173 and at
  `http://<LAN-IP>:5173` for other devices.
- Keep this shared runtime alive while editing code. Backend Python changes reload
  automatically and Vite handles frontend updates. Do not start a second `pnpm dev`
  instance on the same ports or stop the shared service as routine test cleanup.
- Use `pnpm dev:stop` when the user asks to stop or restart the project. Never kill
  all Node/Python processes by executable name. For test cleanup, target only the
  processes started by that test and use separate ports and a temporary database.
- Background service logs and PID state are in `out/dev-background/`. The lifecycle
  regression check is `.venv\Scripts\python.exe scripts/tests/test_dev_background.py -v`.
- Set `APP_DEV_HOST=127.0.0.1` before starting to restrict the services to this
  machine. The app has no login authentication; only expose it on trusted networks.
