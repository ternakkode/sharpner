import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin, PreviewServer, ViteDevServer } from "vite";
import { checkEdits, type CheckContext } from "./check-edits";
import { localFilePage } from "../../shared/references";
import { chatRequest, localRequest } from "../../shared/chat-schema";
import type { z } from "zod";
import { mobbin } from "./mobbin";
import { voiceRelay } from "./voice";
import { elementAnswer } from "./element";
import { askAgent } from "./acp";
import { designPrompt, readEdits } from "./edits";

export function localChat(): Plugin {
  const voice = voiceRelay();
  const running = new Set<string>();

  function install(server: PreviewServer | ViteDevServer) {
    server.middlewares.use((req, res, next) => {
      if (
        req.url !== "/api/agent/chat" &&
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

    const { fileId, targets, referenceIds, element, ...turn } = readChat(req, json);

    if (element && !localFilePage(req.headers.origin!, req.headers.referer, fileId)) {
      res.writeHead(403).end(JSON.stringify({ error: "Inspect requires the local file editor." }));

      return;
    }
    const url = `http://127.0.0.1:${req.socket.localPort}/api/files/${fileId}/local-agent`;

    if (running.has(turn.threadId))
      throw new Error("This chat is busy. Wait for the current reply.");

    if (running.size >= 4) throw new Error("All agents are busy. Try again shortly.");

    running.add(turn.threadId);

    try {
      const { renderComponents, references, ...context } = await worker<CheckContext>(
        url,
        { action: "read", ...turn, targets, referenceIds },
        signal,
      );
      let imagesSkipped = false;
      const ask = async (prompt: string) => {
        const response = await askAgent(turn.provider, prompt, signal, references);

        imagesSkipped = response.imagesSkipped;

        return response.text;
      };
      const text = element ? null : await ask(designPrompt(context));
      const edits = element
        ? await elementAnswer(context, element, ask)
        : readEdits(context, text!);
      const { answer, screenshot, draft } = await checkEdits(
        { ...context, renderComponents, references },
        edits,
        text,
        turn.provider,
        signal,
      );

      signal.throwIfAborted();
      const result = await worker<{ created: string[] }>(
        url,
        {
          action: "apply",
          ...turn,
          targets,
          ...answer,
          visual: !!element?.patch,
          contextRevision: context.contextRevision,
        },
        signal,
      );

      res.end(
        JSON.stringify({ ...result, summary: answer.summary, screenshot, draft, imagesSkipped }),
      );
    } finally {
      running.delete(turn.threadId);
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

function readChat(req: IncomingMessage, json: string) {
  const input = chatRequest.safeParse(JSON.parse(json));
  if (!input.success) throw new Error("Invalid chat request.");

  const { referenceIds, fileId } = input.data;

  if (referenceIds?.length && !localFilePage(req.headers.origin!, req.headers.referer, fileId))
    throw new Error("Open this file in local Chat.");

  return input.data;
}
