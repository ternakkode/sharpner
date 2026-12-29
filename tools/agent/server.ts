import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin, PreviewServer, ViteDevServer } from "vite";
import { checkEdits, type CheckContext } from "./check-edits";
import { localFilePage } from "../../shared/references";
import type { AgentBinding } from "../../shared/agent";
import { chatRequest, localRequest, optionsRequest } from "../../shared/chat-schema";
import type { z } from "zod";
import { mobbin } from "./mobbin";
import { voiceRelay } from "./voice";
import { agentOptions, withAgent } from "./acp";
import { designPrompt, readEdits } from "./edits";

export function localChat(): Plugin {
  const voice = voiceRelay();
  const running = new Set<string>();

  function install(server: PreviewServer | ViteDevServer) {
    server.middlewares.use((req, res, next) => {
      if (
        req.url !== "/api/agent/chat" &&
        req.url !== "/api/agent/options" &&
        req.url !== "/api/agent/mobbin" &&
        req.url !== "/api/agent/voice"
      )
        return next();

      void handle(req, res, running, voice);
    });
  }

  return {
    name: "sharpner-local-chat",
    enforce: "pre",
    configureServer: install,
    configurePreviewServer: install,
  };
}

function isLocalEditor(req: IncomingMessage) {
  const { host, origin } = req.headers;
  const { localPort, remoteAddress } = req.socket;

  return (
    req.method === "POST" &&
    remoteAddress === "127.0.0.1" &&
    (host === `127.0.0.1:${localPort}` || host === `localhost:${localPort}`) &&
    origin === `http://${host}` &&
    req.headers["content-type"] === "application/json" &&
    !req.headers.forwarded &&
    !req.headers["x-forwarded-for"] &&
    !req.headers["x-forwarded-host"]
  );
}

async function handle(
  req: IncomingMessage,
  res: ServerResponse,
  running: Set<string>,
  voice: ReturnType<typeof voiceRelay>,
) {
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");

  if (!isLocalEditor(req)) {
    res.writeHead(403).end(JSON.stringify({ error: "Chat requires local Sharpner." }));

    return;
  }

  const controller = new AbortController();

  res.once("close", () => controller.abort());
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(180_000)]);

  try {
    const json = await readBody(req);

    if (req.url === "/api/agent/mobbin") {
      res.end(JSON.stringify(await mobbin(req, json, signal)));

      return;
    }

    if (req.url === "/api/agent/voice") {
      await voice(json, res).catch(() => {
        if (!res.destroyed) res.writeHead(400).end(JSON.stringify({ error: "Voice unavailable." }));
      });

      return;
    }

    const request = readChat(req, json);
    const { fileId, provider, model } = request;
    const url = `http://127.0.0.1:${req.socket.localPort}/api/files/${fileId}/local-agent`;
    const key = "threadId" in request ? `${fileId}:${request.threadId}` : crypto.randomUUID();

    if (running.has(key)) throw new Error("This chat is busy. Wait for the current reply.");

    if (running.size >= 4) throw new Error("All agents are busy. Try again shortly.");

    running.add(key);

    try {
      if (!("threadId" in request)) {
        await worker(url, { action: "options" }, signal);
        res.end(
          JSON.stringify(
            await agentOptions(
              provider,
              model,
              AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
            ),
          ),
        );

        return;
      }

      res.end(JSON.stringify(await runTurn(url, request, signal)));
    } finally {
      running.delete(key);
    }
  } catch (error) {
    const message = signal.aborted
      ? "The agent timed out. Try a smaller request."
      : error instanceof SyntaxError
        ? "Invalid chat request."
        : (error as Error).message;

    if (!res.destroyed) res.writeHead(400).end(JSON.stringify({ error: message }));
  }
}

type ChatRequest = z.infer<typeof chatRequest>;

async function runTurn(url: string, request: ChatRequest, signal: AbortSignal) {
  const { fileId, targets, referenceIds, ...turn } = request;
  const { renderComponents, binding, ...context } = await worker<
    CheckContext & { binding?: AgentBinding }
  >(url, { action: "read", ...turn, targets, referenceIds }, signal);
  const prompt = designPrompt(context);
  const session = await withAgent({ ...turn, fileId, binding }, signal, async (ask) => {
    const { text, imagesSkipped } = await ask(prompt, context.references);
    const checked = await checkEdits(
      { ...context, renderComponents },
      readEdits(context, text),
      text,
      ask,
      signal,
    );

    return { ...checked, imagesSkipped };
  });
  const { answer, screenshot, draft, imagesSkipped } = session.result;

  signal.throwIfAborted();
  const result = await worker<{ created: string[] }>(
    url,
    {
      action: "apply",
      ...turn,
      targets,
      ...answer,
      contextRevision: context.contextRevision,
      binding: draft ? undefined : session.binding,
    },
    signal,
  );

  return {
    created: result.created,
    summary: answer.summary,
    screenshot,
    draft,
    imagesSkipped,
    notice: session.notice,
  };
}

async function worker<T>(
  url: string,
  input: z.infer<typeof localRequest>,
  signal: AbortSignal,
): Promise<T> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", "x-sharpner-agent": "local" },
    redirect: "error",
    body: JSON.stringify(input),
    signal,
  });
  const result = (await response.json()) as T & { error?: string };

  if (!response.ok) throw new Error(result.error ?? "Couldn’t open this design.");

  return result;
}

async function readBody(req: IncomingMessage) {
  let json = "";

  req.setEncoding("utf8");

  for await (const chunk of req) {
    json += chunk;

    if (json.length > 16_384) throw new Error("Chat request too large.");
  }

  return json;
}

function readChat(
  req: IncomingMessage,
  json: string,
): ChatRequest | z.infer<typeof optionsRequest> {
  const schema = req.url === "/api/agent/options" ? optionsRequest : chatRequest;
  const input = schema.safeParse(JSON.parse(json));
  if (!input.success) throw new Error("Invalid chat request.");

  const { fileId } = input.data;

  if (!localFilePage(req.headers.origin!, req.headers.referer, fileId))
    throw new Error("Open this file in local Chat.");

  return input.data;
}
