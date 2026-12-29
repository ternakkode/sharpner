import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin, PreviewServer, ViteDevServer } from "vite";
import { checkEdits, type CheckContext } from "./check-edits";
import { reviewFrame } from "./review-frame";
import type { ReviewSource } from "../../shared/frame-review";
import { chatRequest, localRequest, reviewRequest } from "../../shared/chat-schema";
import type { z } from "zod";
import { askAgent } from "./acp";
import { designPrompt, readEdits } from "./edits";

export function localChat(): Plugin {
  const running = new Set<string>();

  function install(server: PreviewServer | ViteDevServer) {
    server.middlewares.use((req, res, next) => {
      if (req.url !== "/api/agent/chat" && req.url !== "/api/agent/review") return next();

      void handle(req, res, running);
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

async function handle(req: IncomingMessage, res: ServerResponse, running: Set<string>) {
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
    const request = await readRequest(req);
    const { fileId, ...body } = request;
    const url = `http://127.0.0.1:${req.socket.localPort}/api/files/${fileId}/local-agent`;
    const key = "threadId" in body ? body.threadId : crypto.randomUUID();

    if (running.has(key)) throw new Error("This chat is busy. Wait for the current reply.");

    if (running.size >= 4) throw new Error("All agents are busy. Try again shortly.");

    running.add(key);

    try {
      if ("target" in body) {
        const source = await worker<ReviewSource>(url, { action: "review", ...body }, signal);

        res.end(JSON.stringify(await reviewFrame(source, signal)));

        return;
      }

      const { targets, ...turn } = body;
      const { renderComponents, designRev, ...context } = await worker<
        CheckContext & { designRev?: string }
      >(url, { action: "read", ...turn, targets }, signal);
      const text = await askAgent(turn.provider, designPrompt(context), signal);
      const edits = readEdits(context, text);
      const { answer, screenshot, draft } = await checkEdits(
        { ...context, renderComponents },
        edits,
        text,
        turn.provider,
        signal,
      );

      signal.throwIfAborted();
      const result = await worker<{ created: string[] }>(
        url,
        { action: "apply", ...turn, targets, designRev, ...answer },
        signal,
      );

      res.end(JSON.stringify({ ...result, screenshot, draft }));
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

async function readRequest(req: IncomingMessage) {
  let json = "";

  req.setEncoding("utf8");

  for await (const chunk of req) {
    json += chunk;

    if (json.length > 16_384) throw new Error("Chat request too large.");
  }

  const review = req.url === "/api/agent/review";
  const schema = review ? reviewRequest : chatRequest;
  const input = schema.safeParse(JSON.parse(json));
  if (!input.success) throw new Error(review ? "Invalid frame review." : "Invalid chat request.");

  return input.data;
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
