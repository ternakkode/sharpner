import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import { afterEach, expect, it, vi } from "vitest";
import { versionLimit } from "../shared/versions";
import { MEMBER } from "./member";
import type { Actor, ServerMsg } from "../shared/types";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    constructor(
      readonly ctx: DurableObjectState,
      readonly env: Env,
    ) {}
  },
}));
vi.mock("./thumbnail-queue", () => ({ ThumbnailQueue: class {} }));
vi.mock("./mcp", async () => ({ mcp: new (await import("hono")).Hono() }));
import app from "./index";
import { FileRoom } from "./room";

const databases: DatabaseSync[] = [];

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});
const human: Actor = { id: "alice", name: "Alice", avatar: null };
const agent: Actor = { ...human, name: "Alice's agent", agent: true };

function fixture() {
  const db = new DatabaseSync(":memory:");

  databases.push(db);
  const sql = {
    exec(query: string, ...args: (string | number | null)[]) {
      let rows: Record<string, SQLOutputValue>[] = [];

      if (!args.length && query.includes(";")) db.exec(query);
      else {
        const statement = db.prepare(query);

        if (statement.columns().length) rows = statement.all(...args);
        else statement.run(...args);
      }

      return { toArray: () => rows, [Symbol.iterator]: () => rows[Symbol.iterator]() };
    },
  };
  const storage = {
    sql,
    transactionSync<T>(fn: () => T): T {
      db.exec("SAVEPOINT write");

      try {
        const result = fn();

        db.exec("RELEASE write");

        return result;
      } catch (e) {
        db.exec("ROLLBACK TO write; RELEASE write");
        throw e;
      }
    },
  };
  const ctx = {
    storage,
    waitUntil: vi.fn(),
    getWebSockets: () => [],
    // oxlint-disable-next-line coding-agent/no-unknown -- SQLite fixture implements only the FileRoom methods it exercises.
  } as unknown as DurableObjectState;
  const env = {
    FILE_ROOM: { idFromName: (id: string) => id, get: () => room },
    DB: {
      prepare: () => ({
        bind: (user: string, file: string) => ({
          run: async () => {},
          first: async () => (user === MEMBER.id && file === "file" ? { id: file } : null),
          all: async () => ({ results: [] }),
        }),
      }),
    },
    // oxlint-disable-next-line coding-agent/no-unknown -- This fixture stubs only the bindings needed by the file routes.
  } as unknown as Env;
  const broadcasts: ServerMsg[] = [];
  const wake = () => {
    const room = new FileRoom(ctx, env);

    Object.assign(room, { broadcast: (message: ServerMsg) => broadcasts.push(message) });

    return room;
  };

  const room = wake(),
    pageId = room.pages()[0]!.id;
  const apply = (ops: Parameters<FileRoom["apply"]>[2]) =>
    room.apply("file", "https://sharpner.example", ops, human);

  const chat = async (ops: Parameters<FileRoom["apply"]>[2]) => {
    const thread = room.createComment(
      "file",
      { pageId, nodeId: null, x: 0, y: 0, unpinned: true },
      "Change this",
      human,
    );

    const targets = ops.flatMap((op) =>
      op.t === "node.put" && room.node(op.id) ? [{ id: op.id, rev: room.node(op.id)!.rev }] : [],
    );

    await room.apply("file", origin, ops, agent, {
      pageId,
      targets,
      threadId: thread.id,
      revision: 1,
      summary: "Done",
      contextRevision: (await room.memory()).revision,
    });

    return thread.id;
  };

  const path = "/api/files/file/versions";
  const request = (url: string, init?: RequestInit) => app.request(origin + url, init, env);
  const restore = (id: string) =>
    request(path + "/" + id + "/restore", { method: "POST", headers: { origin } });

  return { room, wake, apply, chat, pageId, broadcasts, path, request, restore };
}

const origin = "http://127.0.0.1:5312";

