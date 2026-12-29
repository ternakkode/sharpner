import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ fileFor: vi.fn(), apply: vi.fn() }));

vi.mock("./data", async (original) => ({
  ...(await original<typeof import("./data")>()),
  fileFor: mocks.fileFor,
  room: () => ({
    apply: mocks.apply,
    pages: () => [{ id: "p", name: "Home" }],
    comment: () => ({
      revision: 3,
      anchor: { pageId: "p", unpinned: true },
      messages: [{ author: {}, body: "Edit" }],
    }),
    node: () => ({ rev: 2, pageId: "p", kind: "frame", source: "<x-card/>" }),
    designSystem: () => ({
      tokens: "",
      components: [
        { tag: "x-card", html: "Card" },
        { tag: "x-other", html: "Excluded" },
      ],
    }),
  }),
}));
vi.mock("./room", () => ({ FileRoom: class {} }));
vi.mock("./thumbnail-queue", () => ({ ThumbnailQueue: class {} }));
vi.mock("./mcp", async () => ({ mcp: new (await import("hono")).Hono() }));
import app from "./index";

const origin = "http://127.0.0.1:5199";
const headers = { "x-sharpner-agent": "local" };
const turn = {
  threadId: "chat",
  revision: 3,
  pageId: "p",
  provider: "claude",
  targets: [{ id: "card", rev: 2 }],
};
const read = { action: "read", ...turn };
const write = {
  action: "apply",
  ...turn,
  changes: [{ ...turn.targets[0], source: "New" }],
  frames: [],
  summary: "Changed",
};

function request(body: object, extra: Record<string, string> = headers, host = origin) {
  return app.request(
    host + "/api/files/file/local-agent",
    {
      method: "POST",
      headers: extra,
      body: JSON.stringify(body),
    },
    { ALLOWED_HOSTS: "design.example" } as Env,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.fileFor.mockResolvedValue({ id: "file" });
});

it("refuses browser edits, shared hosts and unavailable files", async () => {
  for (const extra of [
    {},
    { ...headers, origin },
    { ...headers, origin: "null" },
    { ...headers, "sec-fetch-site": "same-origin" },
  ]) {
    expect((await request(write, extra)).status).toBe(403);
  }

  expect((await request(write, headers, "https://design.example")).status).toBe(403);
  expect(mocks.fileFor).not.toHaveBeenCalled();
  mocks.fileFor.mockResolvedValue(null);
  expect((await request(write)).status).toBe(404);
  expect(mocks.apply).not.toHaveBeenCalled();
});

it("scopes context and submits only the requested source and agent reply", async () => {
  expect(await (await request(read)).json()).toMatchObject({
    design: { components: [{ tag: "x-card", html: "Card" }] },
    messages: [{ body: "Edit" }],
  });
  expect((await request({ ...write, targets: [] })).status).toBe(400);
  expect((await request(write)).status).toBe(200);
  expect(mocks.apply).toHaveBeenCalledTimes(1);
  expect(mocks.apply).toHaveBeenCalledWith(
    "file",
    origin,
    [{ t: "node.put", id: "card", node: { source: "New" } }],
    expect.objectContaining({ name: "Claude Code", agent: true }),
    expect.objectContaining({ revision: 3, summary: "Changed" }),
  );
});

it("attributes visual changes to Inspect only on the guarded agent route", async () => {
  const visual = { ...write, visual: true };

  expect((await request(visual, { ...headers, origin })).status).toBe(403);
  expect(mocks.apply).not.toHaveBeenCalled();
  expect((await request(visual)).status).toBe(200);
  expect(mocks.apply.mock.calls[0][3]).toMatchObject({ name: "Inspect", agent: true });
});
