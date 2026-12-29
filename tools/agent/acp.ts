import {
  client,
  ndJsonStream,
  PROTOCOL_VERSION,
  type AuthStatusResponse,
  type AgentCapabilities,
  type ClientContext,
  type NewSessionResponse,
} from "@agentclientprotocol/sdk";
import { execFile, spawn } from "node:child_process";
import { mkdir, rm, stat } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  providers,
  type Provider,
  type AgentBinding,
  type AgentOptions,
  type AgentSettings,
} from "../../shared/agent";
import type { Reference } from "../../shared/references";
import { referencePrompt } from "./references";
import { choices, ChoiceError, configure, currentSettings } from "./session-options";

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
    { cwd, signal, env: cliEnvironment("codex") },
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
    sandbox_mode: "read-only",
    approval_policy: "never",
    features: {
      memories: false,
      external_agent_memory_import: false,
      code_mode: false,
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

function cliEnvironment(provider: Provider): NodeJS.ProcessEnv {
  const { HOME, PATH, USER, SystemRoot, LANG, CODEX_HOME, CLAUDE_CONFIG_DIR } = process.env;

  return {
    HOME,
    PATH,
    USER,
    SystemRoot,
    LANG,
    ...(provider === "codex" ? { CODEX_HOME } : { CLAUDE_CONFIG_DIR }),
  };
}

function sessionMeta(provider: Provider, persist: boolean) {
  if (provider === "codex") return { codex: { ephemeral: !persist } };

  return {
    claudeCode: {
      options: {
        tools: [],
        settingSources: [],
        strictMcpConfig: true,
        persistSession: persist,
        allowDangerouslySkipPermissions: false,
        settings: { disableAllHooks: true, autoMemoryEnabled: false },
      },
    },
  };
}

type Conversation = AgentSettings & {
  fileId: string;
  threadId: string;
  revision: number;
  provider: Provider;
  binding?: AgentBinding;
};
export type Prompt = (text: string, references?: Reference[]) => Promise<AgentResponse>;
type AgentResponse = { text: string; imagesSkipped: boolean };
type Adapter = {
  agent: ClientContext;
  login: () => Promise<AuthStatusResponse | undefined>;
  capabilities: AgentCapabilities;
  provider: Provider;
  cwd: string;
  directory: string;
  prompt: (id: string, text: string, references: Reference[]) => Promise<AgentResponse>;
};

export function agentOptions(
  provider: Provider,
  model: string | undefined,
  signal: AbortSignal,
): Promise<AgentOptions> {
  return withAdapter(provider, signal, undefined, async (adapter) =>
    choices(await preview(adapter, model), provider),
  );
}

async function preview(adapter: Adapter, model?: string) {
  const { agent, provider, capabilities, cwd } = adapter;
  const _meta = sessionMeta(provider, false);

  if (!model && capabilities.sessionCapabilities?.options)
    return (await agent.request("session/options", { cwd, _meta })).configOptions;

  const session = await agent.request("session/new", { cwd, mcpServers: [], _meta });

  return configure(agent, session.sessionId, provider, session.configOptions, { model });
}

// A login file replacement or refresh invalidates the scope. Never read its contents.
// ACP display names alone cannot identify a login, and API keys can be anonymous.
async function activeAccount(adapter: Adapter) {
  const { capabilities } = adapter;

  if (!capabilities.auth?.status) return;

  const status = await adapter.login();

  if (status?.state !== "authenticated") return;

  const accounts = (status.accounts ?? []).filter((item) => item.active);

  if (accounts.length !== 1 || !accounts[0]!.email) return;

  return accounts[0];
}

async function loginScope(adapter: Adapter, conversation: Conversation) {
  const { provider } = adapter;

  if (!adapter.capabilities.sessionCapabilities?.resume && !adapter.capabilities.loadSession)
    return;

  const account = await activeAccount(adapter);

  if (!account) return;

  const path =
    provider === "codex"
      ? join(process.env.CODEX_HOME || join(homedir(), ".codex"), "auth.json")
      : join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), ".credentials.json");
  const file = await stat(path, { bigint: true }).catch(() => undefined);

  if (!file?.isFile()) return;

  return JSON.stringify([
    provider,
    conversation.fileId,
    conversation.threadId,
    path,
    String(file.dev),
    String(file.ino),
    String(file.ctimeNs),
    account.email,
    account.organization,
  ]);
}

function sessionScope(login: string, directory: string, sessionId: string) {
  return createHash("sha256")
    .update(JSON.stringify([login, directory, sessionId]))
    .digest("hex");
}

type AgentResult<T> = { result: T; binding?: AgentBinding; notice?: string };

export function withAgent<T>(
  chat: Conversation,
  signal: AbortSignal,
  run: (prompt: Prompt) => Promise<T>,
): Promise<AgentResult<T>> {
  const { provider, model, effort } = chat;

  return withAdapter(provider, signal, chat.binding?.directory, async (adapter) => {
    const { directory } = adapter;
    const login = await loginScope(adapter, chat);
    const previous =
      login &&
      chat.binding &&
      chat.binding.scope === sessionScope(login, directory, chat.binding.sessionId)
        ? chat.binding
        : undefined;
    const session = await openSession(adapter, !!login, previous, signal);
    const { sessionId, resumed } = session;

    await applySettings(adapter, session, chat, resumed ? previous : undefined);

    const ask: Prompt = async (text, references = []) => {
      if (login && login !== (await loginScope(adapter, chat)))
        throw new Error("The agent login changed. Retry to start a new session.");

      signal.throwIfAborted();

      return adapter.prompt(sessionId, text, references);
    };

    const result = await run(ask).catch((error: Error) => {
      throw new TurnError(error.message);
    });

    signal.throwIfAborted();
    const binding =
      login && login === (await loginScope(adapter, chat))
        ? { scope: sessionScope(login, directory, sessionId), directory, sessionId, model, effort }
        : undefined;
    const notice = !binding
      ? "Session continuity unavailable. Chat uses recent saved messages."
      : !resumed && chat.revision > 1
        ? "Started a new agent session with recent saved messages."
        : undefined;

    return { result, binding, notice };
  });
}

