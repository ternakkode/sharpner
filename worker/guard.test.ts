import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ workspaceFiles: vi.fn(), workspaceFor: vi.fn(), mcp: vi.fn() }));
vi.mock("./data", async (original) => ({ ...await original<typeof import("./data")>(), workspaceFiles: mocks.workspaceFiles, workspaceFor: mocks.workspaceFor }));
vi.mock("./room", () => ({ FileRoom: class {} }));
vi.mock("./thumbnail-queue", () => ({ ThumbnailQueue: class {} }));
vi.mock("./mcp", async () => {
  const mcp = new (await import("hono")).Hono();
  mcp.all("/", (c) => { mocks.mcp(); return c.json({}); });
  return { mcp };
});
import app from "./index";

const request = async (url: string, headers: Record<string, string> = {}, ALLOWED_HOSTS?: string, method = "GET") =>
  (await app.request(url, { method, headers }, { ALLOWED_HOSTS } as Env)).status;

beforeEach(() => { vi.resetAllMocks(); mocks.workspaceFiles.mockResolvedValue([]); });

describe("who the app answers", () => {
  it.each(["http://localhost:5199", "http://127.0.0.1:5199", "http://[::1]:5199"])("answers this machine on %s without credentials", async (origin) => {
    expect(await request(`${origin}/api/me`)).toBe(200);
    expect(await request(`${origin}/mcp`, {}, undefined, "POST")).toBe(200);
  });

  it.each(["/api/me", "/mcp", "/a/file/u/image.png", "/api/shared/token"])("refuses %s on a name nobody allowed", async (path) => {
    for (const host of ["rebound.example", "localhost.example", "192.168.1.20"]) {
      expect(await request(`http://${host}:5199${path}`)).toBe(403);
      expect(await request(`http://${host}:5199${path}`, {}, "")).toBe(403);
    }
    expect(mocks.workspaceFiles).not.toHaveBeenCalled();
    expect(mocks.mcp).not.toHaveBeenCalled();
  });

  it("answers the listed names, and only those", async () => {
    const hosts = "designs.example, Studio.example";
    expect(await request("https://designs.example/api/me", {}, hosts)).toBe(200);
    expect(await request("http://studio.example:5199/api/me", {}, hosts)).toBe(200);
    expect(await request("http://other.example/api/me", {}, hosts)).toBe(403);
  });

  it.each(["https://elsewhere.example", "http://localhost:3000", "null", "garbage"])("refuses another site or a design's script, origin %s", async (origin) => {
    expect(await request("http://localhost:5199/api/me", { origin })).toBe(403);
    expect(await request("http://localhost:5199/mcp", { origin }, undefined, "POST")).toBe(403);
    expect(mocks.mcp).not.toHaveBeenCalled();
  });

  it("accepts the app's own page, also behind a proxy that adds HTTPS", async () => {
    expect(await request("http://localhost:5199/api/me", { origin: "http://localhost:5199" })).toBe(200);
    expect(await request("http://designs.example/api/me", { origin: "https://designs.example" }, "designs.example")).toBe(200);
  });
});
