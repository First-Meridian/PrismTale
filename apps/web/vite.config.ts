import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    // Listen on every interface so the dev UI can be opened from another device.
    host: "0.0.0.0",
    port: 5173,
    strictPort: true,
    // The SPA talks to FastAPI through the same origin in dev, so no CORS games
    // and no absolute URLs baked into the client.
    proxy: {
      "/api": { target: "http://127.0.0.1:8000", changeOrigin: true },
    },
  },
});
