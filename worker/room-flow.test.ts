import type { NotesSnapshot } from "./implementation-notes";
import { markdown, prepareNotes } from "../src/implementation-notes";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import { afterEach, expect, it, vi } from "vitest";
import type { Flow } from "../shared/flow";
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
          first: async () =>
            user === MEMBER.id && file === "file" ? { id: file, name: "Tracker" } : null,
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

  const path = "/api/files/file/flow";
  const request = (url = path, init?: RequestInit) => app.request(origin + url, init, env);
  const put = (body: object, headers: HeadersInit = { origin }) =>
    request(path, { method: "PUT", headers, body: JSON.stringify(body) });

  return { room, wake, apply, pageId, broadcasts, request, put };
}

const origin = "http://127.0.0.1:5317";
const list = { id: "list", rev: 1 };
const detail = { id: "detail", rev: 1 };
const error = { id: "error", rev: 1 };
const flow: Flow = {
  name: "Issue triage",
  revision: 0,
  start: list,
  transitions: [
    { from: list, label: "Open", to: detail },
    { from: detail, label: "Fail", to: error },
    { from: error, label: "Retry", to: detail },
  ],
};

it("persists one flow across wake without editing frames and refuses stale saves", async () => {
  const { room, wake, apply, pageId, broadcasts, request, put } = fixture();

  expect(await (await request()).json()).toBeNull();
  await apply(
    [list, detail, error].map(({ id }) => ({
      t: "node.put",
      id,
      node: { pageId, name: id, source: "<p>Issue</p>" },
    })),
  );
  const nodes = room.nodes();

  broadcasts.length = 0;
  const saved = { ...flow, revision: 1 };

  expect(await (await put(flow)).json()).toEqual(saved);
  expect(await (await request()).json()).toEqual(saved);
  expect(wake().flow()).toEqual(saved);
  expect(room.nodes()).toEqual(nodes);
  expect(broadcasts).toEqual([]);
  expect((await put({ ...flow, name: "Lost update" })).status).toBe(409);
  await apply([{ t: "node.put", id: "detail", node: { source: "Changed" } }]);
  expect((await put(saved)).status).toBe(409);
  expect(room.flow()).toEqual(saved);
  const latest = {
    ...saved,
    start: error,
    transitions: [{ from: error, label: "Retry", to: { ...detail, rev: 2 } }],
  };

  expect((await put(latest)).status).toBe(200);
  await apply([{ t: "node.del", ids: ["detail"] }]);
  expect((await put({ ...latest, revision: 2 })).status).toBe(409);
  expect(wake().flow()).toEqual({ ...latest, revision: 2 });
});

it("rejects foreign, missing and non-frame targets, malformed actions and viewer writes", async () => {
  const { apply, pageId, request, put } = fixture();

  await apply([
    { t: "node.put", id: "list", node: { pageId, kind: "component", name: "Chip", source: "OK" } },
    { t: "node.put", id: "detail", node: { pageId, source: "OK" } },
  ]);
  expect((await put({ ...flow, transitions: flow.transitions.slice(0, 1) })).status).toBe(409);
  expect(
    (
      await put({
        ...flow,
        start: detail,
        transitions: [{ from: detail, to: error, label: "Missing" }],
      })
    ).status,
  ).toBe(409);

  for (const invalid of [
    { ...flow, name: " " },
    { ...flow, transitions: [] },
    { ...flow, script: "alert()" },
    {
      ...flow,
      transitions: [{ from: list, label: "Open", to: detail, href: "https://example.test/" }],
    },
    { ...flow, transitions: flow.transitions.slice(1) },
  ])
    expect((await put(invalid)).status).toBe(400);

  const denied: HeadersInit[] = [
    {},
    { origin: "null" },
    { origin: "https://outside.test" },
    { origin, "x-share-token": "viewer" },
    { origin, "x-forwarded-host": "outside.test" },
  ];

  for (const headers of denied) expect((await put(flow, headers)).status).toBe(403);
  expect(
    (await request("/api/files/file/flow", { headers: { "x-share-token": "viewer" } })).status,
  ).toBe(403);
  expect((await request("/api/files/foreign/flow")).status).toBe(404);
  expect((await request("/api/shared/" + "x".repeat(43) + "/flow")).status).toBe(404);
});

const notesPath = "/api/files/file/implementation-notes";
const editor = { origin, referer: origin + "/f/file" };
const postNotes = (body: object, headers: HeadersInit = editor) => ({
  method: "POST",
  headers,
  body: JSON.stringify(body),
});

