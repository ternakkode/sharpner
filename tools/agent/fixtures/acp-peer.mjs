import { createInterface } from "node:readline";

const { mode, provider, account } = process.env;
const send = (payload) => console.log(JSON.stringify({ jsonrpc: "2.0", ...payload }));
const chunk = (sessionId, text) =>
  send({
    method: "session/update",
    params: {
      sessionId,
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
    },
  });
const effortKey = provider === "codex" ? "reasoning_effort" : "effort";
let model = "a";
let effort = "low";
let opened;
let sessionId;
let count = 0;
let pending;
const select = (id, currentValue, values) => ({
  id,
  name: id,
  currentValue,
  type: "select",
  options: values.map((value) => ({ value, name: value, description: "private" })),
});
const options = () =>
  mode === "unsupported"
    ? []
    : [
        select("mode", "read-only", ["read-only", "agent"]),
        select("model", model, ["a", "b"]),
        select(effortKey, effort, model === "a" ? ["low"] : ["low", "high"]),
      ];

function checkGuards(params) {
  if (params.mcpServers.length) process.exit(1);

  const opts = params._meta.claudeCode?.options;

  if (
    provider === "claude" &&
    (opts.tools.length ||
      opts.settingSources.length ||
      !opts.strictMcpConfig ||
      opts.allowDangerouslySkipPermissions ||
      !opts.settings.disableAllHooks)
  )
    process.exit(1);
}

function setup(method, params, id) {
  checkGuards(params);
  opened = method;
  sessionId = params.sessionId ?? crypto.randomUUID();

  if (params.sessionId) chunk(sessionId, '{"summary":"Old edit","frames":[{}]}');

  if (mode === "missing" && params.sessionId) {
    send({ id, error: { code: -32002, message: "private" } });
  } else {
    send({ id, result: { sessionId, configOptions: options() } });
  }
}

function configure(params, id) {
  if (params.configId === "model") model = params.value;
  else if (params.configId === effortKey && mode !== "ignore") effort = params.value;
  else if (mode !== "ignore") process.exit(1);

  send({ id, result: { configOptions: options() } });
}

function prompt(params, id) {
  pending = id;

  if (params.sessionId !== sessionId || params.prompt[0].text.includes("private")) process.exit(1);

  if (mode === "hang") return;

  chunk("other", "old reply");
  send({
    id: 100,
    method: "session/request_permission",
    params: { sessionId, options: [], toolCall: { toolCallId: "x", title: "Test" } },
  });
}

for await (const line of createInterface({ input: process.stdin })) {
  const { method, params, id, result } = JSON.parse(line);

  if (method === "initialize") {
    send({
      id,
      result: {
        protocolVersion: 1,
        agentCapabilities: {
          auth: { status: {} },
          loadSession: mode !== "unsupported",
          sessionCapabilities: mode === "resume" ? { resume: {} } : {},
        },
      },
    });
  } else if (method === "auth/status") {
    send({
      id,
      result: {
        state: "authenticated",
        accounts: [{ label: "synthetic", email: account, active: true }],
      },
    });
  } else if (["session/new", "session/load", "session/resume"].includes(method)) {
    setup(method, params, id);
  } else if (method === "session/set_config_option") {
    configure(params, id);
  } else if (method === "session/prompt") {
    prompt(params, id);
  } else if (id === 100 && result?.outcome?.outcome === "cancelled") {
    chunk(sessionId, JSON.stringify({ model, effort, opened, count: ++count }));
    send({ id: pending, result: { stopReason: "end_turn" } });
  } else process.exit(1);
}
