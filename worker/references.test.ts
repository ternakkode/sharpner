import { readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { afterEach, expect, it, vi } from "vitest";
import { maxImageLength, type Reference } from "../shared/references";
import app from "./index";

vi.mock("./room", () => ({ FileRoom: class {} }));
vi.mock("./thumbnail-queue", () => ({ ThumbnailQueue: class {} }));
vi.mock("./mcp", async () => ({ mcp: new (await import("hono")).Hono() }));

const origin = "http://127.0.0.1:5313";
const image =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
const add = {
  action: "add",
  aspect: "layout",
  notes: "Split pane",
  link: "https://example.com/issues",
  image,
};
const list = { action: "list" };
let db: DatabaseSync;

afterEach(() => db.close());

function fixture() {
  db = new DatabaseSync(":memory:");

  for (const name of [
    "0001_init",
    "0002_clerk_accounts",
    "0007_single_member",
    "0008_ui_references",
  ]) {
    db.exec(readFileSync(new URL(`../migrations/${name}.sql`, import.meta.url), "utf8"));
  }

  db.exec(`INSERT INTO files (id,workspace_id,name,created_by,created_at,updated_at) VALUES
          ('app','workspace','App','member',0,0), ('other','workspace','Other','member',0,0)`);
  const room = {
    referenceRemoved: vi.fn(),
    takeChatBinding: vi.fn(),
    pages: () => [{ id: "p", name: "Page" }],
    comment: () => ({ anchor: { pageId: "p" }, revision: 1, messages: [] }),
    chatContext: () => ({ context: { nodes: [] }, renderComponents: [] }),
  };
  const env = {
    FILE_ROOM: { idFromName: String, get: () => room },
    DB: {
      prepare: (sql: string) => ({
        bind: (...values: SQLInputValue[]) => ({
          first: () => db.prepare(sql).get(...values),
          all: () => ({ results: db.prepare(sql).all(...values) }),
          run: () => db.prepare(sql).run(...values),
        }),
      }),
    },
  };

  function request(body: object, id = "app", headers = { origin, referer: `${origin}/f/${id}` }) {
    return app.request(
      `${origin}/api/files/${id}/references`,
      { method: "POST", headers, body: JSON.stringify(body) },
      env,
    );
  }

  function read(referenceIds: string[], id = "app") {
    return app.request(
      `${origin}/api/files/${id}/local-agent`,
      {
        method: "POST",
        headers: { "x-sharpner-agent": "local" },
        body: JSON.stringify({
          action: "read",
          threadId: "chat",
          pageId: "p",
          revision: 1,
          provider: "codex",
          targets: [],
          referenceIds,
        }),
      },
      env,
    );
  }

  return { request, read, room };
}

it("keeps examples in the file and only exposes selected references to a turn", async () => {
  const { request, read, room } = fixture();
  const response = await request(add);

  expect(response.status).toBe(201);
  const saved = (await response.json()) as Reference;

  expect(await (await request(list)).json()).toEqual([saved]);
  expect(await (await request(list, "other")).json()).toEqual([]);
  expect(await (await read([])).json()).toMatchObject({ references: [] });
  expect(room.takeChatBinding).toHaveBeenCalledWith("chat", 1, "codex");
  expect((await read([saved.id], "other")).ok).toBe(false);
  expect(room.takeChatBinding).toHaveBeenCalledTimes(1);
  expect(await (await read([saved.id])).json()).toMatchObject({ references: [saved], nodes: [] });
  expect((await read([saved.id, saved.id])).status).toBe(400);
  const remove = { action: "delete", id: saved.id };

  await request(remove, "other");
  expect((await read([saved.id])).ok).toBe(true);
  await request(remove);
  expect(room.referenceRemoved).toHaveBeenCalledTimes(1);
  expect((await read([saved.id])).ok).toBe(false);

  await request(add);
  db.exec("DELETE FROM files WHERE id = 'app'");
  expect(db.prepare("SELECT id FROM ui_references").all()).toEqual([]);
});

it("rejects foreign pages, unknown files, unsafe links, malformed and oversized screenshots", async () => {
  const { request } = fixture();

  expect((await request(list, "missing")).status).toBe(404);

  for (const headers of [
    { origin, referer: origin + "/s/token" },
    { origin: "null", referer: origin + "/f/app" },
  ]) {
    expect((await request(list, "app", headers)).status).toBe(403);
  }

  for (const link of [
    "javascript:alert(1)",
    "data:text/html,test",
    "https://user:pass@host.test",
    "//example.com",
  ]) {
    expect((await request({ ...add, link })).status).toBe(400);
  }

  const oversized = Buffer.from(image, "base64");

  oversized.writeUInt32BE(5000, 16);

  for (const invalid of [
    "not a png",
    "a".repeat(maxImageLength + 1),
    oversized.toString("base64"),
  ]) {
    expect((await request({ ...add, image: invalid })).status).toBe(400);
  }

  expect((await request({ ...add, image: "a".repeat(600000) })).status).toBe(413);
  expect(await (await request(list)).json()).toEqual([]);
});
