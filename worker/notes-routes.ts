import { notesText } from "../shared/notes-text";
import { Hono } from "hono";
import { z } from "zod";
import { chatSelection } from "../shared/chat-schema";
import { localFilePage } from "../shared/references";
import { fileFor, room } from "./data";
import { MEMBER } from "./member";

const request = z.union([
  chatSelection.refine((input) => input.targets.length > 0),
  z.strictObject({ flowRevision: z.int().positive() }),
]);

export const notesRoutes = new Hono<{ Bindings: Env }>();

notesRoutes.post("/files/:id/implementation-notes", async (c) => {
  const id = c.req.param("id");

  if (!localEditor(c.req.raw, id))
    return c.json({ error: "Open this file in local Sharpner." }, 403);

  const input = request.safeParse(await c.req.json());

  if (!input.success) return c.json({ error: "Choose approved frames or a saved flow." }, 400);

  const file = await fileFor(c.env, MEMBER.id, id);

  if (!file) return c.json({ error: "File not found" }, 404);

  const notes = await room(c.env, id).implementationNotes({ id, name: file.name }, input.data);

  if (!notes)
    return c.json(
      { error: "Check that every frame is approved and the selection or saved flow is current." },
      409,
    );

  return c.body(
    JSON.stringify(notes, (_, value) => (typeof value === "string" ? notesText(value) : value)),
    200,
    {
      "content-type": "application/json; charset=utf-8",
    },
  );
});

function localEditor(req: Request, id: string) {
  const url = new URL(req.url);
  const headers = req.headers;

  return (
    url.protocol === "http:" &&
    ["127.0.0.1", "localhost"].includes(url.hostname) &&
    !headers.has("forwarded") &&
    !headers.has("x-forwarded-for") &&
    (!headers.has("x-forwarded-host") || headers.get("x-forwarded-host") === url.host) &&
    !headers.has("x-share-token") &&
    headers.get("origin") === url.origin &&
    localFilePage(url.origin, headers.get("referer") ?? undefined, id)
  );
}
