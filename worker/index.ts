import { Hono, type Context } from "hono";
import { guardHost, guardOrigin } from "./guard";
import { MEMBER, WORKSPACE_ID } from "./member";
import { serveAsset, servePreviewBatch } from "./assets";
import { createFile, fileFor, newShareToken, room, sharedFile, workspaceFiles, workspaceFor } from "./data";
import { notesRoutes } from "./notes-routes";
import { flowRoutes } from "./flow-routes";
import { versionRoutes } from "./version-routes";
import { memoryRoutes } from "./memory-routes";
import { localAgent } from "./local-agent";
import { references } from "./references";
import { mcp } from "./mcp";
import { hostToken } from "./render-host";
import { newComment, commentReply, commentResolution } from "./comment-schema";
import { DELETE_COMMENT_DENIED, mayDeleteMessage, mayDeleteThread } from "../shared/comments";
import { deliverMentions, forgetMentions, listNotifications, markNotificationsRead, mentionActors, resolveMentions, workspaceMembers } from "./notifications";
import type { CommentDetail } from "../shared/types";
import { z } from "zod";

export { FileRoom } from "./room";
export { ThumbnailQueue } from "./thumbnail-queue";

type AppEnv = { Bindings: Env; Variables: { user: typeof MEMBER } };
const app = new Hono<AppEnv>();

app.use(guardHost);
app.use("/api/*", guardOrigin);
app.use("/mcp/*", guardOrigin);
app.route("/mcp", mcp);
app.onError((err, c) => c.json({ error: err.message }, 500));

// ---- render host: a machine lending its Chrome; its token is the only credential ----

/** A render host parks one idle browser per socket. See worker/render-host.ts. */
app.get("/api/render-host/socket", async (c) => {
  const queue = c.env.THUMBNAIL_QUEUE;
  // A browser never opens this socket, and a page could not set the header.
  if (!queue || c.req.header("origin") || !await hostToken(c.env, /^Bearer (.+)$/.exec(c.req.header("authorization") ?? "")?.[1])) return c.json({ error: "not found" }, 404);
  if (c.req.header("upgrade")?.toLowerCase() !== "websocket") return c.json({ error: "Expected a WebSocket upgrade" }, 426);
  return queue.get(queue.idFromName("global")).fetch("https://render-host/socket", { headers: { upgrade: "websocket" } });
});

// ---- view-only links: the token is the only credential ------------------------

const validToken = (token: string) => /^[A-Za-z0-9_-]{43}$/.test(token);

app.get("/api/shared/:token", async (c) => {
  c.header("cache-control", "no-store");
  c.header("referrer-policy", "no-referrer");
  const token = c.req.param("token");
  const file = validToken(token) ? await sharedFile(c.env, token) : null;
  if (!file) return c.json({ error: "This link is no longer shared" }, 404);
  return c.json({ file: { id: file.id, name: file.name }, workspace: { name: file.workspace } });
});

app.get("/api/shared/:token/ws", async (c) => {
  const token = c.req.param("token");
  const file = validToken(token) ? await sharedFile(c.env, token) : null;
  if (!file) return c.json({ error: "This link is no longer shared" }, 404);
  const headers = new Headers(c.req.raw.headers);
  headers.set("x-file", file.id);
  headers.set("x-origin", new URL(c.req.url).origin);
  headers.delete("x-actor");
  headers.set("x-share-token", token);
  return room(c.env, file.id).fetch(new Request(c.req.url, { headers }));
});

// ---- everything else under /api acts as the built-in member -------------------

const api = new Hono<AppEnv>();

api.use(async (c, next) => {
  c.header("cache-control", "no-store");
  c.set("user", MEMBER);
  await next();
});

api.onError((err, c) => c.json({ error: err.message }, 400));

api.get("/me", async (c) => {
  const [workspace, files] = await Promise.all([workspaceFor(c.env, c.get("user").id, WORKSPACE_ID), workspaceFiles(c.env, WORKSPACE_ID)]);
  return c.json({ user: c.get("user"), workspace, files });
});

