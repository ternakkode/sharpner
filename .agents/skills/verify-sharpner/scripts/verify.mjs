#!/usr/bin/env node
// verify-sharpner control CLI. Launches an isolated, production-free Sharpner, drives it in
// a browser, calls MCP tools, captures evidence, and cleans up.
// Requires Node 24+, pnpm, and the agent-browser CLI. Run `verify.mjs help` for commands.
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SKILL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO = path.resolve(SKILL, "../../..");
const POINTER = path.join(REPO, ".wrangler", "verify-sharpner", "current.json");
const DEFAULT_PORT = 5199;
// The browser may reach only the local app, the Tailwind CDN that frames load, Google Fonts and unpkg (fonts
// and icon fonts that agent-authored tokens import), and Unsplash photos, which designs
// use as images. All are read-only and none is production.
const ALLOWED_DOMAINS = "127.0.0.1,localhost,cdn.jsdelivr.net,fonts.googleapis.com,fonts.gstatic.com,unpkg.com,images.unsplash.com";
// Restores WebSocket.OPEN and friends, which the allowlist wrapper drops. See browser-init.js.
const INIT_SCRIPT = path.join(SKILL, "scripts", "browser-init.js");
const SOCKETS_OK = "WebSocket.OPEN === 1 && WebSocket.CLOSED === 3";

const HELP = `verify-sharpner: drive a local, isolated Sharpner the way a member and an agent do.

Usage: node .agents/skills/verify-sharpner/scripts/verify.mjs <command> [options]

  launch [--port 5199] [--run-dir DIR] [--slug NAME] [--no-browser-rendering]
                         Start an isolated instance and wait until it is usable.
  doctor                 Read-only health check. Exit 1 when the instance is unsafe or broken.
  open [--viewer] <path> Open a local path (for example /f/<fileId>) in the member browser,
                         or in the separate viewer browser with --viewer.
  ab <args...>           Run agent-browser in the member browser session.
  viewer <args...>       Run agent-browser in a separate viewer session.
  capture [--viewer] <feature> <label>
                         Save a screenshot, ARIA snapshot and URL under evidence/<feature>/.
  api <METHOD> <path> [json]
                         Call /api<path> as the member.
  mcp <tool> [json]      Call an MCP tool as the member's agent. "mcp --list" lists tools.
  status                 Print the current run as JSON.
  cleanup [--run-dir DIR]
                         Stop processes, close browsers, delete scratch state. Keeps evidence.

Select a run other than this checkout's current one with VERIFY_SHARPNER_RUN=<run dir>.`;

// ---------- small utilities ----------

class Failure extends Error {}
const fail = (message) => { throw new Failure(message); };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const now = () => new Date().toISOString();
const writeJson = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + "\n");
};
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const has = (command) => spawnSync("sh", ["-c", `command -v ${command}`], { stdio: "ignore" }).status === 0;

function flags(args, names) {
  const options = {};
  const rest = [];
  for (let i = 0; i < args.length; i++) {
    const name = args[i].replace(/^--/, "");
    if (args[i].startsWith("--") && names.includes(name)) {
      const boolean = name.startsWith("no-") || name === "viewer" || name === "list";
      options[name] = boolean ? true : args[++i];
    } else rest.push(args[i]);
  }
  return { options, rest };
}

/** Strip // and /* *\/ comments and trailing commas from JSONC, respecting strings. */
function parseJsonc(text) {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && text[i + 1] === "*") {
      i = text.indexOf("*/", i + 2) + 1;
    } else out += c;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
}

// ---------- run state ----------

function runDirFromPointer() {
  if (process.env.VERIFY_SHARPNER_RUN) return path.resolve(process.env.VERIFY_SHARPNER_RUN);
  if (!fs.existsSync(POINTER)) return null;
  return readJson(POINTER).runDir;
}

function loadRun(runDir = runDirFromPointer()) {
  if (!runDir) fail("No verification run is active for this checkout. Start one with `verify.mjs launch`.");
  const file = path.join(runDir, "run.json");
  if (!fs.existsSync(file)) fail(`${file} does not exist. The run was never launched or was removed.`);
  return readJson(file);
}

