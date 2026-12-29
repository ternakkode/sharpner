import { localChat } from "./tools/agent/server";
import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { cloudflare } from "@cloudflare/vite-plugin";
import { unstable_readConfig as readWranglerConfig } from "wrangler";
import { execSync } from "node:child_process";
import { editorPreload } from "./vite.editor-preload";

/** Stamps a production build so the browser and the Worker can tell they came from the same deploy. */
function buildId(command: string) {
  if (command !== "build") return "dev";
  // The config is evaluated once per environment (browser, Worker); the process keeps one id for both.
  if (process.env.SHARPNER_BUILD) return process.env.SHARPNER_BUILD;
  let commit = "";
  try { commit = execSync("git rev-parse --short HEAD", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim(); } catch { /* not a checkout */ }
  return (process.env.SHARPNER_BUILD = `${commit || "build"}-${Date.now().toString(36)}`);
}

// There is no sign-in, so the app listens on this machine only and answers to localhost. ALLOWED_HOSTS, from the
// environment or else the vars in wrangler.jsonc, adds names for this server and for the Worker (worker/guard.ts).
const ALLOWED_HOSTS = String(process.env.ALLOWED_HOSTS ?? readWranglerConfig({}).vars.ALLOWED_HOSTS ?? "").toLowerCase();
const server = { host: "127.0.0.1", port: 5199, strictPort: true, allowedHosts: ALLOWED_HOSTS.split(",").map((host) => host.trim()).filter(Boolean) };

// Cloudflare's local data explorer reads and writes the database for any page on localhost, past worker/guard.ts.
process.env.X_LOCAL_EXPLORER = "false";

export default defineConfig(({ command }) => ({
  server,
  preview: server,
  define: { __SHARPNER_BUILD__: JSON.stringify(buildId(command)) },
  plugins: [localChat(), react(), tailwindcss(), cloudflare({ config: { vars: { ALLOWED_HOSTS } } }), editorPreload()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
}));