api.get("/workspaces/:id", async (c) => {
  const workspace = await workspaceFor(c.env, c.get("user").id, c.req.param("id"));
  if (!workspace) return c.json({ error: "not found" }, 404);
  const files = await workspaceFiles(c.env, workspace.id);
  return c.json({ workspace, files });
});

// Files

api.route("/", localAgent);
api.route("/", versionRoutes);
api.route("/", references);
api.route("/", memoryRoutes);
api.route("/", flowRoutes);
api.route("/", notesRoutes);

api.post("/workspaces/:id/files", async (c) => {
  const workspace = await workspaceFor(c.env, c.get("user").id, c.req.param("id"));
  if (!workspace) return c.json({ error: "not found" }, 404);
  const { name, libraryId } = await c.req.json<{ name: string; libraryId?: string | null }>();
  return c.json(await createFile(c.env, c.get("user").id, workspace.id, name ?? "", libraryId ?? null));
});

api.get("/files/:id", async (c) => {
  const file = await fileFor(c.env, c.get("user").id, c.req.param("id"));
  if (!file) return c.json({ error: "not found" }, 404);
  const [workspace, others, share] = await Promise.all([
    workspaceFor(c.env, c.get("user").id, file.workspace_id),
    c.env.DB.prepare(`SELECT id, name FROM files WHERE workspace_id = ? AND id != ? ORDER BY name`).bind(file.workspace_id, file.id).all<{ id: string; name: string }>(),
    c.env.DB.prepare(`SELECT share_token FROM files WHERE id = ?`).bind(file.id).first<{ share_token: string | null }>(),
  ]);
  // Other files in the workspace are the candidates for this file's library.
  return c.json({ user: c.get("user"), file, workspace, files: others.results, shareToken: share?.share_token ?? null });
});

api.patch("/files/:id", async (c) => {
  const file = await fileFor(c.env, c.get("user").id, c.req.param("id"));
  if (!file) return c.json({ error: "not found" }, 404);
  const body = await c.req.json<{ name?: string; libraryId?: string | null }>();
  // Members view the canvas; agents link a library with the set_library tool.
  if (body.libraryId !== undefined) return c.json({ error: "Ask an agent to change the file's library" }, 403);
  if (body.name !== undefined) {
    await c.env.DB.prepare(`UPDATE files SET name = ? WHERE id = ?`).bind(body.name.trim().slice(0, 120) || file.name, file.id).run();
  }
  return c.body(null, 204);
});

/** Deletes a file and its canvas. Only workspace owners may delete. */
api.delete("/files/:id", async (c) => {
  const file = await fileFor(c.env, c.get("user").id, c.req.param("id"));
  if (!file) return c.json({ error: "not found" }, 404);
  const workspace = await workspaceFor(c.env, c.get("user").id, file.workspace_id);
  if (workspace?.role !== "owner") return c.json({ error: "Only workspace owners can delete files" }, 403);
  const dependents = await c.env.DB.prepare(`SELECT id FROM files WHERE library_id = ?`).bind(file.id).all<{ id: string }>();
  await room(c.env, file.id).destroy(file.id);
  await c.env.DB.prepare(`DELETE FROM files WHERE id = ?`).bind(file.id).run();
  // Files that used it as their library fall back to their own design system.
  await Promise.all(dependents.results.map((d) => room(c.env, d.id).setLibrary(d.id, null)));
  return c.body(null, 204);
});

/** Turns on view-only link sharing (or returns the current link). Any member may share. */
api.put("/files/:id/share", async (c) => {
  const file = await fileFor(c.env, c.get("user").id, c.req.param("id"));
  if (!file) return c.json({ error: "not found" }, 404);
  const token = newShareToken();
  await c.env.DB.prepare(`UPDATE files SET share_token = COALESCE(share_token, ?) WHERE id = ?`).bind(token, file.id).run();
  const row = await c.env.DB.prepare(`SELECT share_token FROM files WHERE id = ?`).bind(file.id).first<{ share_token: string }>();
  return c.json({ shareToken: row!.share_token });
});

