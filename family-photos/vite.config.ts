import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { handleApiRequest } from "./server/proxy.mjs";

const certDir = fileURLToPath(new URL("./certs", import.meta.url));
const certFile = path.join(certDir, "dev-cert.pem");
const keyFile = path.join(certDir, "dev-key.pem");
const httpsOptions =
  process.env.HTTPS !== "0" && fs.existsSync(certFile) && fs.existsSync(keyFile)
    ? { cert: fs.readFileSync(certFile), key: fs.readFileSync(keyFile) }
    : undefined;

function nextcloudReadOnlyProxy(): Plugin {
  return {
    name: "nextcloud-readonly-proxy",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (!(req.url || "").startsWith("/api/")) {
          next();
          return;
        }
        void handleApiRequest(req, res).then((handled) => {
          if (!handled) next();
        });
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), nextcloudReadOnlyProxy()],
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          "react-vendor": ["react", "react-dom"],
          leaflet: ["leaflet"],
        },
      },
    },
  },
  server: {
    host: "0.0.0.0",
    port: 5180,
    strictPort: true,
    https: httpsOptions,
  },
});
