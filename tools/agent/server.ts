import { LayoutDrafts, layoutRequest } from "./layouts";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin, PreviewServer, ViteDevServer } from "vite";
import { checkEdits, type CheckContext } from "./check-edits";
import { localFilePage } from "../../shared/references";
import { reviewFrame } from "./review-frame";
import type { ReviewSource } from "../../shared/frame-review";
import { chatRequest, localRequest, optionsRequest, reviewRequest } from "../../shared/chat-schema";
import type { z } from "zod";
import { mobbin } from "./mobbin";
import { voiceRelay } from "./voice";
import { elementAnswer } from "./element";
import { agentOptions, withAgent, type Prompt } from "./acp";
import type { AgentBinding } from "../../shared/agent";
import { designPrompt, readEdits } from "./edits";

export function localChat(): Plugin {
  const voice = voiceRelay();
  const running = new Set<string>();
  const layouts = new LayoutDrafts();

  function install(server: PreviewServer | ViteDevServer) {
    server.middlewares.use((req, res, next) => {
      if (
        req.url !== "/api/agent/chat" &&
        req.url !== "/api/agent/options" &&
        req.url !== "/api/agent/layouts" &&
        req.url !== "/api/agent/review" &&
        req.url !== "/api/agent/mobbin" &&
        req.url !== "/api/agent/voice"
      )
        return next();

      void handle(req, res, running, voice, layouts);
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
  layouts: LayoutDrafts,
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

    const input = readRequest(req, json);

    if (!localFilePage(req.headers.origin!, req.headers.referer, input.fileId)) {
      res.writeHead(403).end(JSON.stringify({ error: "Chat requires the local file editor." }));

      return;
    }

    res.end(JSON.stringify(await respond(req, input, running, layouts, signal)));
  } catch (error) {
    if (!res.destroyed) {
      const message = errorMessage(error instanceof Error ? error : null, signal);

      res.writeHead(400).end(JSON.stringify({ error: message }));
    }
  }
}

async function respond(
  req: IncomingMessage,
  input: ReturnType<typeof readRequest>,
  running: Set<string>,
  layouts: LayoutDrafts,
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

  const { fileId } = request;
  const key = "threadId" in request ? `${fileId}:${request.threadId}` : crypto.randomUUID();

  const url = `http://127.0.0.1:${req.socket.localPort}/api/files/${fileId}/local-agent`;

  if (running.has(key)) throw new Error("This chat is busy. Wait for the current reply.");

  if (running.size >= 4) throw new Error("All agents are busy. Try again shortly.");

  running.add(key);

  try {
    if (!("threadId" in request) && request.action === "options") {
      await worker(url, { action: "options" }, signal);
      return await agentOptions(
        request.provider,
        request.model,
        AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
      );
    }

    if ("target" in request) {
      const { pageId, target } = request;
      const source = await worker<ReviewSource>(url, { action: "review", pageId, target }, signal);

      return await reviewFrame(source, signal);
    }

    if (input.action === "explore" || checked) {
      const { targets, referenceIds, pageId, threadId, revision, provider, model, effort } =
        request;
      const turn = { targets, pageId, threadId, revision, provider, model, effort };
      const context = await worker<CheckContext & { binding?: AgentBinding }>(
        url,
        { action: "read", ...turn, referenceIds, visual: !!checked },
        signal,
      );

      if (!checked) return await layouts.explore(request, context, signal);

      const { answer, binding, notice } = checked(context);

      signal.throwIfAborted();
      const result = await worker<{ created: string[] }>(
        url,
        { action: "apply", ...turn, ...answer, binding, contextRevision: context.contextRevision },
        signal,
      );

      return { created: result.created, summary: answer.summary, notice };
    }

    if (input.action !== "chat") throw new Error("Invalid chat request.");

    const { action: _action, ...chat } = input;

    return await chatTurn(url, chat, signal);
  } finally {
    running.delete(key);
  }
}

function errorMessage(error: Error | null, signal: AbortSignal) {
  if (signal.aborted) return "The agent timed out. Try a smaller request.";

  if (error instanceof SyntaxError) return "Invalid chat request.";

  return error?.message ?? "Chat unavailable.";
}

async function chatTurn(url: string, request: z.infer<typeof chatRequest>, signal: AbortSignal) {
  const { fileId, targets, referenceIds, element, ...turn } = request;
  const visual = !!element?.patch;
  const { renderComponents, binding, designRev, ...context } = await worker<
    CheckContext & { designRev?: string; binding?: AgentBinding }
  >(url, { action: "read", ...turn, targets, referenceIds, visual }, signal);

  const run = async (ask?: Prompt) => {
    let imagesSkipped = false;
    const prompt = async (text: string) => {
      if (!ask) throw new Error("Manual edits cannot prompt an agent.");
      const response = await ask(text, context.references);
      imagesSkipped = response.imagesSkipped;
      return response.text;
    };
    const text = element ? null : await prompt(designPrompt(context));
    const edits = element
      ? await elementAnswer(context, element, prompt)
      : readEdits(context, text!);
    const checked = await checkEdits({ ...context, renderComponents }, edits, text, ask, signal);

    return { ...checked, imagesSkipped };
  };
  const session = visual
    ? { result: await run(), binding: undefined, notice: undefined }
    : await withAgent({ ...turn, fileId, binding }, signal, run);
  const { answer, screenshot, draft, imagesSkipped } = session.result;

  signal.throwIfAborted();
  const result = await worker<{ created: string[] }>(
    url,
    {
      action: "apply",
      ...turn,
      targets,
      ...answer,
      visual,
      binding: draft ? undefined : session.binding,
      designRev,
      contextRevision: context.contextRevision,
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

function readRequest(req: IncomingMessage, json: string) {
  if (req.url === "/api/agent/review") {
    const review = reviewRequest.safeParse(JSON.parse(json));
    if (!review.success) throw new Error("Invalid frame review.");

    return { ...review.data, action: "review" as const };
  }

  const value = JSON.parse(json);

  if (req.url === "/api/agent/layouts") {
    const input = layoutRequest.safeParse(value);
    if (!input.success) throw new Error("Invalid layout request.");

    return input.data;
  }

  if (req.url === "/api/agent/options") {
    const input = optionsRequest.safeParse(value);
    if (!input.success) throw new Error("Invalid agent options.");
    return { ...input.data, action: "options" as const };
  }

  const input = chatRequest.safeParse(value);
  if (!input.success) throw new Error("Invalid chat request.");

  return { ...input.data, action: "chat" as const };
}