/** Turns link sharing off: the old link stops working and open viewers are disconnected. */
api.delete("/files/:id/share", async (c) => {
  const file = await fileFor(c.env, c.get("user").id, c.req.param("id"));
  if (!file) return c.json({ error: "not found" }, 404);
  await c.env.DB.prepare(`UPDATE files SET share_token = NULL WHERE id = ?`).bind(file.id).run();
  await room(c.env, file.id).revokeViewers();
  return c.body(null, 204);
});

// Comments are workspace feedback. Public view links never expose them.
api.get("/files/:id/comments/:threadId", async (c) => {
  const file = await fileFor(c.env, c.get("user").id, c.req.param("id"));
  if (!file) return c.json({ error: "not found" }, 404);
  return c.json(await room(c.env, file.id).comment(c.req.param("threadId")));
});

/** Members of the file's workspace, whom a comment can tag. */
api.get("/files/:id/members", async (c) => {
  const file = await fileFor(c.env, c.get("user").id, c.req.param("id"));
  if (!file) return c.json({ error: "not found" }, 404);
  return c.json({ members: await workspaceMembers(c.env, file.workspace_id) });
});

api.post("/files/:id/comments", async (c) => {
  const user = c.get("user");
  const file = await fileFor(c.env, user.id, c.req.param("id"));
  if (!file) return c.json({ error: "not found" }, 404);
  const { anchor, body, mentions } = newComment.parse(await c.req.json());
  const recipients = await resolveMentions(c.env, file.workspace_id, mentions);
  const stub = room(c.env, file.id);
  const thread = await stub.createComment(file.id, anchor, body, { id: user.id, name: user.name, avatar: user.avatar_url }, mentionActors(recipients));
  notifyAfterResponse(c, file, thread, recipients, () => stub.commentLocation(thread.anchor));
  return c.json(thread, 201);
});

api.post("/files/:id/comments/:threadId/replies", async (c) => {
  const user = c.get("user");
  const file = await fileFor(c.env, user.id, c.req.param("id"));
  if (!file) return c.json({ error: "not found" }, 404);
  const { body, mentions } = commentReply.parse(await c.req.json());
  const recipients = await resolveMentions(c.env, file.workspace_id, mentions);
  const stub = room(c.env, file.id);
  const thread = await stub.replyComment(file.id, c.req.param("threadId"), body, { id: user.id, name: user.name, avatar: user.avatar_url }, mentionActors(recipients));
  notifyAfterResponse(c, file, thread, recipients, () => stub.commentLocation(thread.anchor));
  return c.json(thread);
});

/** Tagged members hear about a comment after its author gets a response. */
function notifyAfterResponse(c: Context<AppEnv>, file: { id: string; name: string; workspace_id: string }, thread: CommentDetail,
  recipients: Awaited<ReturnType<typeof resolveMentions>>, locate: () => Promise<string>) {
  if (!recipients.length) return;
  c.executionCtx.waitUntil(deliverMentions(c.env, {
    workspaceId: file.workspace_id, file,
    thread: { id: thread.id, number: thread.number, pageId: thread.anchor.pageId }, message: thread.messages.at(-1)!,
  }, recipients, locate));
}

// Notifications: the member's own inbox, across workspaces they still belong to.

api.get("/notifications", async (c) => c.json(await listNotifications(c.env, c.get("user").id)));

const approval = z.object({ approved: z.boolean() });
const notificationRead = z.object({ ids: z.array(z.string().min(1)).max(100).optional(), threadId: z.string().min(1).optional() });
api.post("/notifications/read", async (c) => {
  await markNotificationsRead(c.env, c.get("user").id, notificationRead.parse(await c.req.json()));
  return c.body(null, 204);
});

// A comment's author (or the member whose agent wrote it) and workspace owners may delete it. Deleting the first message
// deletes the thread; mention notifications it sent go with it.
api.delete("/files/:id/comments/:threadId", async (c) => {
  const user = c.get("user");
  const file = await fileFor(c.env, user.id, c.req.param("id"));
  if (!file) return c.json({ error: "not found" }, 404);
  const threadId = c.req.param("threadId");
  const stub = room(c.env, file.id);
  const [thread, workspace] = await Promise.all([stub.comment(threadId).catch(() => null), workspaceFor(c.env, user.id, file.workspace_id)]);
  if (!thread) return c.json({ error: "not found" }, 404);
  const owner = workspace?.role === "owner";
  if (!mayDeleteThread(thread.messages, { id: user.id }, owner)) return c.json({ error: DELETE_COMMENT_DENIED }, 403);
  await stub.deleteComment(file.id, threadId, { id: user.id, name: user.name, avatar: user.avatar_url }, owner);
  await forgetMentions(c.env, file.id, threadId);
  return c.body(null, 204);
});

