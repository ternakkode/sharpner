import type { z } from "zod";
import { Hono, type HonoRequest } from "hono";
import { hasSource, providers, type SelectionContext } from "../shared/agent";
import { localRequest } from "../shared/chat-schema";
import { scopeDesign } from "../shared/component-scope";
import type { Op } from "../shared/types";
import { fileFor, room } from "./data";
import { MEMBER } from "./member";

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
  const stub = room(c.env, file.id);

  if (body.action === "review") {
    const source = await reviewSource(stub, body);

    return source ? c.json(source) : c.json({ error: "The frame changed. Review it again." }, 409);
  }

  if (body.state && body.targets.length !== 1)
    return c.json({ error: "Select one frame for a new state." }, 400);

  if (body.action === "apply") {
    return c.json(await applyReply(stub, body, file.id, url.origin));
  }

  const result = await readContext(stub, body);

  return result
    ? c.json(result)
    : c.json({ error: "This conversation changed. Send a new message to continue." }, 409);
});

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

  const nodes = await Promise.all(
    body.targets.map(async ({ id, rev }) => {
      const node = await stub.node(id);

      if (!node || node.rev !== rev || node.pageId !== pageId)
        throw new Error("The selection changed. Try again with the current design.");

      if (!hasSource(node.kind)) throw new Error("Select frames, components or token sheets.");

      const { name, kind, width, height, source } = node;

      return { id, rev, name, kind, width, height, source };
    }),
  );

  if (state && nodes[0]?.kind !== "frame") throw new Error("Select a frame for a new state.");

  const { tokens, components, designRev } = await stub.designSystem();
  const design = scopeDesign(nodes.map((n) => n.source).join("\n"), { tokens, components });

  const messages = thread.messages
    .slice(-16)
    .map((m) => ({ author: m.author.agent ? "agent" : "member", body: m.body }));
  const pin = thread.anchor.unpinned ? undefined : { x: thread.anchor.x, y: thread.anchor.y };

  const context = {
    nodes,
    design,
    messages,
    page: page.name,
    pin,
    state,
  } satisfies SelectionContext;

  // Drafts can introduce tags outside the prompt's scope. Only the local renderer gets these definitions.
  return {
    ...context,
    designRev: state ? designRev : undefined,
    renderComponents: renderComponents(components),
  };
}

function renderComponents(components: SelectionContext["design"]["components"]) {
  const size = components.reduce((total, c) => total + c.tag.length + c.html.length, 0);

  return components.length <= 2000 && size <= 2_000_000 ? components : null;
}

type LocalBody = z.infer<typeof localRequest>;
type Stub = ReturnType<typeof room>;
type ReviewBody = Extract<LocalBody, { action: "review" }>;
type ApplyBody = Extract<LocalBody, { action: "apply" }>;
type ReadBody = Extract<LocalBody, { action: "read" }>;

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

async function applyReply(stub: Stub, body: ApplyBody, fileId: string, origin: string) {
  const { threadId, revision, pageId, state } = body;

  if (state && (body.changes.length || body.frames.length > 1 || !body.designRev))
    throw new Error("Only a new state frame is allowed.");

  const actor = {
    id: MEMBER.id,
    name: providers[body.provider],
    avatar: MEMBER.avatar_url,
    agent: true,
  };

  if (
    body.changes.some(
      (change) => !body.targets.some((t) => t.id === change.id && t.rev === change.rev),
    )
  ) {
    throw new Error("Edit outside the selection");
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

  await stub.apply(fileId, origin, [...edits, ...created], actor, {
    threadId,
    revision,
    pageId,
    targets: body.targets,
    summary: body.summary,
    stateTurn: state ? { state, designRev: body.designRev! } : undefined,
  });

  return { created: created.map((n) => n.id) };
}