it("compares and restores just one Chat turn after wake, preserving the conversation and history", async () => {
  const { room, wake, pageId, request, path, chat, apply, restore, broadcasts } = fixture();

  await chat([
    { t: "node.put", id: "a", node: { pageId, name: "Issues", source: "Old", width: 390 } },
  ]);
  const created = room.listVersions()[0]!;

  expect(room.comparison(created.id)?.before.nodes).toEqual([]);
  const thread = await chat([
    { t: "node.put", id: "a", node: { source: "New" } },
    { t: "node.put", id: "b", node: { pageId, name: "Detail", source: "Details" } },
  ]);
  const saved = wake().listVersions()[0]!;

  expect(await (await request(path)).json()).toEqual([saved, created]);
  const comparison = await (await request(path + "/" + saved.id)).json();

  expect(comparison).toMatchObject({
    before: { nodes: [{ name: "Issues", width: 390, source: "Old", rev: 1 }] },
    after: {
      nodes: [
        { source: "New", rev: 2 },
        { name: "Detail", source: "Details" },
      ],
    },
  });
  await apply([{ t: "node.put", id: "other", node: { pageId, source: "Leave me" } }]);
  const later = room.replyComment("file", thread, "Wait", human);

  expect((await restore(created.id)).status).toBe(409);
  expect((await restore(saved.id)).status).toBe(200);
  expect(broadcasts.at(-1)).toMatchObject({
    type: "sync",
    nodeDels: ["b"],
    nodes: [{ id: "a", rev: 3 }],
  });
  const persisted = wake();

  expect(persisted.node("a")?.source).toBe("Old");
  expect(persisted.node("b")).toBeNull();
  expect(persisted.node("other")?.source).toBe("Leave me");
  expect(persisted.comment(thread)).toEqual(later);
  expect(persisted.comparison(saved.id)).toEqual(comparison);
  expect(persisted.listVersions()[0]?.restoredAt).toEqual(expect.any(Number));
  expect((await restore(saved.id)).status).toBe(409);
});

it("freezes both design systems and rejects changed or new component users atomically", async () => {
  const { room, pageId, apply, chat, restore } = fixture();

  await apply([
    { t: "node.put", id: "css", node: { pageId, kind: "tokens", source: "body {color:red}" } },
    {
      t: "node.put",
      id: "button",
      node: { pageId, kind: "component", name: "Button", source: "Old" },
    },
    {
      t: "node.put",
      id: "item",
      node: { pageId, kind: "component", name: "Item", source: "<x-button></x-button>" },
    },
    { t: "node.put", id: "frame", node: { pageId, source: "<x-item></x-item>" } },
  ]);
  await chat([{ t: "node.put", id: "button", node: { source: "New" } }]);
  const { id } = room.listVersions()[0]!;
  const comparison = room.comparison(id)!;

  expect(comparison.before.design).toEqual({
    tokens: "body {color:red}",
    components: [{ tag: "x-button", html: "Old" }],
  });
  expect(comparison.after.design.components).toEqual([{ tag: "x-button", html: "New" }]);
  await apply([{ t: "node.put", id: "later", node: { pageId, source: "<x-item></x-item>" } }]);
  expect((await restore(id)).status).toBe(409);
  expect(room.node("button")?.source).toBe("New");
  expect(room.listVersions()[0]?.restoredAt).toBeNull();
  await apply([
    { t: "node.del", ids: ["later"] },
    { t: "node.put", id: "frame", node: { source: "Updated" } },
  ]);
  expect((await restore(id)).status).toBe(409);
  await chat([{ t: "node.put", id: "frame", node: { source: "<x-item></x-item>" } }]);
  const edited = room.listVersions()[0]!;

  await apply([{ t: "node.put", id: "css", node: { source: "body {color:blue}" } }]);
  expect((await restore(edited.id)).status).toBe(409);
  expect(room.comparison(edited.id)?.after.design).toMatchObject({
    tokens: "body {color:red}",
    components: [{ html: "New" }, { html: "<x-button></x-button>" }],
  });
});

it("protects new frames with later metadata, approvals, covers or pins", async () => {
  const { pageId, room, apply, chat, restore } = fixture();

  await chat([{ t: "node.put", id: "card", node: { pageId, name: "Card", source: "Hi" } }]);
  const { id } = room.listVersions()[0]!;

  await apply([{ t: "node.put", id: "card", node: { name: "Renamed" } }]);
  expect((await restore(id)).status).toBe(409);
  await apply([
    { t: "node.put", id: "card", node: { name: "Card" } },
    { t: "cover.set", id: "card" },
  ]);
  expect((await restore(id)).status).toBe(409);
  await apply([{ t: "cover.set", id: null }]);
  room.approve("file", ["card"], true, human);
  expect((await restore(id)).status).toBe(409);
  room.approve("file", ["card"], false, human);
  const pin = room.createComment("file", { pageId, nodeId: "card", x: 0, y: 0 }, "Keep", human);

  expect((await restore(id)).status).toBe(409);
  expect(room.comment(pin.id)).toEqual(pin);
  expect(room.node("card")).toBeTruthy();
});

