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
    frameStates: () => [],
    designSystem: () => ({
      designRev: "3",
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
    renderComponents: [
      { tag: "x-card", html: "Card" },
      { tag: "x-other", html: "Excluded" },
    ],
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

it("reads one current frame for local review without starting a turn", async () => {
  const review = { action: "review", pageId: "p", target: turn.targets[0] };

  expect(await (await request(review)).json()).toMatchObject({
    node: { id: "card", source: "<x-card/>" },
    design: { components: [{ tag: "x-card", html: "Card" }] },
    links: [],
  });
  expect((await request({ ...review, target: { id: "card", rev: 1 } })).status).toBe(409);
  expect((await request({ ...review, pageId: "other" })).status).toBe(409);
  expect((await request(review, { ...headers, origin })).status).toBe(403);
  expect(mocks.apply).not.toHaveBeenCalled();
});

it("limits state generation to one original and refuses changes to it", async () => {
  const state = "Loading";

  expect((await request({ ...read, state, targets: [] })).status).toBe(400);
  expect(await (await request({ ...read, state })).json()).toMatchObject({ state, designRev: "3" });
  expect((await request({ ...write, state, designRev: "3" })).status).toBe(400);
  expect(mocks.apply).not.toHaveBeenCalled();
});
