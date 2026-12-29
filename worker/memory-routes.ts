import { Hono } from "hono";
import { z } from "zod";
import { chatRequest } from "../shared/chat-schema";
import { MAX_COMMENT_BODY } from "../shared/comments";
import { densities, layouts, loadingStates, type MemoryPreview } from "../shared/memory";
import { fileFor, room } from "./data";
import { MEMBER } from "./member";

const revision = z.int().nonnegative();
const id = z.string().min(1).max(128);
const reference = z.string().min(1).max(256);
const rule = z.discriminatedUnion("key", [
  z.object({ key: z.literal("density"), value: z.enum(densities) }).strict(),
  z.object({ key: z.literal("layout"), value: z.enum(layouts) }).strict(),
  z.object({ key: z.literal("loadingState"), value: z.enum(loadingStates) }).strict(),
  z.object({ key: z.literal("rowHeight"), value: z.int().min(1).max(4096) }).strict(),
  z
    .object({
      key: z.enum(["spacing", "bodyFont", "headingFont", "primaryColor", "primaryAction"]),
      value: reference,
    })
    .strict(),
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
      source: z.object({ id, rev: z.int().positive() }).strict().nullable(),
    })
    .strict(),
  z.object({ action: z.literal("forget"), version, revision, id: z.uuid() }).strict(),
]);

const preview = chatRequest.pick({ pageId: true, targets: true }).extend({
  message: z.string().max(MAX_COMMENT_BODY),
});

export const memoryRoutes = new Hono<{ Bindings: Env }>();

memoryRoutes.on(["GET", "POST", "PATCH"], "/files/:id/memory", async (c) => {
  const url = new URL(c.req.url);

  if (url.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(url.hostname))
    return c.json({ error: "Memory requires local Sharpner." }, 403);

  const file = await fileFor(c.env, MEMBER.id, c.req.param("id"));

  if (!file) return c.json({ error: "File not found" }, 404);

  const stub = room(c.env, file.id);

  if (c.req.method === "GET") return c.json(await stub.memory());

  const body = await c.req.json();

  if (c.req.method === "PATCH") {
    const input = change.safeParse(body);

    if (!input.success) return c.json({ error: "Invalid preference." }, 400);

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

  const { pageId, targets, message } = input.data;
  const { context, memory, references } = await stub.chatContext({
    pageId,
    targets,
    messages: [{ author: "member", body: message }],
  });

  return c.json({
    ...memory,
    context: context.memory,
    definitions: context.design.components.map((c) => c.tag),
    references,
  } satisfies MemoryPreview);
});
