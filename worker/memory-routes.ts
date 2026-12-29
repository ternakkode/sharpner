import { pageRules } from "../shared/page-rules";
import { Hono, type HonoRequest } from "hono";
import { z } from "zod";
import { chatSelection } from "../shared/chat-schema";
import { MAX_COMMENT_BODY } from "../shared/comments";
import { densities, layouts, loadingStates, type MemoryPreview } from "../shared/memory";
import { localFilePage } from "../shared/references";
import { fileFor, room } from "./data";
import { MEMBER } from "./member";

const revision = z.int().nonnegative();
const id = z.string().min(1).max(128);
const reference = z.string().min(1).max(256);
const rule = z.discriminatedUnion("key", [
  z.object({ key: z.literal("density"), value: z.enum(densities) }).strict(),
  z.object({ key: z.literal("layout"), value: z.enum(layouts) }).strict(),
  z.object({ key: z.literal("loadingState"), value: z.enum(loadingStates) }).strict(),
  z
    .object({
      key: z.enum(["rowHeight", "gap", "cornerRadius", "textSize"]),
      value: z.int().min(1).max(4096),
    })
    .strict(),
  z.object({ key: z.literal("accentColor"), value: z.string().regex(/^#[0-9a-f]{6}$/i) }).strict(),
  z
    .object({
      key: z.enum([
        "spacing",
        "radius",
        "bodyFont",
        "headingFont",
        "primaryColor",
        "primaryAction",
      ]),
      value: reference,
    })
    .strict(),
]);

const target = z.object({ id, rev: z.int().positive() }).strict();
const evidence = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("system"), revision }),
  z.strictObject({ kind: z.literal("approved"), frames: z.array(target).min(1).max(8) }),
  z.strictObject({
    kind: z.literal("scope"),
    frames: z
      .array(target)
      .min(2)
      .max(8)
      .refine((frames) => new Set(frames.map((f) => f.id)).size === frames.length),
  }),
  z.strictObject({ kind: z.literal("screenshot"), id: z.uuid() }),
]);

const version = z.literal(1);
const change = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("save"),
      revision,
      id: z.uuid().optional(),
      version,
      rule,
      reason: z.string().trim().min(1).max(200).optional(),
      origin: z.enum(["member", "design-dna"]),
      pageId: id.nullable(),
      source: target.nullable(),
      evidence: evidence.optional(),
    })
    .strict(),
  z.strictObject({ action: z.enum(["decline", "restore"]), version, revision, rule }),
  z.object({ action: z.literal("forget"), version, revision, id: z.uuid() }).strict(),
]);

const preview = chatSelection.extend({
  message: z.string().max(MAX_COMMENT_BODY),
  review: z.boolean().optional(),
});

function local(url: URL) {
  return url.protocol === "http:" && ["127.0.0.1", "localhost"].includes(url.hostname);
}

function fileRequest(request: HonoRequest, origin: string, id: string) {
  return (
    request.header("origin") === origin && localFilePage(origin, request.header("referer"), id)
  );
}

function isReview(input: z.infer<typeof change>) {
  return (
    input.action === "decline" ||
    input.action === "restore" ||
    (input.action === "save" && !!input.evidence)
  );
}

export const memoryRoutes = new Hono<{ Bindings: Env }>();

memoryRoutes.on(["GET", "POST", "PATCH"], "/files/:id/memory", async (c) => {
  const url = new URL(c.req.url);

  if (!local(url)) return c.json({ error: "Memory requires local Sharpner." }, 403);

  const file = await fileFor(c.env, MEMBER.id, c.req.param("id"));

  if (!file) return c.json({ error: "File not found" }, 404);

  const stub = room(c.env, file.id);

  if (c.req.method === "GET") return c.json(await stub.memory());

  const body = await c.req.json();
  const inFile = fileRequest(c.req, url.origin, file.id);

  if (c.req.method === "PATCH") {
    const input = change.safeParse(body);

    if (!input.success) return c.json({ error: "Invalid preference." }, 400);

    if (!inFile && isReview(input.data))
      return c.json({ error: "Open this file in local Chat." }, 403);

    const next = await stub.updateMemory(input.data);

    if (!next)
      return c.json(
        { error: "The file or its memory changed. Review the latest preferences before saving." },
        409,
      );

    return c.json(next);
  }

  const input = preview.safeParse(body);

  if (!input.success) return c.json({ error: "Invalid memory preview." }, 400);

  if (!inFile && input.data.review) return c.json({ error: "Open this file in local Chat." }, 403);

  const { pageId, targets, message } = input.data;
  const { context, memory, references, suggestions, description } = await stub.chatContext({
    pageId,
    targets,
    messages: [{ author: "member", body: message }],
    review: input.data.review,
  });

  const data = {
    ...memory,
    suggestions,
    context: context.memory,
    definitions: context.design.components.map((c) => c.tag),
    references,
  } satisfies MemoryPreview;
  const rules = pageRules({ name: context.page, description }, data, context.design.tokens);

  return c.json({ ...data, rules });
});