const saveRun = (run) => writeJson(path.join(run.runDir, "run.json"), run);
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

/** Processes this run started carry VERIFY_SHARPNER_RUN=<id>, including detached children such as Chrome. */
function markedProcesses(id) {
  if (process.platform !== "linux") return [];
  const marker = Buffer.from(`\0VERIFY_SHARPNER_RUN=${id}\0`);
  const pids = [];
  for (const entry of fs.readdirSync("/proc")) {
    if (!/^\d+$/.test(entry) || Number(entry) === process.pid) continue;
    try {
      const environ = Buffer.concat([Buffer.from([0]), fs.readFileSync(`/proc/${entry}/environ`), Buffer.from([0])]);
      if (environ.includes(marker)) pids.push(Number(entry));
    } catch { /* gone or not ours */ }
  }
  return pids;
}

function portListener(port) {
  if (!has("ss")) return null;
  const out = spawnSync("ss", ["-ltnpH", `sport = :${port}`], { encoding: "utf8" }).stdout ?? "";
  const pids = [...out.matchAll(/pid=(\d+)/g)].map((m) => Number(m[1]));
  return { listening: out.trim().length > 0, pids };
}

function portFree(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
  });
}

function gitHead() {
  return spawnSync("git", ["-C", REPO, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim() || null;
}

function newRunDir(slug) {
  if (has("agent-artifacts")) {
    const result = spawnSync("agent-artifacts", ["new", "sharpner", `verify-${slug}`, "--purpose", "verify-sharpner run"], { encoding: "utf8" });
    const dir = result.stdout.trim().split("\n").pop();
    if (result.status === 0 && dir && fs.existsSync(dir)) return dir;
  }
  const cache = process.env.XDG_CACHE_HOME || path.join(process.env.HOME, ".cache");
  const date = new Date();
  const day = date.toISOString().slice(0, 10);
  const stamp = date.toTimeString().slice(0, 8).replace(/:/g, "");
  return path.join(cache, "agent-artifacts", "sharpner", day, `${stamp}-verify-${slug}-${crypto.randomBytes(3).toString("hex")}`);
}

// ---------- agent-browser ----------

function browserArgs(run, viewer = false) {
  return ["--session", viewer ? `${run.session}-viewer` : run.session, "--allowed-domains", ALLOWED_DOMAINS, "--init-script", INIT_SCRIPT];
}

function ab(run, args, { viewer = false, input, quiet = false } = {}) {
  if (!has("agent-browser")) fail("agent-browser is not installed. Run `npm i -g agent-browser && agent-browser install`.");
  const result = spawnSync("agent-browser", [...browserArgs(run, viewer), ...args], { encoding: "utf8", input, maxBuffer: 64 * 1024 * 1024 });
  if (!quiet) { process.stdout.write(result.stdout ?? ""); process.stderr.write(result.stderr ?? ""); }
  return result;
}

/** Evaluate JavaScript in a browser session and return its JSON result. The script travels on stdin, never argv. */
function evaluate(run, script, { viewer = false } = {}) {
  const result = ab(run, ["--json", "eval", "--stdin"], { viewer, input: script, quiet: true });
  let parsed;
  try { parsed = JSON.parse(result.stdout); } catch { fail(`agent-browser eval returned no JSON: ${(result.stderr || result.stdout).slice(0, 400)}`); }
  if (!parsed.success) fail(`Browser evaluation failed: ${parsed.error}`);
  return parsed.data.result;
}

function currentUrl(run, viewer = false) {
  const result = ab(run, ["--json", "get", "url"], { viewer, quiet: true });
  try { const parsed = JSON.parse(result.stdout); return parsed.success ? parsed.data.url : null; } catch { return null; }
}

function requireLocalTarget(run, target) {
  const url = new URL(target, run.origin);
  if (url.origin !== run.origin) fail(`Refusing to open ${url.origin}. Only this run's origin (${run.origin}) is allowed.`);
  return url.href;
}

// ---------- commands ----------

async function launch(args) {
  const { options } = flags(args, ["port", "run-dir", "slug", "no-browser-rendering"]);
  const port = Number(options.port ?? DEFAULT_PORT);
  const existing = runDirFromPointer();
  if (existing && fs.existsSync(path.join(existing, "run.json"))) {
    const run = readJson(path.join(existing, "run.json"));
    if (alive(run.pid) || markedProcesses(run.id).length) fail(`A verification run is already active at ${existing} (${run.origin}). Run \`verify.mjs cleanup\` first.`);
  }
  if (!fs.existsSync(path.join(REPO, "node_modules", ".bin", "vite"))) fail("node_modules is missing. Run `pnpm install --frozen-lockfile`.");
  if (!(await portFree(port))) fail(`Port ${port} is already in use. Choose another with --port; never drive a server this run did not start.`);

  const id = crypto.randomBytes(6).toString("hex");
  const runDir = path.resolve(options["run-dir"] ?? newRunDir(options.slug ?? "run"));
  const evidence = path.join(runDir, "evidence");
  const scratch = path.join(runDir, "scratch");
  if (fs.existsSync(scratch)) fail(`${scratch} already exists. Use a new --run-dir or run cleanup for that run.`);
  fs.mkdirSync(path.join(evidence, "logs"), { recursive: true });
  fs.mkdirSync(scratch, { recursive: true });

  // A production-free Worker config derived from the committed example: no routes, no vars,
  // local D1 ID and absolute paths.
  const config = parseJsonc(fs.readFileSync(path.join(REPO, "wrangler.example.jsonc"), "utf8"));
  delete config.$schema;
  delete config.routes;
  delete config.route;
  config.main = path.join(REPO, config.main);
  for (const db of config.d1_databases ?? []) {
    db.database_id = "00000000-0000-0000-0000-000000000000";
    db.migrations_dir = path.join(REPO, db.migrations_dir ?? "migrations");
  }
  if (options["no-browser-rendering"]) delete config.browser;
  // An optional render host (tools/render-host) for this run: its token and the workspaces it serves, from the environment.
  const { RENDER_HOST_TOKEN, RENDER_HOST_WORKSPACES = "*" } = process.env;
  config.vars = RENDER_HOST_TOKEN ? { RENDER_HOST_WORKSPACES } : {};
  if (RENDER_HOST_TOKEN) config.secrets = { required: ["RENDER_HOST_TOKEN"] };
  const configFile = path.join(scratch, "wrangler.verify.json");
  writeJson(configFile, config);
  writeJson(path.join(evidence, "wrangler.verify.json"), config);

  const childEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(ALLOWED_HOSTS$|CLOUDFLARE_|WRANGLER_|VITE_|NODE_OPTIONS$)/.test(key)));
  Object.assign(childEnv, {
    VERIFY_SHARPNER_RUN: id,
    VERIFY_SHARPNER_SCRATCH: scratch,
    CI: "1",
    NO_COLOR: "1",
    FORCE_COLOR: "0",
  });

  console.log(`Applying D1 migrations to ${path.join(scratch, "state")}`);
  const migrate = spawnSync("pnpm", ["exec", "wrangler", "d1", "migrations", "apply", "sharpner", "--local", "--config", configFile, "--persist-to", path.join(scratch, "state")],
    { cwd: REPO, env: childEnv, encoding: "utf8" });
  fs.writeFileSync(path.join(evidence, "logs", "migrate.log"), `${migrate.stdout}\n${migrate.stderr}`);
  if (migrate.status !== 0) fail(`D1 migrations failed. See ${path.join(evidence, "logs", "migrate.log")}.`);

  const devcap = has("devcap");
  const command = [...(devcap ? ["devcap"] : []), "pnpm", "exec", "vite", "--config", path.join(SKILL, "scripts", "vite.verify.config.mjs"), "--port", String(port), "--strictPort", "--host", "127.0.0.1"];
  const log = fs.openSync(path.join(evidence, "logs", "server.log"), "a");
  const child = spawn(command[0], command.slice(1), { cwd: REPO, env: childEnv, detached: true, stdio: ["ignore", log, log] });
  child.unref();
  const origin = `http://127.0.0.1:${port}`;
  const run = {
    id, runDir, evidence, scratch, port, origin, pid: child.pid, pgid: child.pid,
    unit: devcap ? `devcap-${child.pid}.scope` : null, command: command.join(" "),
    session: `sharpner-verify-${id}`, browserRendering: !options["no-browser-rendering"],
    gitHead: gitHead(), startedAt: now(),
  };
  saveRun(run);
  writeJson(POINTER, { runDir });
  console.log(`Started ${run.command} (pid ${child.pid}); waiting for ${origin}`);

  const until = Date.now() + 180_000;
  let ready = false;
  while (Date.now() < until && !ready) {
    if (!alive(child.pid)) fail(`The server exited during startup. See ${path.join(evidence, "logs", "server.log")}, then run cleanup.`);
    try {
      const me = await fetch(`${origin}/api/me`);
      const html = await (await fetch(`${origin}/`)).text();
      const entry = await fetch(`${origin}/src/main.tsx`);
      ready = me.ok && html.includes('id="root"') && entry.ok;
    } catch { /* not listening yet */ }
    if (!ready) await sleep(1000);
  }
  if (!ready) fail(`The server did not become usable within 180s. See ${path.join(evidence, "logs", "server.log")}, then run cleanup.`);
  run.readyAt = now();
  saveRun(run);
  const report = await doctorChecks(run);
  printChecks(report);
  writeJson(path.join(evidence, `doctor-launch.json`), report);
  if (report.some((check) => check.status === "fail")) fail("Doctor failed right after launch. Do not drive this instance; run cleanup.");
  console.log(`\nReady: ${origin}\nRun dir: ${runDir}\nEvidence: ${evidence}\nNext: verify.mjs open /`);
}

