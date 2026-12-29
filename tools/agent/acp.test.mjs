import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { agentOptions, withAgent } from "./acp";

const peer = vi.hoisted(() => ({ mode: "", account: "", children: [] }));

vi.mock("node:child_process", async (original) => {
  const child = await original();

  return {
    ...child,
    execFile: (_file, _args, _options, done) => done(null, { stdout: "[]" }),
    spawn: (file, _args, options) => {
      expect(options.env.OPENAI_API_KEY).toBeUndefined();
      expect(options.env.ANTHROPIC_API_KEY).toBeUndefined();
      expect(options.env.MOBBIN_API_KEY).toBeUndefined();

      const provider = options.env.CODEX_CONFIG ? "codex" : "claude";

      if (provider === "codex") {
        expect(options.env.INITIAL_AGENT_MODE).toBe("read-only");
        expect(JSON.parse(options.env.CODEX_CONFIG).features).toMatchObject({
          hooks: false,
          shell_tool: false,
          plugins: false,
          memories: false,
        });
      }

      const proc = child.spawn(
        file,
        [fileURLToPath(new URL("./fixtures/acp-peer.mjs", import.meta.url))],
        {
          ...options,
          env: { provider, mode: peer.mode, account: peer.account },
        },
      );

      peer.children.push(proc);

      return proc;
    },
  };
});

let home;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "sharpner-peer-"));
  await writeFile(join(home, "auth.json"), "");
  await writeFile(join(home, ".credentials.json"), "");
  vi.stubEnv("CODEX_HOME", home);
  vi.stubEnv("CLAUDE_CONFIG_DIR", home);
  vi.stubEnv("OPENAI_API_KEY", "synthetic");
  vi.stubEnv("ANTHROPIC_API_KEY", "synthetic");
  vi.stubEnv("MOBBIN_API_KEY", "synthetic");
  peer.account = "a@example.test";
  peer.mode = "load";
  peer.children = [];
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});

const chat = {
  fileId: "one",
  threadId: "first",
  provider: "codex",
  revision: 3,
  model: "b",
  effort: "high",
};
const turn = (extra = {}) =>
  withAgent({ ...chat, ...extra }, AbortSignal.timeout(5000), async (ask) =>
    JSON.parse((await ask("Current sources")).text),
  );

it.each(["codex", "claude"])(
  "resumes %s across processes, ignores replay and uses the same session for repair",
  async (provider) => {
    const first = await withAgent({ ...chat, provider }, AbortSignal.timeout(5000), async (ask) => {
      await ask("First answer");

      return JSON.parse((await ask("Repair")).text);
    });

    expect(first.result).toEqual({ model: "b", effort: "high", opened: "session/new", count: 2 });
    const loaded = await turn({ provider, binding: first.binding });

    expect(loaded.result).toMatchObject({
      model: "b",
      effort: "high",
      opened: "session/load",
      count: 1,
    });
    expect(loaded.binding).toEqual(first.binding);
    peer.mode = "resume";
    const resumed = await turn({ provider, binding: loaded.binding });

    expect(resumed.result.opened).toBe("session/resume");
    expect(resumed.binding.sessionId).toBe(first.binding.sessionId);
    expect(peer.children).toHaveLength(3);
  },
);

it("never opens another file, thread, provider or login and explains missing sessions", async () => {
  const { binding } = await turn();

  for (const change of [{ fileId: "two" }, { threadId: "second" }, { provider: "claude" }]) {
    const fresh = await turn({ ...change, binding });

    expect(fresh.result.opened).toBe("session/new");
    expect(fresh.binding.sessionId).not.toBe(binding.sessionId);
  }

  const forged = await turn({ binding: { ...binding, sessionId: "foreign" } });

  expect(forged.result.opened).toBe("session/new");
  peer.mode = "missing";
  const missing = await turn({ binding });

  expect(missing.notice).toMatch(/new agent session/);
  expect(missing.result.opened).toBe("session/new");
  peer.mode = "load";
  peer.account = "b@example.test";
  expect((await turn({ binding })).result.opened).toBe("session/new");
});

it("exposes only the selected model’s supported options and fails closed before prompting", async () => {
  const signal = AbortSignal.timeout(5000);
  const options = await agentOptions("codex", "b", signal);

  expect(options).toEqual({
    models: [
      { name: "a", value: "a" },
      { name: "b", value: "b" },
    ],
    efforts: [
      { name: "low", value: "low" },
      { name: "high", value: "high" },
    ],
  });
  await expect(turn({ model: "a" })).rejects.toThrow("unavailable");
  await expect(turn({ model: "agent" })).rejects.toThrow("unavailable");
  peer.mode = "ignore";
  await expect(turn()).rejects.toThrow("unavailable");
  peer.mode = "unsupported";
  await expect(turn()).rejects.toThrow("unavailable");
  const fallback = await turn({ model: undefined, effort: undefined });

  expect(fallback.binding).toBeUndefined();
  expect(fallback.notice).toMatch(/recent saved messages/);
});

it("stops a pending prompt without producing a reusable binding", async () => {
  peer.mode = "hang";
  const controller = new AbortController();
  const task = withAgent(chat, controller.signal, async (ask) => {
    const result = ask("Stop");

    setTimeout(() => controller.abort(), 50);

    return result;
  });

  await expect(task).rejects.toThrow(/abort/i);
});
