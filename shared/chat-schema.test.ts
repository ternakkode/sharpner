import { expect, it } from "vitest";
import { chatRequest, localRequest } from "./chat-schema";

const turn = {
  fileId: "ff44229a-8180-4318-80a7-30cd840b140b",
  pageId: "one",
  threadId: "chat",
  revision: 1,
  provider: "codex",
  targets: [{ id: "a", rev: 1 }],
};

it("accepts a blank page but rejects duplicate targets, forged operations and arbitrary commands", () => {
  expect(chatRequest.safeParse({ ...turn, targets: [] }).success).toBe(true);

  for (const change of [
    { targets: [...turn.targets, ...turn.targets] },
    { frames: [] },
    { provider: "/bin/sh" },
  ]) {
    expect(chatRequest.safeParse({ ...turn, ...change }).success).toBe(false);
  }
});

it("accepts only bounded frames from the local agent", () => {
  const { fileId: _file, ...rest } = turn;
  const frame = { name: "Card", source: "<h1>Card</h1>", width: 360 };
  const apply = {
    ...rest,
    action: "apply",
    contextRevision: 0,
    changes: [],
    summary: "Created",
    frames: [frame],
  };

  expect(localRequest.safeParse(apply).success).toBe(true);
  expect(localRequest.safeParse({ ...apply, frames: [{ ...frame, width: -1 }] }).success).toBe(
    false,
  );
});

it("allows only model and effort selections from the browser, never session or mode fields", () => {
  const valid = { ...turn, model: "sonnet[1m]", effort: "medium" };

  expect(chatRequest.parse(valid)).toEqual(valid);

  for (const change of [
    { model: "/bin/sh" },
    { effort: "x".repeat(129) },
    { configId: "mode" },
    { sessionId: "foreign" },
    { binding: {} },
    { permissionMode: "agent" },
  ]) {
    expect(chatRequest.safeParse({ ...valid, ...change }).success).toBe(false);
  }
});