api.delete("/files/:id/comments/:threadId/messages/:messageId", async (c) => {
  const user = c.get("user");
  const file = await fileFor(c.env, user.id, c.req.param("id"));
  if (!file) return c.json({ error: "not found" }, 404);
  const { threadId, messageId } = c.req.param();
  const stub = room(c.env, file.id);
  const [thread, workspace] = await Promise.all([stub.comment(threadId).catch(() => null), workspaceFor(c.env, user.id, file.workspace_id)]);
  const message = thread?.messages.find((m) => m.id === messageId);
  if (!thread || !message) return c.json({ error: "not found" }, 404);
  const owner = workspace?.role === "owner";
  if (!mayDeleteMessage(message.author, { id: user.id }, owner)) return c.json({ error: DELETE_COMMENT_DENIED }, 403);
  const next = await stub.deleteCommentReply(file.id, threadId, messageId, { id: user.id, name: user.name, avatar: user.avatar_url }, owner);
  await forgetMentions(c.env, file.id, threadId, messageId);
  return c.json(next);
});

api.patch("/files/:id/comments/:threadId", async (c) => {
  const user = c.get("user");
  const file = await fileFor(c.env, user.id, c.req.param("id"));
  if (!file) return c.json({ error: "not found" }, 404);
  const { resolved } = commentResolution.parse(await c.req.json());
  return c.json(await room(c.env, file.id).resolveComment(file.id, c.req.param("threadId"), resolved, { id: user.id, name: user.name, avatar: user.avatar_url }));
});

/** A member approves a frame, or withdraws its approval. Public view links never see approvals. */
api.patch("/files/:id/nodes/:nodeId/approval", async (c) => {
  const user = c.get("user");
  const file = await fileFor(c.env, user.id, c.req.param("id"));
  if (!file) return c.json({ error: "not found" }, 404);
  const { approved } = approval.parse(await c.req.json());
  const [result] = await room(c.env, file.id).approve(file.id, [c.req.param("nodeId")], approved, { id: user.id, name: user.name, avatar: user.avatar_url });
  return c.json({ approval: result ?? null });
});

/** Upgrades to the file's realtime WebSocket. */
api.get("/files/:id/ws", async (c) => {
  const user = c.get("user");
  const file = await fileFor(c.env, user.id, c.req.param("id"));
  if (!file) return c.json({ error: "not found" }, 404);
  // A tab that reconnects by itself is not the file the member opened last.
  if (c.req.query("reconnect") === undefined) await c.env.DB.prepare(`UPDATE users SET last_file_id = ? WHERE id = ?`).bind(file.id, user.id).run();
  const headers = new Headers(c.req.raw.headers);
  headers.delete("x-share-token");
  headers.set("x-file", file.id);
  headers.set("x-origin", new URL(c.req.url).origin);
  headers.set("x-actor", JSON.stringify({ id: user.id, name: user.name, avatar: user.avatar_url }));
  return room(c.env, file.id).fetch(new Request(c.req.url, { headers }));
});

app.route("/api", api);

// Uploaded images and thumbnails. Keys contain random ids, so URLs work as capabilities and cache forever.
const ASSET_CACHE = "immutable-assets-v4";
app.get("/a/:fileId/bundle", async (c) => servePreviewBatch(c.req.raw, c.req.param("fileId"), c.env.FILES, await caches.open(ASSET_CACHE), c.executionCtx));
app.get("/a/*", async (c) => serveAsset(c.req.raw, c.env.FILES, await caches.open(ASSET_CACHE), c.executionCtx));

export default app satisfies ExportedHandler<Env>;
