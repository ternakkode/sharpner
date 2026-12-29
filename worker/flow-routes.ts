import { Hono } from "hono";
import { z } from "zod";
import { actionLimit, flowNameLimit, transitionLimit, transitionProblem } from "../shared/flow";
import { fileFor, room } from "./data";
import { MEMBER } from "./member";

const frame = z.strictObject({
  id: z.string().min(1).max(128),
  rev: z.number().int().positive(),
});

const transition = z.strictObject({
  from: frame,
  label: z.string().trim().min(1).max(actionLimit),
  to: frame,
});

const definition = z.strictObject({
  revision: z.number().int().nonnegative(),
  name: z.string().trim().min(1).max(flowNameLimit),
  start: frame,
  transitions: z.array(transition).min(1).max(transitionLimit),
});

export const flowRoutes = new Hono<{ Bindings: Env }>().basePath("/files/:id/flow");

flowRoutes.use("*", async (c, next) => {
  const url = new URL(c.req.url);
  const forwardedHost = c.req.header("x-forwarded-host");

  if (
    url.protocol !== "http:" ||
    !["127.0.0.1", "localhost"].includes(url.hostname) ||
    c.req.header("forwarded") ||
    (forwardedHost && forwardedHost !== url.host) ||
    c.req.header("x-forwarded-for") ||
    c.req.header("x-share-token") ||
    (c.req.method === "PUT" && c.req.header("origin") !== url.origin)
  )
    return c.json({ error: "Prototype flows require the local editor." }, 403);

  if (!(await fileFor(c.env, MEMBER.id, c.req.param("id"))))
    return c.json({ error: "File not found" }, 404);

  await next();
});

flowRoutes.get("/", async (c) => c.json(await room(c.env, c.req.param("id")).flow()));

flowRoutes.put("/", async (c) => {
  const result = definition.safeParse(await c.req.json());

  if (!result.success) return c.json({ error: "Invalid flow definition." }, 400);

  const problem = transitionProblem(result.data);

  if (problem) return c.json({ error: problem }, 400);

  const fileId = c.req.param("id");
  const saved = await room(c.env, fileId).saveFlow(fileId, result.data);

  return saved
    ? c.json(saved)
    : c.json({ error: "The flow or a frame changed. Reopen Prototype flow to review it." }, 409);
});
