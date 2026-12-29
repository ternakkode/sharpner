import type { Context, Next } from "hono";

const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

/**
 * The only protection this app has: there is no sign-in, so whoever gets past here can read and change every design.
 * It answers on this machine's own names and the names in ALLOWED_HOSTS, which also stops a website from reaching a
 * local copy through a name it controls. A deployment that never sets ALLOWED_HOSTS answers nobody.
 * A proxy in front must pass the Host header on: one that replaces it with a local name lets everybody in.
 */
export async function guardHost(c: Context<{ Bindings: Env }>, next: Next) {
  const { hostname } = new URL(c.req.url);
  const allowed = [...LOCAL_HOSTS, ...(c.env.ALLOWED_HOSTS ?? "").split(",").map((host) => host.trim().toLowerCase())];
  if (!allowed.includes(hostname)) return c.json({ error: `${hostname} is not in ALLOWED_HOSTS` }, 403);
  await next();
}

/**
 * Refuses requests sent by another website, or by a script inside a design (its sandbox has the origin "null").
 * Agents and scripts outside a browser send no Origin. Only the host is compared: a proxy may add HTTPS in front.
 */
export async function guardOrigin(c: Context<{ Bindings: Env }>, next: Next) {
  const origin = c.req.header("origin");
  if (origin && (!URL.canParse(origin) || new URL(origin).host !== new URL(c.req.url).host)) return c.json({ error: "bad origin" }, 403);
  await next();
}