async function doctorChecks(run) {
  const checks = [];
  const check = (name, status, detail) => checks.push({ name, status, detail });
  check("run", "pass", `${run.runDir} (started ${run.startedAt})`);
  check("process", alive(run.pid) ? "pass" : "fail", alive(run.pid) ? `pid ${run.pid} is running` : `pid ${run.pid} is not running; relaunch`);

  const listener = portListener(run.port);
  if (!listener) check("port-owner", "warn", "ss is unavailable; port ownership not checked");
  else if (!listener.listening) check("port-owner", "fail", `nothing listens on ${run.port}`);
  else {
    const ours = new Set(markedProcesses(run.id));
    const owned = listener.pids.length > 0 && listener.pids.every((pid) => ours.has(pid));
    check("port-owner", owned ? "pass" : "fail", owned ? `port ${run.port} belongs to this run (pid ${listener.pids.join(",")})` : `port ${run.port} belongs to another process (pid ${listener.pids.join(",") || "unknown"}); refuse to drive it`);
  }

  try {
    const me = await (await fetch(`${run.origin}/api/me`)).json();
    check("app", me.workspace ? "pass" : "fail", me.workspace ? `member "${me.user.name}" in workspace "${me.workspace.name}", ${me.files.length} files` : `GET /api/me returned ${JSON.stringify(me)}`);
    const foreign = await fetch(`${run.origin}/api/me`, { headers: { origin: "https://example.com" } });
    check("origin-guard", foreign.status === 403 ? "pass" : "fail", `a request from another website returned ${foreign.status}`);
  } catch (error) {
    check("app", "fail", `GET /api/me failed: ${error.message}`);
  }

  try {
    const { status, data } = await mcpCall(run, "tools/list", {});
    const tools = data.result?.tools?.length ?? 0;
    check("mcp-endpoint", tools ? "pass" : "fail", tools ? `/mcp lists ${tools} tools` : `tools/list returned ${status}`);
  } catch (error) {
    check("mcp-endpoint", "fail", error.message);
  }

  const configFile = path.join(run.scratch, "wrangler.verify.json");
  if (fs.existsSync(configFile)) {
    const text = fs.readFileSync(configFile, "utf8");
    const config = JSON.parse(text);
    const problems = [];
    if (config.routes || config.route) problems.push("routes present");
    if (/"remote"\s*:/.test(text)) problems.push("a binding sets remote");
    if ((config.d1_databases ?? []).some((db) => !/^0{8}-/.test(db.database_id))) problems.push("D1 ID is not the local placeholder");
    check("bindings-local", problems.length ? "fail" : "pass", problems.length ? problems.join("; ") : `generated config has no routes or remote bindings; state in ${path.join(run.scratch, "state")}; Browser Rendering ${config.browser ? "local" : "disabled"}`);
  } else check("bindings-local", "fail", `${configFile} is missing`);

  const head = gitHead();
  check("checkout", head === run.gitHead ? "pass" : "warn", head === run.gitHead ? `HEAD ${head?.slice(0, 12)}` : `HEAD moved from ${run.gitHead?.slice(0, 12)} to ${head?.slice(0, 12)} since launch; Vite reloads changed modules, but relaunch after migrations or config changes`);

  if (has("agent-browser")) {
    const sessions = spawnSync("agent-browser", ["session", "list"], { encoding: "utf8" }).stdout ?? "";
    if (!sessions.includes(run.session)) check("browser", "warn", "member browser not started; run open /");
    else {
      const url = currentUrl(run);
      const local = url && (url.startsWith(run.origin) || url === "about:blank");
      let sockets = null;
      try { sockets = evaluate(run, SOCKETS_OK); } catch { /* not on a page */ }
      check("browser", local ? "pass" : "fail", local ? `member browser at ${url}` : `member browser is on ${url}; it must stay on ${run.origin}`);
      check("browser-sockets", sockets === true ? "pass" : "fail", sockets === true
        ? "WebSocket.OPEN is defined; the canvas can send edits and source requests"
        : "WebSocket.OPEN is undefined: the browser started without browser-init.js, so frames stay on \"Rendering…\". Run `verify.mjs ab close`, then open the page again");
    }
  } else check("browser", "warn", "agent-browser is not installed");

  return checks;
}

