import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ fileFor: vi.fn(), fileDetailsFor: vi.fn(), roomFetch: vi.fn() }));
vi.mock("./member", () => ({ MEMBER: { id: "alice", login: "alice", name: "Alice", avatar_url: null } }));
vi.mock("./data", async (original) => ({ ...await original<typeof import("./data")>(), fileFor: mocks.fileFor, fileDetailsFor: mocks.fileDetailsFor, room: () => ({ fetch: mocks.roomFetch }) }));
vi.mock("./room", () => ({ FileRoom: class {} }));
vi.mock("./thumbnail-queue", () => ({ ThumbnailQueue: class {} }));
vi.mock("./mcp", async () => ({ mcp: new (await import("hono")).Hono() }));

import app from "./index";

const user = { id: "alice", login: "alice", name: "Alice", avatar_url: null };
const workspace = { id: "local_workspace", name: "Design", role: "owner" };
const file = { id: "file_design", workspace_id: workspace.id, name: "Screens", library_id: null, created_at: 1, updated_at: 1 };
const env = { ALLOWED_HOSTS: "sharpner.example", DB: { prepare: () => ({ bind: () => ({ all: async () => ({ results: [] }), first: async () => ({ share_token: null }), run: async () => ({}) }) }) } } as unknown as Env;

beforeEach(() => {
  vi.resetAllMocks();
  mocks.fileFor.mockResolvedValue(file);
  mocks.fileDetailsFor.mockResolvedValue({ file, workspace, files: [], shareToken: null });
  mocks.roomFetch.mockResolvedValue(new Response(null, { status: 204 }));
});

describe("file bootstrap", () => {
  it("returns the built-in member with the file's metadata in one response", async () => {
    const response = await app.request("https://sharpner.example/api/files/file_design", {
      headers: { "x-actor": JSON.stringify({ id: "forged_author" }) },
    }, env);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ user, file, workspace, files: [], shareToken: null });
    expect(mocks.fileDetailsFor).toHaveBeenCalledWith(env, user.id, file.id);
  });

  it("names the built-in member to the socket, replacing a forged author", async () => {
    const response = await app.request("https://sharpner.example/api/files/file_design/ws", { headers: {
      upgrade: "websocket", origin: "https://sharpner.example", "x-actor": JSON.stringify({ id: "forged-author" }),
    } }, env);
    expect(response.status).toBe(204);
    const forwarded = mocks.roomFetch.mock.calls[0]![0] as Request;
    expect(JSON.parse(forwarded.headers.get("x-actor")!)).toEqual({ id: user.id, name: user.name, avatar: null });
  });

  it("does not return the author or file bootstrap to another workspace's member", async () => {
    mocks.fileDetailsFor.mockResolvedValue(null);
    const response = await app.request("https://sharpner.example/api/files/file_design", {}, env);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "not found" });
    expect(mocks.fileDetailsFor).toHaveBeenCalledWith(env, user.id, file.id);
  });

  it("lets a member rename a file but not change its library or upload into its canvas", async () => {
    const patch = (json: unknown) => app.request("https://sharpner.example/api/files/file_design", {
      method: "PATCH", headers: { origin: "https://sharpner.example", "content-type": "application/json" }, body: JSON.stringify(json),
    }, env);
    expect((await patch({ name: "Renamed" })).status).toBe(204);
    const library = await patch({ libraryId: "file_library" });
    expect(library.status).toBe(403);
    expect(await library.json()).toEqual({ error: "Ask an agent to change the file's library" });
    const form = new FormData();
    form.set("file", new File([new Uint8Array([137, 80, 78, 71])], "pasted.png", { type: "image/png" }));
    const upload = await app.request("https://sharpner.example/api/files/file_design/assets", {
      method: "POST", headers: { origin: "https://sharpner.example" }, body: form,
    }, env);
    expect(upload.status).toBe(404);
  });
});