it("requires local file access and current approved frames for implementation notes", async () => {
  const { room, apply, pageId, request, put } = fixture();
  const selection = { pageId, targets: [list] };

  for (const headers of [
    { origin },
    { ...editor, referer: origin + "/s/viewer" },
    { ...editor, origin: "null" },
    { ...editor, "x-share-token": "viewer" },
    { ...editor, "x-forwarded-for": "other" },
  ])
    expect((await request(notesPath, postNotes(selection, headers))).status).toBe(403);

  expect((await request(notesPath, postNotes({ pageId, targets: [] }))).status).toBe(400);
  expect((await request(notesPath, postNotes({ pageId, targets: [list, list] }))).status).toBe(400);
  await apply(
    [list, detail, error].map(({ id }) => ({
      t: "node.put",
      id,
      node: { pageId, name: id, source: "<main>Issues</main>" },
    })),
  );

  await put(flow);
  room.approve("file", ["list", "error"], true, human);
  const saved = postNotes({ flowRevision: 1 });

  expect((await request(notesPath, saved)).status).toBe(409);
  room.approve("file", ["detail"], true, human);

  expect(await (await request(notesPath, saved)).json()).toMatchObject({
    flow: { ...flow, revision: 1 },
    frames: [list, detail, error],
  });
  expect((await request(notesPath, postNotes({ flowRevision: 2 }))).status).toBe(409);

  await apply([{ t: "node.put", id: "list", node: { source: "Changed" } }]);
  expect((await request(notesPath, saved)).status).toBe(409);
  expect((await request(notesPath, postNotes(selection))).status).toBe(409);
});

it("exports scoped evidence and marks dependency drift in both note formats", async () => {
  const { room, apply, pageId, request } = fixture();
  const source = '<x-save></x-save>\n```\n# Fake\n<img src="data:image/png;base64,PRIVATE">';
  const name = "Issues `\n# Fake";

  await apply([
    {
      t: "node.put",
      id: "tokens",
      node: { pageId, kind: "tokens", source: ":root { --ink: blue; }" },
    },
    {
      t: "node.put",
      id: "save",
      node: { pageId, kind: "component", name: "Save", source: "<button>Save</button>" },
    },
    {
      t: "node.put",
      id: "other",
      node: { pageId, kind: "component", name: "Other", source: "PRIVATE" },
    },
    { t: "node.put", id: "list", node: { pageId, name, source, width: 390 } },
  ]);
  const [approval] = room.approve("file", ["list"], true, human);
  const now = vi.spyOn(Date, "now").mockReturnValue(approval.approvedAt + 1);

  try {
    await apply([{ t: "node.put", id: "save", node: { source: "<button>Keep</button>" } }]);
  } finally {
    now.mockRestore();
  }

  const memory = await room.updateMemory({
    action: "save",
    version: 1,
    revision: (await room.memory()).revision,
    source: null,
    pageId,
    origin: "member",
    rule: { key: "layout", value: "split" },
    reason: "Keep context",
  });
  const rev = room.node("list")!.rev;
  const response = await request(notesPath, postNotes({ pageId, targets: [{ id: "list", rev }] }));
  const snapshot = (await response.json()) as NotesSnapshot;

  expect(snapshot).toMatchObject({
    contextRevision: memory?.revision,
    flow: null,
    frames: [{ rev, changedSinceApproval: true, viewport: { width: 390, height: null } }],
    pages: [{ rules: [{ scope: "page", reason: "Keep context", value: "split" }] }],
    components: [{ tag: "x-save", html: "<button>Keep</button>" }],
    tokens: ":root { --ink: blue; }",
  });
  expect(JSON.stringify(snapshot)).not.toContain("PRIVATE");

  const checks = [{ width: 390, findings: [{ severity: "error" as const, detail: "Clipping" }] }];
  const reviews = new Map([["list", { rev, checks }]]);
  const notes = prepareNotes(snapshot, reviews);
  const text = markdown(notes);

  expect(text).toContain("390 px — Findings");
  expect(text).toContain("1440 px — Untested");
  expect(text).toContain("Changed since approval");
  expect(text).toContain("Keep context");
  expect(text).toContain("````html\n<x-save>");
  expect(text).toContain("`` Issues ` # Fake ``");
  expect(text).not.toContain("PRIVATE");
  reviews.set("list", { rev: rev - 1, checks });
  expect(markdown(prepareNotes(snapshot, reviews))).not.toContain("Clipping");
});

it("reports linked states without exporting Chat or the linked draft source", async () => {
  const { room, apply, pageId, request } = fixture();

  await apply([{ t: "node.put", id: list.id, node: { pageId, source: "Issues" } }]);
  room.approve("file", [list.id], true, human);
  const thread = room.createComment(
    "file",
    { pageId, nodeId: null, x: 0, y: 0, unpinned: true },
    "Private request",
    human,
  );

  await room.apply(
    "file",
    origin,
    [
      {
        t: "node.put",
        id: "loading",
        node: { pageId, kind: "frame", name: "Waiting", source: "Private draft" },
      },
    ],
    { ...human, agent: true },
    {
      pageId,
      targets: [list],
      threadId: thread.id,
      revision: thread.revision,
      summary: "Private reply",
      contextRevision: (await room.memory()).revision,
      stateTurn: { state: "Loading", designRev: (await room.designSystem()).designRev },
    },
  );
  const result = await request(notesPath, postNotes({ pageId, targets: [list] }));
  const snapshot = (await result.json()) as NotesSnapshot;

  expect(snapshot.frames[0].states).toMatchObject([
    { state: "Loading", name: "Waiting", originalRev: 1, stale: false },
  ]);
  expect(JSON.stringify(snapshot)).not.toContain("Private");
  expect(snapshot.frames[0].questions.join(" ")).not.toContain("Loading");
});
