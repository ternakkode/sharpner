import { client, ndJsonStream, PROTOCOL_VERSION } from "@agentclientprotocol/sdk";
import { execFile, spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { providers, type Provider } from "../../shared/agent";
import type { Reference } from "../../shared/references";
import { agentEnvironment, referencePrompt } from "./references";

const adapters = {
  codex: "@agentclientprotocol/codex-acp",
  claude: "@agentclientprotocol/claude-agent-acp",
};

// Codex merges named servers from the member's CLI config even when ACP supplies
// an empty list. Disable those entries for this turn without touching the config.
async function codexEnvironment(script: string, cwd: string, signal: AbortSignal) {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [script, "cli", "mcp", "list", "--json"],
    { cwd, signal, env: agentEnvironment() },
  );
  const servers = z
    .array(
      z.object({
        name: z.string(),
        enabled: z.boolean(),
        transport: z.object({ type: z.string() }),
      }),
    )
    .parse(JSON.parse(stdout));
  const config = {
    web_search: "disabled",
    // Plugin entries need a transport even when disabled. Keep credential-bearing URLs and arguments out of the override.
    mcp_servers: Object.fromEntries(
      servers
        .filter((s) => s.enabled)
        .map(({ name, transport }) => [
          name,
          transport.type === "stdio"
            ? { enabled: false, command: "disabled" }
            : { enabled: false, url: "http://localhost" },
        ]),
    ),
    hooks: {},
    features: {
      shell_tool: false,
      unified_exec: false,
      hooks: false,
      apps: false,
      plugins: false,
      multi_agent: false,
      js_repl: false,
      image_generation: false,
      view_image: false,
    },
  };

  return { INITIAL_AGENT_MODE: "read-only", CODEX_CONFIG: JSON.stringify(config), NO_BROWSER: "1" };
}

const sessionMeta = {
  codex: { codex: { ephemeral: true } },
  claude: {
    claudeCode: {
      options: {
        tools: [],
        settingSources: [],
        strictMcpConfig: true,
        persistSession: false,
        allowDangerouslySkipPermissions: false,
        settings: { disableAllHooks: true },
      },
    },
  },
};

type AgentResponse = { text: string; imagesSkipped: boolean };

export async function askAgent(
  provider: Provider,
  prompt: string,
  signal: AbortSignal,
  references: Reference[] = [],
): Promise<AgentResponse> {
  const script = fileURLToPath(new URL("./index.js", import.meta.resolve(adapters[provider])));
  const cwd = await mkdtemp(join(tmpdir(), "sharpner-agent-"));

  try {
    const env = provider === "codex" ? await codexEnvironment(script, cwd, signal) : {};

    return await promptAgent(script, cwd, env, provider, prompt, signal, references);
  } catch {
    signal.throwIfAborted();
    throw new Error(
      `${providers[provider]} couldn’t finish. Check your ${provider} login and usage limits, then try again.`,
    );
  } finally {
    await rm(cwd, { force: true, recursive: true });
  }
}

async function promptAgent(
  script: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  provider: Provider,
  prompt: string,
  signal: AbortSignal,
  references: Reference[],
) {
  signal.throwIfAborted();
  const child = spawn(process.execPath, [script], {
    cwd,
    env: { ...agentEnvironment(), ...env },
    stdio: ["pipe", "pipe", "ignore"],
    detached: process.platform !== "win32",
  });
  let text = "";
  let sessionId: string | undefined;
  const connection = client()
    .onRequest("session/request_permission", () => ({ outcome: { outcome: "cancelled" } }))
    .onNotification("session/update", ({ params }) => {
      const { update } = params;

      if (
        params.sessionId !== sessionId ||
        update.sessionUpdate !== "agent_message_chunk" ||
        update.content.type !== "text"
      )
        return;

      text += update.content.text;

      if (text.length > 1_000_000) connection.close();
    })
    .connect(
      ndJsonStream(
        Writable.toWeb(child.stdin),
        Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
      ),
    );
  const agent = connection.agent;
  const cancel = () => {
    if (sessionId) void agent.notify("session/cancel", { sessionId }).catch(() => {});

    connection.close();
  };

  child.on("error", cancel);
  child.stdin.on("error", cancel);
  signal.addEventListener("abort", cancel, { once: true });

  try {
    signal.throwIfAborted();
    const init = await agent.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: {},
    });
    const session = await agent.request("session/new", {
      cwd,
      mcpServers: [],
      _meta: sessionMeta[provider],
    });

    sessionId = session.sessionId;
    const { blocks, imagesSkipped } = referencePrompt(references, init.agentCapabilities);
    const turn = await agent.request("session/prompt", {
      sessionId,
      prompt: [{ type: "text", text: prompt }, ...blocks],
    });

    if (turn.stopReason !== "end_turn") throw new Error("Incomplete turn");

    return { text, imagesSkipped };
  } finally {
    signal.removeEventListener("abort", cancel);
    connection.close();
    child.stdin.end();

    if (child.pid && process.platform !== "win32") {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        /* Already exited. */
      }
    } else child.kill();
  }
}
