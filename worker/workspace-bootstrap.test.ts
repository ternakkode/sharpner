import { readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./room", () => ({ FileRoom: class {} }));
vi.mock("./thumbnail-queue", () => ({ ThumbnailQueue: class {} }));
vi.mock("./mcp", async () => ({ mcp: new (await import("hono")).Hono() }));

import app from "./index";

import { MEMBER as user } from "./member";

const workspace = { id: "workspace", name: "Designs", role: "owner" };
const expectedFiles = [
  { id: "screens", name: "Screens", cover: "/a/screens/cover.webp", library_id: "library", created_at: 1, updated_at: 3, used_by: 0 },
  { id: "library", name: "Library", cover: null, library_id: null, created_at: 1, updated_at: 2, used_by: 1 },
];

class Statement {
  constructor(private db: DatabaseSync, private sql: string, private values: SQLInputValue[] = []) {}
  bind(...values: SQLInputValue[]) { return new Statement(this.db, this.sql, values); }
  async first<T>() { return (this.db.prepare(this.sql).get(...this.values) ?? null) as T | null; }
  async all<T>() { return { results: this.db.prepare(this.sql).all(...this.values) as T[] }; }
}

const databases: DatabaseSync[] = [];
afterEach(() => { for (const db of databases.splice(0)) db.close(); });

function fixture() {
  const db = new DatabaseSync(":memory:");
  databases.push(db);
  db.exec("PRAGMA foreign_keys = ON");
  for (const name of ["0001_init.sql", "0002_clerk_accounts.sql", "0003_file_share_links.sql", "0007_single_member.sql"]) db.exec(readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8"));
  db.exec(`
    INSERT INTO workspaces (id, name, created_at) VALUES ('private_workspace', 'Private', 1);
    INSERT INTO files (id, workspace_id, name, cover, library_id, created_by, created_at, updated_at) VALUES
      ('library', 'workspace', 'Library', NULL, NULL, 'member', 1, 2),
      ('screens', 'workspace', 'Screens', '/a/screens/cover.webp', 'library', 'member', 1, 3),
      ('private', 'private_workspace', 'Private file', NULL, NULL, 'member', 1, 4);
  `);
  const prepare = vi.fn((sql: string) => new Statement(db, sql));
  const env = { ALLOWED_HOSTS: "sharpner.example", DB: { prepare } } as unknown as Env;
  const request = (path = "/me") => app.request(`https://sharpner.example/api${path}`, {}, env);
  return { db, env, prepare, request };
}

describe("workspace bootstrap", () => {
  it("returns the member, the workspace and its files in one response", async () => {
    const f = fixture();
    const response = await f.request("/me?workspace=private_workspace");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ user, workspace, files: expectedFiles });
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("loads the file and only its workspace siblings in one member-scoped read", async () => {
    const f = fixture();
    f.db.exec("UPDATE files SET share_token = 'example' WHERE id = 'screens'");
    const response = await f.request("/files/screens");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      user, workspace, shareToken: "example", files: [{ id: "library", name: "Library" }],
      file: { id: "screens", name: "Screens", library_id: "library", workspace_id: workspace.id, created_at: 1, updated_at: 3 },
    });
    expect(f.prepare).toHaveBeenCalledTimes(1);
    expect((await f.request("/files/private")).status).toBe(404);
  });

  it("keeps detail refreshes identical while reading current files", async () => {
    const f = fixture();
    const response = await f.request(`/workspaces/${workspace.id}`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ workspace, files: expectedFiles });
    f.db.prepare("UPDATE files SET name = 'Updated screens' WHERE id = 'screens'").run();
    const refreshed = await f.request(`/workspaces/${workspace.id}`);
    expect(await refreshed.json()).toEqual({ workspace, files: [{ ...expectedFiles[0], name: "Updated screens" }, expectedFiles[1]] });
    expect(refreshed.headers.get("cache-control")).toBe("no-store");
  });

  it("denies detail refreshes for another workspace", async () => {
    const f = fixture();
    const response = await f.request("/workspaces/private_workspace");
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "not found" });
    expect(f.prepare).toHaveBeenCalledTimes(1);
  });
});