function printChecks(checks) {
  for (const { name, status, detail } of checks) console.log(`${status.toUpperCase().padEnd(4)} ${name.padEnd(15)} ${detail}`);
}

async function doctor() {
  const run = loadRun();
  const checks = await doctorChecks(run);
  printChecks(checks);
  writeJson(path.join(run.evidence, `doctor-${Date.now()}.json`), checks);
  if (checks.some((check) => check.status === "fail")) { process.exitCode = 1; console.log("\nDoctor failed. Do not drive this instance. Fix the failure or run cleanup and relaunch."); }
}

function requireHealthy(run) {
  if (!alive(run.pid)) fail(`The server for run ${run.id} is not running. Run cleanup, then launch.`);
}

async function open(args) {
  const run = loadRun();
  requireHealthy(run);
  const { options, rest } = flags(args, ["viewer"]);
  if (!rest[0]) fail("Usage: verify.mjs open [--viewer] <path>");
  const url = requireLocalTarget(run, rest[0]);
  const result = ab(run, ["open", url], { viewer: options.viewer });
  process.exitCode = result.status ?? 1;
}

function passthrough(args, viewer) {
  const run = loadRun();
  requireHealthy(run);
  if (args[0] === "open" && args[1]) args = ["open", requireLocalTarget(run, args[1]), ...args.slice(2)];
  const result = spawnSync("agent-browser", [...browserArgs(run, viewer), ...args], { stdio: "inherit" });
  process.exitCode = result.status ?? 1;
}