it("omits replies, bounds retained turns and rejects oversize snapshots without writing a reply or edits", async () => {
  const { room, pageId, chat, restore } = fixture();

  await chat([]);
  expect(room.listVersions()).toEqual([]);
  await expect(
    chat([{ t: "node.put", id: "huge", node: { pageId, source: "é".repeat(550000) } }]),
  ).rejects.toThrow("1 MiB");
  expect(room.node("huge")).toBeNull();
  expect(room.comments().at(-1)?.messageCount).toBe(1);
  await chat([{ t: "node.put", id: "first", node: { pageId, source: "First" } }]);
  const { id } = room.listVersions()[0]!;

  for (let i = 0; i < versionLimit; i++)
    await chat([{ t: "node.put", id: String(i), node: { pageId, source: "item" } }]);
  expect(room.listVersions()).toHaveLength(versionLimit);
  expect((await restore(id)).status).toBe(404);
});

it("rejects viewers, unknown files, other origins and browser-supplied operations", async () => {
  const { request, path, chat, room, pageId } = fixture();

  await chat([{ t: "node.put", id: "a", node: { pageId, source: "A" } }]);
  const suffix = "/" + room.listVersions()[0]!.id + "/restore";
  const post = { method: "POST", headers: { origin } };

  expect((await request("/api/shared/" + "x".repeat(43) + "/versions" + suffix, post)).status).toBe(
    404,
  );
  expect((await request(path, { headers: { "x-share-token": "viewer" } })).status).toBe(403);
  expect((await request(path.replace("/file/", "/missing/") + suffix, post)).status).toBe(404);

  expect(
    (await request(path, { headers: { "x-forwarded-host": new URL(origin).host } })).status,
  ).toBe(200);
  const denied: HeadersInit[] = [
    { origin: "null" },
    { origin, "x-forwarded-host": "outside.example" },
    { origin: "https://other.example" },
    { origin, "x-share-token": "viewer" },
    {},
  ];

  for (const headers of denied)
    expect((await request(path + suffix, { method: "POST", headers })).status).toBe(403);
  expect(
    (await request(path + suffix, { ...post, body: JSON.stringify({ ops: [] }) })).status,
  ).toBe(400);
  expect(room.node("a")?.source).toBe("A");
});

it("binds a state to its source revision, rejects late writes and unlinks on restore", async () => {
  const { room, wake, apply, pageId, restore } = fixture();
  const id = "issues";

  await apply([{ t: "node.put", id, node: { pageId, source: "Issues", width: 390 } }]);

  const anchor = { pageId, nodeId: null, x: 0, y: 0, unpinned: true };
  const thread = room.createComment("file", anchor, "New state", human);
  const turn = {
    pageId,
    targets: [{ id, rev: 1 }],
    threadId: thread.id,
    revision: thread.revision,
    summary: "Done",
    contextRevision: (await room.memory()).revision,
    stateTurn: { state: "Loading" as const, designRev: (await room.designSystem()).designRev },
  };
  const node = { kind: "frame" as const, pageId, source: "Loading", width: 390 };
  const ops = [{ t: "node.put" as const, id: "loading", node }];

  await expect(
    room.apply("file", origin, ops, agent, { ...turn, targets: [{ id, rev: 2 }] }),
  ).rejects.toThrow("selection changed");
  await expect(
    room.apply("file", origin, ops, agent, {
      ...turn,
      stateTurn: { ...turn.stateTurn, designRev: "old" },
    }),
  ).rejects.toThrow("design system changed");
  await expect(
    room.apply("file", origin, [{ t: "node.put", id, node }], agent, turn),
  ).rejects.toThrow("new frame");
  expect(room.comment(thread.id).revision).toBe(thread.revision);
  expect(room.node("loading")).toBeNull();

  await room.apply("file", origin, ops, agent, turn);
  const link = { originalId: id, originalRev: 1, frameId: "loading", state: "Loading" };

  expect(wake().frameStates(id)).toEqual([link]);
  expect(room.frameStates("loading")).toEqual([link]);
  expect(room.node(id)).toMatchObject({ rev: 1, source: "Issues" });
  expect(room.node("loading")?.source).toBe("Loading");

  const next = room.createComment("file", anchor, "Duplicate", human);

  await expect(
    room.apply("file", origin, [{ ...ops[0], id: "duplicate" }], agent, {
      ...turn,
      threadId: next.id,
      contextRevision: (await room.memory()).revision,
    }),
  ).rejects.toThrow("already exists");

  await apply([{ t: "node.put", id, node: { source: "New issues" } }]);
  expect(room.frameStates(id)).toEqual([link]);
  expect((await restore(room.listVersions()[0]!.id)).status).toBe(200);
  expect(room.frameStates(id)).toEqual([]);
  expect(room.node(id)?.source).toBe("New issues");
});
