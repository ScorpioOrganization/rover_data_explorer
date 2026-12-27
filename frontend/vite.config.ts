import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";
import { robotLocal } from "./robotLocal";

// Dev setting RDE_DEV_BACKEND: base URL of the RDE server that the Vite dev server proxies /api
// (REST and WebSocket) to. Default http://localhost:8080 (the server's default address).
const backend = process.env.RDE_DEV_BACKEND ?? "http://localhost:8080";

export default defineConfig({
  plugins: [react(), robotLocal()],
  server: {
    host: "0.0.0.0", // reachable from outside the dev container
    port: 5173,
    proxy: {
      "/api": { target: backend, ws: true },
    },
  },
  build: { outDir: "dist" },
  test: {
    environment: "jsdom",
    setupFiles: ["src/test/setup.ts"],
    include: ["src/**/*.test.{ts,tsx}", "tests/**/*.test.ts"],
  },
});