function nextIndex(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return String(fs.readdirSync(dir).filter((name) => /^\d{2}-/.test(name)).map((name) => Number(name.slice(0, 2))).reduce((a, b) => Math.max(a, b), 0) + 1).padStart(2, "0");
}

async function capture(args) {
  const run = loadRun();
  const { options, rest } = flags(args, ["viewer"]);
  const [feature, label] = rest;
  if (!feature || !label) fail("Usage: verify.mjs capture [--viewer] <feature> <label>");
  const dir = path.join(run.evidence, feature);
  const base = path.join(dir, `${nextIndex(dir)}-${label.replace(/[^\w.-]+/g, "-")}${options.viewer ? "-viewer" : ""}`);
  const shot = ab(run, ["screenshot", `${base}.png`], { viewer: options.viewer, quiet: true });
  const snapshot = ab(run, ["snapshot"], { viewer: options.viewer, quiet: true });
  const url = currentUrl(run, options.viewer);
  fs.writeFileSync(`${base}.aria.txt`, `URL: ${url}\nCaptured: ${now()}\n\n${snapshot.stdout}`);
  if (shot.status !== 0 || !fs.existsSync(`${base}.png`)) fail(`Screenshot failed: ${shot.stderr || shot.stdout}`);
  fs.appendFileSync(path.join(dir, "index.jsonl"), JSON.stringify({ at: now(), label, url, viewer: Boolean(options.viewer), screenshot: `${base}.png`, aria: `${base}.aria.txt` }) + "\n");
  console.log(`${base}.png\n${base}.aria.txt\nURL: ${url}`);
}

