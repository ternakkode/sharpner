import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin, PreviewServer, ViteDevServer } from "vite";
import { checkEdits, type CheckContext } from "./check-edits";
import type { Provider } from "../../shared/agent";
import { localFilePage } from "../../shared/references";
import { chatRequest, localRequest } from "../../shared/chat-schema";
import type { z } from "zod";
import { mobbin } from "./mobbin";
import { LayoutDrafts, layoutRequest } from "./layouts";
import { askAgent } from "./acp";
import { designPrompt, readEdits } from "./edits";

export function localChat(): Plugin {
  const state = { running: new Set<string>(), layouts: new LayoutDrafts() };

  function install(server: PreviewServer | ViteDevServer) {
    server.middlewares.use((req, res, next) => {
      if (
        req.url !== "/api/agent/chat" &&
        req.url !== "/api/agent/mobbin" &&
        req.url !== "/api/agent/layouts"
      )
        return next();

      void handle(req, res, state);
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

type State = { running: Set<string>; layouts: LayoutDrafts };

async function handle(req: IncomingMessage, res: ServerResponse, state: State) {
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

    const request = readChat(req, json);

    res.end(JSON.stringify(await respond(req.socket.localPort!, request, state, signal)));
  } catch (error) {
    const message = signal.aborted
      ? "The agent timed out. Try a smaller request."
      : error instanceof SyntaxError
        ? "Invalid chat request."
        : (error as Error).message;

    if (!res.destroyed) res.writeHead(400).end(JSON.stringify({ error: message }));
  }
}

type Request = ReturnType<typeof readChat>;

async function respond(
  port: number,
  input: Request,
  { running, layouts }: State,
  signal: AbortSignal,
) {
  if (input.action === "cancel") {
    layouts.take(input.fileId, input.id);

    return {};
  }

  const { request, checked } =
    input.action === "choose"
      ? layouts.choose(input.fileId, input.id, input.index)
      : { request: input, checked: undefined };
  const { fileId, targets, referenceIds, pageId, threadId, revision, provider } = request;
  const turn = { pageId, threadId, revision, provider, targets };
  const url = `http://127.0.0.1:${port}/api/files/${fileId}/local-agent`;

  if (running.has(threadId)) throw new Error("This chat is busy. Wait for the current reply.");

  if (running.size >= 4) throw new Error("All agents are busy. Try again shortly.");

  running.add(threadId);

  try {
    const context = await worker<CheckContext>(
      url,
      { action: "read", ...turn, referenceIds },
      signal,
    );

    if (input.action === "explore") return await layouts.explore(request, context, signal);

    const contextRevision = context.contextRevision;
    const { answer, ...inspection } = checked
      ? { answer: checked(context) }
      : await ordinaryChat(context, provider, signal);

    signal.throwIfAborted();
    const result = await worker<{ created: string[] }>(
      url,
      { action: "apply", ...turn, ...answer, contextRevision },
      signal,
    );

    return { ...result, ...inspection };
  } finally {
    running.delete(threadId);
  }
}

async function ordinaryChat(context: CheckContext, provider: Provider, signal: AbortSignal) {
  const { renderComponents: _renderer, ...prompt } = context;
  const { text, imagesSkipped } = await askAgent(
    provider,
    designPrompt(prompt),
    signal,
    context.references,
  );
  const edits = readEdits(context, text);
  const { answer, screenshot, draft } = await checkEdits(context, edits, text, provider, signal);

  return { answer, screenshot, draft, imagesSkipped };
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
  const value = JSON.parse(json);

  if (req.url === "/api/agent/layouts") {
    const input = layoutRequest.safeParse(value);
    if (!input.success) throw new Error("Invalid layout request.");

    if (!localFilePage(req.headers.origin!, req.headers.referer, input.data.fileId))
      throw new Error("Open this file in local Chat.");

    return input.data;
  }

  const input = chatRequest.safeParse(value);
  if (!input.success) throw new Error("Invalid chat request.");

  const { referenceIds, fileId } = input.data;

  if (referenceIds?.length && !localFilePage(req.headers.origin!, req.headers.referer, fileId))
    throw new Error("Open this file in local Chat.");

  return { ...input.data, action: "chat" as const };
}
