import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import {
  aspects,
  localFilePage,
  maxImageLength,
  maxImageSide,
  maxLink,
  maxNotes,
  type Reference,
} from "../shared/references";
import { fileFor, room } from "./data";
import { MEMBER } from "./member";

export const references = new Hono<{ Bindings: Env }>();

const maxPerFile = 16;
const link = z
  .string()
  .trim()
  .max(maxLink)
  .refine((value) => {
    if (!value) return true;

    if (!/^https?:\/\//i.test(value) || !URL.canParse(value) || /[\s\\]/.test(value)) return false;

    const url = new URL(value);

    return !url.username && !url.password;
  }, "Use a full HTTP or HTTPS link without credentials.");

const operation = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("list") }),
  z.strictObject({ action: z.literal("delete"), id: z.uuid() }),
  z
    .strictObject({
      action: z.literal("add"),
      aspect: z.enum(aspects),
      notes: z.string().trim().max(maxNotes),
      link,
      image: z.string().refine(boundedPng, "Use a smaller PNG screenshot.").nullable(),
    })
    .refine((r) => !!(r.notes || r.link || r.image), "Add a screenshot, link or note."),
]);

references.post(
  "/files/:id/references",
  bodyLimit({
    maxSize: maxImageLength + 16384,
    onError: (c) => c.json({ error: "Reference too large." }, 413),
  }),
  async (c) => {
    const url = new URL(c.req.url);
    const id = c.req.param("id");

    if (
      !["127.0.0.1", "localhost"].includes(url.hostname) ||
      c.req.header("origin") !== url.origin ||
      !localFilePage(url.origin, c.req.header("referer"), id)
    ) {
      return c.json({ error: "Open this file in local Chat." }, 403);
    }

    if (!(await fileFor(c.env, MEMBER.id, id))) return c.json({ error: "File not found" }, 404);

    const input = operation.safeParse(await c.req.json());

    if (!input.success) return c.json({ error: input.error.issues[0].message }, 400);

    const body = input.data;
    const db = c.env.DB;

    if (body.action === "list") {
      const rows = await db
        .prepare(
          "SELECT id, aspect, notes, link, image FROM ui_references WHERE file_id = ? ORDER BY rowid DESC",
        )
        .bind(id)
        .all<Reference>();

      return c.json(rows.results);
    }

    if (body.action === "delete") {
      const removed = await db
        .prepare("DELETE FROM ui_references WHERE file_id = ? AND id = ? RETURNING id")
        .bind(id, body.id)
        .first();

      if (removed) await room(c.env, id).referenceRemoved();

      return c.body(null, 204);
    }

    const { aspect, notes, link, image } = body;
    const saved = await db
      .prepare(`INSERT INTO ui_references (file_id, id, aspect, notes, link, image)
      SELECT ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM ui_references WHERE file_id = ?) < ?
      RETURNING id, aspect, notes, link, image`)
      .bind(id, crypto.randomUUID(), aspect, notes, link, image, id, maxPerFile)
      .first<Reference>();

    if (!saved)
      return c.json(
        { error: `This file has ${maxPerFile} references. Delete one to add another.` },
        409,
      );

    return c.json(saved, 201);
  },
);

export async function selectedReferences(
  db: D1Database,
  fileId: string,
  ids: string[] = [],
): Promise<Reference[]> {
  if (!ids.length) return [];

  const rows = await db
    .prepare(`SELECT id, aspect, notes, link, image FROM ui_references
    WHERE file_id = ? AND id IN (${ids.map(() => "?").join(",")})`)
    .bind(fileId, ...ids)
    .all<Reference>();

  return ids.map((id) => {
    const saved = rows.results.find((item) => item.id === id);

    if (!saved) throw new Error("A reference was deleted. Check References before retrying.");

    return saved;
  });
}

function boundedPng(value: string) {
  if (value.length > maxImageLength || !value.startsWith("iVBORw0KGgoAAAANSUhEUg")) return false;

  try {
    const bytes = atob(value);
    const size = (start: number) => bytes.charCodeAt(start + 2) * 256 + bytes.charCodeAt(start + 3);

    return (
      bytes.length > 44 &&
      bytes.endsWith("IEND\xaeB\x60\x82") &&
      [16, 20].every(
        (offset) =>
          bytes.slice(offset, offset + 2) === "\0\0" &&
          size(offset) > 0 &&
          size(offset) <= maxImageSide,
      )
    );
  } catch {
    return false;
  }
}
