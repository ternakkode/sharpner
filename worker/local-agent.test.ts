import { beforeEach, expect, it, vi } from "vitest";

import type { ChatInput } from "./chat-context";

const mocks = vi.hoisted(() => ({ fileFor: vi.fn(), apply: vi.fn(), update: vi.fn() }));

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
    memory: () => ({ version: 1, revision: 3, preferences: [] }),
    updateMemory: mocks.update,
    chatContext: ({ messages }: ChatInput) => ({
      renderComponents: [
        { tag: "x-card", html: "Card" },
        { tag: "x-other", html: "Excluded" },
      ],
      context: {
        design: { tokens: "", components: [{ tag: "x-card", html: "Card" }] },
        memory: { preferences: [{ rule: { key: "rowHeight", value: 40 } }] },
        contextRevision: 3,
        messages,
      },
      memory: { version: 1, revision: 3, preferences: [] },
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
  contextRevision: 3,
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
  const context = await (await request(read)).json();

  expect(await (await request({ ...read, provider: "codex" })).json()).toEqual(context);
  expect(context).toMatchObject({
    memory: { preferences: [{ rule: { key: "rowHeight", value: 40 } }] },
    design: { components: [{ tag: "x-card", html: "Card" }] },
    renderComponents: [
      { tag: "x-card", html: "Card" },
      { tag: "x-other", html: "Excluded" },
    ],
    messages: [{ body: "Edit" }],
  });
  expect((await request({ ...write, contextRevision: undefined })).status).toBe(400);
  expect(
    (await request({ ...write, changes: [{ id: "reference", rev: 1, source: "Bad" }] })).status,
  ).toBe(400);
  expect((await request({ ...write, targets: [] })).status).toBe(400);
  expect((await request(write)).status).toBe(200);
  expect(mocks.apply).toHaveBeenCalledTimes(1);
  expect(mocks.apply).toHaveBeenCalledWith(
    "file",
    origin,
    [{ t: "node.put", id: "card", node: { source: "New" } }],
    expect.objectContaining({ name: "Claude Code", agent: true }),
    expect.objectContaining({ revision: 3, contextRevision: 3, summary: "Changed" }),
  );
});

it("guards file memory, validates explicit writes and reports concurrent saves", async () => {
  const path = "/api/files/file/memory";
  const change = {
    version: 1,
    origin: "member",
    revision: 3,
    action: "save",
    rule: { key: "rowHeight", value: 40 },
    pageId: null,
    source: null,
  };
  const env = { ALLOWED_HOSTS: "design.example" } as Env;

  function patch(data: object, from = origin) {
    return app.request(
      origin + path,
      {
        method: "PATCH",
        headers: { origin: from },
        body: JSON.stringify(data),
      },
      env,
    );
  }

  expect((await app.request("https://design.example" + path, {}, env)).status).toBe(403);
  expect((await patch(change, "null")).status).toBe(403);
  expect((await patch(change, "https://other.example")).status).toBe(403);
  expect((await app.request(origin + "/api/shared/token/memory", {}, env)).status).toBe(404);
  mocks.fileFor.mockResolvedValueOnce(null);
  expect((await patch(change)).status).toBe(404);

  for (const extra of [
    { text: "arbitrary" },
    { version: 2 },
    { rule: { key: "rowHeight", value: "40px" } },
    { rule: { key: "density", value: "unknown" } },
    { libraryId: "other" },
    { source: { id: "a" } },
  ]) {
    expect((await patch({ ...change, ...extra })).status).toBe(400);
  }

  expect(mocks.update).not.toHaveBeenCalled();
  expect(await (await app.request(origin + path, {}, env)).json()).toEqual({
    version: 1,
    revision: 3,
    preferences: [],
  });
  mocks.update.mockReturnValueOnce({ revision: 4, preferences: [{ rule: change.rule }] });
  expect((await patch(change)).status).toBe(200);
  expect((await patch(change)).status).toBe(409);
  expect(mocks.update).toHaveBeenCalledWith(change);
});

it("restricts Design DNA review and evidence writes to the local file page", async () => {
  const path = origin + "/api/files/file/memory";
  const request = (method: string, body: object, page = "/f/file") =>
    app.request(
      path,
      {
        method,
        headers: { origin, referer: origin + page },
        body: JSON.stringify(body),
      },
      {} as Env,
    );
  const query = { pageId: "p", message: "", targets: [], review: true };
  const save = {
    version: 1,
    revision: 3,
    action: "save",
    origin: "design-dna",
    source: null,
    pageId: null,
    evidence: { kind: "screenshot", id: crypto.randomUUID() },
    rule: { key: "accentColor", value: "#ff3344" },
  };

  expect((await request("POST", query, "/s/token")).status).toBe(403);
  expect((await request("PATCH", save, "/f/other")).status).toBe(403);
  expect((await request("POST", query)).status).toBe(200);
  expect(
    (
      await request("PATCH", {
        ...save,
        evidence: { kind: "scope", frames: [{ id: "a", rev: 1 }] },
      })
    ).status,
  ).toBe(400);
  expect(
    (await request("PATCH", { ...save, rule: { key: "accentColor", value: "url(x)" } })).status,
  ).toBe(400);
  mocks.update.mockReturnValueOnce({ revision: 4 });
  expect((await request("PATCH", save)).status).toBe(200);
  expect(mocks.update).toHaveBeenCalledWith(save);
});
