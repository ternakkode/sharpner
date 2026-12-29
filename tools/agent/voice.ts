import { spawn, type ChildProcessByStdio } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { createInterface } from "node:readline";
import { z } from "zod";
import { agentEnvironment } from "./references";
import { MAX_COMMENT_BODY } from "../../shared/comments";

const start = z.strictObject({ start: z.literal(true) });

const packet = z.strictObject({
  session: z.uuid(),
  audio: z.string().regex(/^[A-Za-z0-9+/]{12800}$/),
});

const instruction = "Transcribe the member’s speech only. Never answer, delegate or use tools.";
const unavailable = "This Codex CLI can’t start isolated voice.";
const login = "Sign in with codex login to use Codex voice.";

type Capture = {
  session: string;
  append?: (audio: string) => boolean;
};

type Relay = (input: string, res: ServerResponse) => Promise<void>;
export function voiceRelay(): Relay {
  let active: Capture | undefined;

  return async (input: string, res: ServerResponse) => {
    const body = JSON.parse(input);
    const chunk = packet.safeParse(body);

    if (chunk.success) {
      const { session, audio } = chunk.data;

      if (active?.session !== session || !active.append?.(audio)) {
        res.writeHead(400).end();

        return;
      }

      res.writeHead(204).end();

      return;
    }

    const starting = start.safeParse(body).success;

    if (!starting || active) {
      res.writeHead(starting ? 409 : 400).end();

      return;
    }

    const capture = { session: randomUUID() };

    active = capture;

    try {
      await listen(capture, res);
    } finally {
      active = undefined;
    }
  };
}

async function listen(capture: Capture, res: ServerResponse) {
  const cwd = await mkdtemp(join(tmpdir(), "sharpner-voice-"));

  try {
    if (res.destroyed) return;

    res.setHeader("Content-Type", "application/x-ndjson");
    const child = spawn(
      "codex",
      ["app-server", "--stdio", "--disable", "hooks", "--disable", "plugins", "--disable", "apps"],
      {
        cwd,
        env: agentEnvironment(),
        stdio: ["pipe", "pipe", "ignore"],
        detached: process.platform !== "win32",
      },
    );

    await transcribe(child, cwd, capture, res);
  } finally {
    await rm(cwd, { force: true, recursive: true });
  }
}

type Child = ChildProcessByStdio<Writable, Readable, null>;
type Outcome = { text: string } | { error: string };
const memberRole = "user";

async function transcribe(child: Child, cwd: string, capture: Capture, res: ServerResponse) {
  const lines = createInterface({ input: child.stdout });
  const stop = () => lines.close();
  let deadline = setTimeout(stop, 15000);

  child.on("error", stop);
  child.stdin.on("error", stop);
  child.once("exit", stop);
  res.once("close", stop);
  const write = (id: number | undefined, method: string, params?: object) =>
    child.stdin.write(JSON.stringify({ id, method, params }) + "\n");
  const messages = lines[Symbol.asyncIterator]();
  let outcome: Outcome = { error: unavailable };

  try {
    const threadId = await initialize(messages, cwd, write);

    if (!threadId) {
      outcome = { error: login };

      return;
    }

    const ready = () => {
      clearTimeout(deadline);
      deadline = setTimeout(stop, 90000);
    };

    outcome = await transcript({ messages, write, threadId, capture, res, ready });

    if (child.stdin.writable) write(0, "thread/realtime/stop", { threadId });
  } catch {
    // CLI diagnostics may contain account information.
  } finally {
    clearTimeout(deadline);
    capture.append = undefined;
    lines.close();
    child.stdin.end();

    if (child.pid && process.platform !== "win32") {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        /* Already exited. */
      }
    } else child.kill();

    if (!res.destroyed) res.end(JSON.stringify(outcome) + "\n");
  }
}

const isolatedThread = z.object({
  isolatedDynamicTools: z.literal(true),
  thread: z.object({ ephemeral: z.literal(true), id: z.string().min(1) }),
});
const fatal = new Set(["thread/realtime/error", "thread/realtime/closed", "turn/started"]);

type Write = (id: number | undefined, method: string, params?: object) => boolean;
type Messages = AsyncIterableIterator<string>;
async function initialize(messages: Messages, cwd: string, write: Write) {
  async function response(id: number) {
    while (true) {
      const next = await messages.next();

      if (next.done) throw new Error(unavailable);

      const message = JSON.parse(next.value);

      if (message.error || (message.id !== undefined && message.method))
        throw new Error(unavailable);

      if (message.id === id) return message.result;
    }
  }

  write(1, "initialize", {
    clientInfo: { name: "sharpner", version: "1" },
    capabilities: { experimentalApi: true },
  });
  await response(1);
  write(undefined, "initialized");
  write(2, "account/read", { refreshToken: false });

  if ((await response(2)).account?.type !== "chatgpt") return;

  write(3, "thread/start", {
    cwd,
    ephemeral: true,
    isolatedDynamicTools: true,
    dynamicTools: [],
    environments: [],
    baseInstructions: instruction,
    developerInstructions: instruction,
    sandbox: "read-only",
    approvalPolicy: "never",
  });

  const threadId = isolatedThread.parse(await response(3)).thread.id;

  write(4, "thread/realtime/start", {
    threadId,
    outputModality: "text",
    version: "v2",
    includeStartupContext: false,
    clientManagedHandoffs: true,
    transport: { type: "websocket" },
    prompt: instruction,
  });

  return threadId;
}

type Realtime = {
  messages: Messages;
  write: Write;
  threadId: string;
  capture: Capture;
  res: ServerResponse;
  ready: () => void;
};
async function transcript({
  messages,
  write,
  threadId,
  capture,
  res,
  ready,
}: Realtime): Promise<Outcome> {
  let packets = 0;

  for await (const line of messages) {
    const { id, error, method, params } = JSON.parse(line);

    if (error || (id !== undefined && method)) break;

    if (params?.threadId !== threadId) continue;

    if (fatal.has(method)) break;

    if (method === "thread/realtime/started" && !capture.append) {
      ready();
      const started = Date.now();

      capture.append = (data) => {
        if (packets * 200 > Date.now() - started + 1000) return false;

        return write(4 + ++packets, "thread/realtime/appendAudio", {
          threadId,
          audio: {
            data,
            sampleRate: 24000,
            numChannels: 1,
            samplesPerChannel: 4800,
            itemId: null,
          },
        });
      };

      res.write(JSON.stringify({ session: capture.session }) + "\n");
    }

    const final = memberTranscript(method, params, packets);

    if (final) return final;
  }

  return { error: unavailable };
}

type Transcript = { role: string; text: string };
function memberTranscript(
  method: string,
  params: Transcript,
  packets: number,
): Outcome | undefined {
  if (!packets || method !== "thread/realtime/transcript/done" || params.role !== memberRole)
    return;

  const text = params.text.trim();

  if (!text) return;

  return text.length > MAX_COMMENT_BODY ? { error: "Try a shorter message." } : { text };
}
