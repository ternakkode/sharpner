import { Hono, type HonoRequest } from "hono";
import { hasSource, providers, type SelectionContext } from "../shared/agent";
import { localRequest } from "../shared/chat-schema";
import { scopeDesign } from "../shared/component-scope";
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
  const { threadId, revision, pageId } = body;
  const stub = room(c.env, file.id);

  if (body.action === "apply") {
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
      return c.json({ error: "Edit outside the selection" }, 400);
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

    await stub.apply(file.id, url.origin, [...edits, ...created], actor, {
      threadId,
      revision,
      pageId,
      targets: body.targets,
      summary: body.summary,
    });

    return c.json({ created: created.map((n) => n.id) });
  }

  const thread = await stub.comment(threadId);
  const page = (await stub.pages()).find((p) => p.id === pageId);

  if (
    !page ||
    thread.anchor.pageId !== pageId ||
    thread.revision !== revision ||
    thread.messages.at(-1)?.author.agent
  ) {
    return c.json({ error: "This conversation changed. Send a new message to continue." }, 409);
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
  const { tokens, components } = await stub.designSystem();
  const design = scopeDesign(nodes.map((n) => n.source).join("\n"), { tokens, components });

  const messages = thread.messages
    .slice(-16)
    .map((m) => ({ author: m.author.agent ? "agent" : "member", body: m.body }));
  const pin = thread.anchor.unpinned ? undefined : { x: thread.anchor.x, y: thread.anchor.y };

  const references = await selectedReferences(c.env.DB, file.id, body.referenceIds);

  const context = { nodes, design, messages, page: page.name, pin, references } satisfies SelectionContext;

  // Drafts can introduce tags outside the prompt's scope. Only the local renderer gets these definitions.
  return c.json({ ...context, renderComponents: renderComponents(components) });
});

function renderComponents(components: SelectionContext["design"]["components"]) {
  const size = components.reduce((total, c) => total + c.tag.length + c.html.length, 0);

  return components.length <= 2000 && size <= 2_000_000 ? components : null;
}