class TurnError extends Error {}

async function applySettings(
  adapter: Adapter,
  session: NewSessionResponse,
  settings: AgentSettings,
  previous?: AgentBinding,
) {
  const { provider, agent } = adapter;
  const { model, effort } = settings;
  const reset = previous && ((previous.model && !model) || (previous.effort && !effort));
  const defaults = reset ? currentSettings(await preview(adapter, model), provider) : {};
  const options = await configure(agent, session.sessionId, provider, session.configOptions, {
    model: model ?? defaults.model,
    effort: effort ?? defaults.effort,
  });

  checkMode(
    provider,
    options?.find((option) => option.id === "mode")?.currentValue ?? session.modes?.currentModeId,
  );
}

function checkMode(provider: Provider, mode?: string | boolean) {
  if ((provider === "codex" && mode && mode !== "read-only") || mode === "bypassPermissions")
    throw new TurnError("The agent session isn’t read-only. Retry to start a new session.");
}

async function openSession(
  adapter: Adapter,
  persist: boolean,
  previous: AgentBinding | undefined,
  signal: AbortSignal,
) {
  const { agent, capabilities, cwd, provider } = adapter;
  const setup = { cwd, mcpServers: [], _meta: sessionMeta(provider, persist) };

  if (previous) {
    const method = capabilities.sessionCapabilities?.resume ? "session/resume" : "session/load";

    try {
      const session = await agent.request(method, { ...setup, sessionId: previous.sessionId });

      return { ...session, sessionId: previous.sessionId, resumed: true };
    } catch {
      signal.throwIfAborted();
    }
  }

  const session: NewSessionResponse = await agent.request("session/new", setup);

  return { ...session, resumed: false };
}

async function withAdapter<T>(
  provider: Provider,
  signal: AbortSignal,
  directory: string = randomUUID(),
  run: (adapter: Adapter) => Promise<T>,
): Promise<T> {
  const script = fileURLToPath(new URL("./index.js", import.meta.resolve(adapters[provider])));
  const cwd = join(tmpdir(), "sharpner-agent-" + z.uuid().parse(directory));

  try {
    await mkdir(cwd, { mode: 0o700 });

    try {
      const env = provider === "codex" ? await codexEnvironment(script, cwd, signal) : {};

      return await connect(script, cwd, env, provider, signal, (adapter) =>
        run({ ...adapter, directory }),
      );
    } finally {
      await rm(cwd, { force: true, recursive: true });
    }
  } catch (error) {
    signal.throwIfAborted();

    if (error instanceof ChoiceError || error instanceof TurnError) throw error;

    throw new Error(
      `${providers[provider]} couldn’t finish. Check your ${provider} login and usage limits, then try again.`,
    );
  }
}

async function connect<T>(
  script: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  provider: Provider,
  signal: AbortSignal,
  run: (adapter: Omit<Adapter, "directory">) => Promise<T>,
) {
  signal.throwIfAborted();
  const child = spawn(process.execPath, [script], {
    cwd,
    env: { ...cliEnvironment(provider), ...env },
    stdio: ["pipe", "pipe", "ignore"],
    detached: process.platform !== "win32",
  });
  let text = "";
  let sessionId: string | undefined;
  const auth = observeLogin(signal);
  const connection = client()
    .onNotification("auth/status_update", ({ params }) => auth.update(params))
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
    const capabilities = init.agentCapabilities ?? {};

    return await run({
      agent,
      provider,
      cwd,
      capabilities,
      login: () => auth.read(agent),
      async prompt(id, prompt, references) {
        const { blocks, imagesSkipped } = referencePrompt(references, capabilities);

        // Only this interval accepts text. Load replay and setup notifications
        // arrive before the session is armed for a new answer.
        text = "";
        sessionId = id;
        const turn = await agent
          .request("session/prompt", {
            sessionId,
            prompt: [{ type: "text", text: prompt }, ...blocks],
          })
          .catch(() => {
            throw new Error(
              `${providers[provider]} couldn’t finish. Check your login and usage limits.`,
            );
          });

        sessionId = undefined;

        if (turn.stopReason !== "end_turn" || text.length > 1_000_000)
          throw new Error("Incomplete turn");

        return { text, imagesSkipped };
      },
    });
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

// Codex can answer "unknown" before its asynchronous account check completes.
function observeLogin(signal: AbortSignal) {
  let status: AuthStatusResponse | undefined;
  let received: () => void;
  const ready = new Promise<void>((resolve) => {
    received = resolve;
  });

  return {
    update(next: AuthStatusResponse) {
      status = next;

      if (next.state !== "unknown") received();
    },
    async read(agent: ClientContext) {
      if (!status || status.state === "unknown") {
        const response = await agent.request("auth/status", {}).catch(() => undefined);

        if (response && response.state !== "unknown") status = response;

        if (!status || status.state === "unknown")
          await Promise.race([ready, delay(4000, undefined, { signal, ref: false })]);
      }

      return status;
    },
  };
}
