import type { z } from "zod";
import { scopeDesign } from "../shared/component-scope";
import { Hono, type HonoRequest } from "hono";
import { providers, type Provider } from "../shared/agent";
import { localRequest } from "../shared/chat-schema";
import type { Op } from "../shared/types";
import { fileFor, room } from "./data";
import { MEMBER } from "./member";
import { selectedReferences } from "./references";

export const localAgent = new Hono<{ Bindings: Env }>();

// Only the local Node server calls this route. Browser requests, including same-origin
// POSTs and requests from sandboxed designs, must never supply their own edits.
function isLocalAgent(req: HonoRequest, url: URL) {
  return (
    url.hostname === "127.0.0.1" &&
    !req.raw.headers.has("origin") &&
    !req.raw.headers.has("sec-fetch-site") &&
    req.header("x-sharpner-agent") === "local"
  );
}

function agentActor(provider: Provider, visual = false) {
  return {
    id: MEMBER.id,
    name: visual ? "Inspect" : providers[provider],
    avatar: MEMBER.avatar_url,
    agent: true,
  };
}

localAgent.post("/files/:id/local-agent", async (c) => {
  const url = new URL(c.req.url);

  if (!isLocalAgent(c.req, url)) {
    return c.json({ error: "Local agent required" }, 403);
  }

  const file = await fileFor(c.env, MEMBER.id, c.req.param("id"));

  if (!file) return c.json({ error: "File not found" }, 404);

  const input = localRequest.safeParse(await c.req.json());

  if (!input.success) return c.json({ error: "Invalid agent request" }, 400);

  const body = input.data;

  if (body.action === "options") return c.json({});

  const stub = room(c.env, file.id);

  if (body.action === "review") {
    const source = await reviewSource(stub, body);

    return source ? c.json(source) : c.json({ error: "The frame changed. Review it again." }, 409);
  }

  if (body.state && body.targets.length !== 1)
    return c.json({ error: "Select one frame for a new state." }, 400);

  if (body.action === "apply") {
    const result = await applyReply(stub, body, file.id, url.origin);

    return "error" in result ? c.json(result, 400) : c.json(result);
  }

  const context = await readContext(stub, body);

  if (!context)
    return c.json({ error: "This conversation changed. Send a new message to continue." }, 409);

  if ("error" in context) return c.json(context, 400);

  const references = await selectedReferences(c.env.DB, file.id, body.referenceIds);

  const binding = body.visual
    ? undefined
    : await stub.takeChatBinding(body.threadId, body.revision, body.provider);

  return c.json({ ...context, references, binding });
});

type LocalBody = z.infer<typeof localRequest>;
type Stub = ReturnType<typeof room>;
type ReviewBody = Extract<LocalBody, { action: "review" }>;

async function reviewSource(stub: Stub, body: ReviewBody) {
  const { id, rev } = body.target;
  const frame = await stub.node(id);

  if (frame?.kind !== "frame" || frame.pageId !== body.pageId || frame.rev !== rev) return null;

  const { name, kind, width, height, source } = frame;
  const { tokens, components } = await stub.designSystem();

  return {
    node: { id, rev, name, kind, width, height, source },
    design: scopeDesign(source, { tokens, components }),
    links: await stub.frameStates(id),
  };
}

type ApplyBody = Extract<LocalBody, { action: "apply" }>;
type ReadBody = Extract<LocalBody, { action: "read" }>;

async function applyReply(stub: Stub, body: ApplyBody, fileId: string, origin: string) {
  const { threadId, revision, pageId, state } = body;

  if (state && (body.visual || body.changes.length || body.frames.length > 1 || !body.designRev))
    return { error: "Only a new state frame is allowed." };

  if (
    body.changes.some(
      (change) => !body.targets.some((t) => t.id === change.id && t.rev === change.rev),
    )
  ) {
    return { error: "Edit outside the selection" };
  }

  const edits: Op[] = body.changes.map(({ id, source }) => ({
    t: "node.put",
    id,
    node: { source },
  }));

  const created = body.frames.map((frame) => ({
    t: "node.put" as const,
    id: crypto.randomUUID(),
    node: { ...frame, pageId, kind: "frame" as const },
  }));

  const actor = agentActor(body.provider, body.visual);

  await stub.apply(fileId, origin, [...edits, ...created], actor, {
    threadId,
    revision,
    pageId,
    targets: body.targets,
    summary: body.summary,
    contextRevision: body.contextRevision,
    agent: body.visual
      ? undefined
      : { provider: body.provider, model: body.model, effort: body.effort, binding: body.binding },
    stateTurn: state ? { state, designRev: body.designRev! } : undefined,
  });

  return { created: created.map((n) => n.id) };
}

async function readContext(stub: Stub, body: ReadBody) {
  const { threadId, revision, pageId, state } = body;
  const thread = await stub.comment(threadId);
  const page = (await stub.pages()).find((p) => p.id === pageId);

  if (
    !page ||
    thread.anchor.pageId !== pageId ||
    thread.revision !== revision ||
    thread.messages.at(-1)?.author.agent
  ) {
    return null;
  }

  const messages = thread.messages
    .slice(-16)
    .map((m) => ({ author: m.author.agent ? "agent" : "member", body: m.body }));
  const pin = thread.anchor.unpinned ? undefined : { x: thread.anchor.x, y: thread.anchor.y };

  const { context, renderComponents, designRev } = await stub.chatContext(
    {
      pageId,
      targets: body.targets,
      messages,
      pin,
    },
    true,
  );

  if (state && context.nodes[0]?.kind !== "frame")
    return { error: "Select one frame for a new state." };

  return { ...context, renderComponents, state, designRev: state ? designRev : undefined };
}
