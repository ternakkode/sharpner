import { Hono } from "hono";
import { fileFor, room } from "./data";
import { MEMBER } from "./member";
import { conflict, missingVersion, protectedFrame } from "./versions";

export const versionRoutes = new Hono<{ Bindings: Env }>().basePath("/files/:id/versions");

versionRoutes.use("*", async (c, next) => {
  const url = new URL(c.req.url);
  const forwardedHost = c.req.header("x-forwarded-host");

  if (
    url.protocol !== "http:" ||
    !["127.0.0.1", "localhost"].includes(url.hostname) ||
    c.req.header("forwarded") ||
    (forwardedHost && forwardedHost !== url.host) ||
    c.req.header("x-forwarded-for") ||
    c.req.header("x-share-token") ||
    (c.req.method === "POST" && c.req.header("origin") !== url.origin)
  )
    return c.json({ error: "Version history requires the local editor." }, 403);

  if (!(await fileFor(c.env, MEMBER.id, c.req.param("id"))))
    return c.json({ error: "File not found" }, 404);

  await next();
});

versionRoutes.get("/", async (c) => c.json(await room(c.env, c.req.param("id")).listVersions()));

versionRoutes.get("/:version", async (c) => {
  const saved = await room(c.env, c.req.param("id")).comparison(c.req.param("version"));

  if (!saved) return c.json({ error: missingVersion }, 404);

  return c.json(saved);
});

versionRoutes.post("/:version/restore", async (c) => {
  if (await c.req.text()) return c.json({ error: "Restore accepts only a version ID." }, 400);

  const { id, version } = c.req.param();
  const by = { id: MEMBER.id, name: MEMBER.name, avatar: MEMBER.avatar_url };

  try {
    await room(c.env, id).apply(id, new URL(c.req.url).origin, [], by, { restoreId: version });

    return c.json({ restored: true });
  } catch (error) {
    if (!(error instanceof Error)) throw error;

    if (error.message === missingVersion) return c.json({ error: missingVersion }, 404);

    if (error.message === conflict || error.message === protectedFrame)
      return c.json({ error: error.message }, 409);

    throw error;
  }
});
