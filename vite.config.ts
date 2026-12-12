import react from "@vitejs/plugin-react";
import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";
import { photoDevMiddleware } from "./server/dev-middleware";

const photoProxyDev = (): Plugin => ({
  name: "sasshots-photo-proxy-dev",
  configureServer(server) {
    server.middlewares.use(photoDevMiddleware());
  },
});

export default defineConfig({
  plugins: [react(), photoProxyDev()],
  server: { port: 5173 },
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.{ts,tsx}", "server/**/*.test.ts", "functions/**/*.test.ts"],
  },
});