async function api(args) {
  const run = loadRun();
  requireHealthy(run);
  const [method, route, body] = args;
  if (!method || !route?.startsWith("/")) fail("Usage: verify.mjs api <METHOD> </path under /api> [json]");
  const response = await fetch(`${run.origin}/api${route}`, {
    method: method.toUpperCase(),
    headers: body ? { "content-type": "application/json" } : {},
    body: body || undefined,
  });
  const text = await response.text();
  let data = text;
  try { data = JSON.parse(text); } catch { /* not JSON */ }
  const dir = path.join(run.evidence, "api");
  writeJson(path.join(dir, `${nextIndex(dir)}-${method.toLowerCase()}${route.replace(/[^\w]+/g, "-")}.json`), { at: now(), method: method.toUpperCase(), route: `/api${route}`, request: body ? JSON.parse(body) : null, status: response.status, response: data });
  console.log(JSON.stringify({ status: response.status, body: data }, null, 2));
  if (!response.ok) process.exitCode = 1;
}

async function mcpCall(run, method, params) {
  const response = await fetch(`${run.origin}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: Date.now(), method, params }),
  });
  const text = await response.text();
  let data;
  try { data = JSON.parse(text); } catch { data = { raw: text }; }
  return { status: response.status, data };
}

async function mcp(args) {
  const run = loadRun();
  requireHealthy(run);
  const { options, rest } = flags(args, ["list"]);
  const dir = path.join(run.evidence, "mcp");
  const index = nextIndex(dir);
  if (options.list) {
    const { status, data } = await mcpCall(run, "tools/list", {});
    writeJson(path.join(dir, `${index}-tools-list.json`), { at: now(), status, response: data });
    if (status !== 200 || data.error) fail(`tools/list failed (${status}): ${JSON.stringify(data.error ?? data)}`);
    for (const tool of data.result.tools) console.log(`${tool.name.padEnd(20)} ${tool.description}`);
    return;
  }
  const [tool, json = "{}"] = rest;
  if (!tool) fail("Usage: verify.mjs mcp <tool> [json arguments] | mcp --list");
  let argumentsValue;
  try { argumentsValue = JSON.parse(json); } catch { fail("Tool arguments must be valid JSON."); }
  const { status, data } = await mcpCall(run, "tools/call", { name: tool, arguments: argumentsValue });
  const record = { at: now(), tool, arguments: argumentsValue, status, isError: data.result?.isError ?? Boolean(data.error), content: [] };
  for (const [i, item] of (data.result?.content ?? []).entries()) {
    if (item.type === "image") {
      const file = path.join(dir, `${index}-${tool}-${i}.${(item.mimeType ?? "image/png").split("/")[1]}`);
      fs.writeFileSync(file, Buffer.from(item.data, "base64"));
      record.content.push({ type: "image", file });
      console.log(`image: ${file}`);
    } else {
      let parsed = item.text;
      try { parsed = JSON.parse(item.text); } catch { /* plain text */ }
      record.content.push({ type: item.type, value: parsed });
      console.log(typeof parsed === "string" ? parsed : JSON.stringify(parsed, null, 1));
    }
  }
  if (data.error) record.error = data.error;
  writeJson(path.join(dir, `${index}-${tool}.json`), record);
  if (status !== 200 || record.isError) { console.error(`MCP ${tool} failed (${status}): ${JSON.stringify(data.error ?? data.result?.content ?? data)}`); process.exitCode = 1; }
}

function status() {
  const run = loadRun();
  console.log(JSON.stringify({ ...run, alive: alive(run.pid), processes: markedProcesses(run.id).length }, null, 2));
}

async function cleanup(args) {
  const { options } = flags(args, ["run-dir"]);
  const runDir = options["run-dir"] ? path.resolve(options["run-dir"]) : runDirFromPointer();
  if (!runDir) { console.log("No verification run is recorded for this checkout. Nothing to clean."); return; }
  const run = loadRun(runDir);
  const report = { at: now(), steps: [] };
  const step = (name, detail) => { report.steps.push({ name, detail }); console.log(`${name}: ${detail}`); };

  if (has("agent-browser")) {
    for (const session of [run.session, `${run.session}-viewer`]) {
      const result = spawnSync("agent-browser", ["--session", session, "close"], { encoding: "utf8" });
      step("browser", `${session}: ${(result.stdout || result.stderr).trim() || "closed"}`);
    }
  }

  if (alive(run.pgid)) {
    try { process.kill(-run.pgid, "SIGTERM"); step("server", `sent SIGTERM to process group ${run.pgid}`); } catch (error) { step("server", error.message); }
    for (let i = 0; i < 30 && alive(run.pgid); i++) await sleep(500);
  }
  if (run.unit && spawnSync("systemctl", ["--user", "is-active", "--quiet", run.unit]).status === 0) {
    spawnSync("systemctl", ["--user", "stop", run.unit]);
    step("scope", `stopped ${run.unit}`);
  }
  let left = markedProcesses(run.id);
  if (left.length) {
    for (const pid of left) { try { process.kill(pid, "SIGTERM"); } catch { /* gone */ } }
    await sleep(3000);
    left = markedProcesses(run.id);
    for (const pid of left) { try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } }
    await sleep(500);
  }
  left = markedProcesses(run.id);
  step("processes", left.length ? `still running: ${left.join(", ")}` : "none left from this run");

  const scratch = path.resolve(run.scratch);
  if (path.basename(scratch) === "scratch" && path.dirname(scratch) === path.resolve(run.runDir) && fs.existsSync(scratch)) {
    fs.rmSync(scratch, { recursive: true, force: true });
    step("scratch", `removed ${scratch}`);
  }
  if (fs.existsSync(POINTER) && readJson(POINTER).runDir === run.runDir) fs.rmSync(POINTER);

  const free = await portFree(run.port);
  step("port", free ? `${run.port} is free` : `${run.port} is still in use`);
  const files = fs.existsSync(run.evidence) ? fs.readdirSync(run.evidence, { recursive: true }).length : 0;
  step("evidence", files ? `${files} entries kept in ${run.evidence}` : `missing: ${run.evidence}`);
  run.cleanedAt = now();
  saveRun(run);
  writeJson(path.join(run.evidence, "cleanup.json"), report);
  if (left.length || !free || !files) process.exitCode = 1;
}

// ---------- main ----------

const [command, ...args] = process.argv.slice(2);
const commands = {
  launch: () => launch(args), doctor, open: () => open(args),
  ab: () => passthrough(args, false), viewer: () => passthrough(args, true),
  capture: () => capture(args), api: () => api(args), mcp: () => mcp(args),
  status, cleanup: () => cleanup(args),
};
if (!command || command === "help" || command === "--help" || !commands[command]) {
  console.log(HELP);
  process.exitCode = command && !["help", "--help"].includes(command) ? 2 : 0;
} else {
  try {
    await commands[command]();
  } catch (error) {
    if (!(error instanceof Failure)) throw error;
    console.error(`verify-sharpner: ${error.message}`);
    process.exitCode = 1;
  }
}
