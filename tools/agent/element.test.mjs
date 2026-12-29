import { expect, it, vi } from "vitest";
import { elementAnswer } from "./element";
import { chatScope } from "../../src/chat";

const button = "<button>Open</button>";
const frame = {
  id: "frame",
  pageId: "p",
  name: "Inbox",
  kind: "frame",
  rev: 2,
  source: button.repeat(2),
};
const context = {
  nodes: [frame],
  design: { tokens: "", components: [] },
  messages: [{ author: "member", body: "Rename this to Close" }],
};
const target = { tag: "button", offset: button.length };

it("the visual and natural-language paths produce the same scoped edit", async () => {
  const patch = { text: "Close" };
  const ask = vi.fn(async () => JSON.stringify({ summary: "Renamed", patch }));
  const visual = await elementAnswer(context, { ...target, patch }, ask);

  expect(ask).not.toHaveBeenCalled();
  expect(visual.changes).toEqual([
    { id: "frame", rev: 2, source: button + "<button>Close</button>" },
  ]);
  expect((await elementAnswer(context, target, ask)).changes).toEqual(visual.changes);
  expect(ask.mock.calls[0][0]).toContain('"offset":' + button.length);
  expect(ask.mock.calls[0][0]).toContain("Rename this to Close");
});

it("rejects forged offsets, non-frame selections and out-of-scope replies", async () => {
  const ask = vi.fn(async () => JSON.stringify({ summary: "Changed", patch: {}, frames: [] }));

  await expect(elementAnswer(context, { ...target, offset: 1 }, ask)).rejects.toThrow(
    /unavailable/,
  );
  await expect(elementAnswer(context, { ...target, tag: "label" }, ask)).rejects.toThrow(
    /unavailable/,
  );
  await expect(
    elementAnswer({ ...context, nodes: [{ ...frame, kind: "component" }] }, target, ask),
  ).rejects.toThrow(/frame/);
  expect(ask).not.toHaveBeenCalled();
  await expect(elementAnswer(context, target, ask)).rejects.toThrow(/usable/);
});

it("never falls back to a page or frame edit when the inspected selection goes stale", () => {
  const room = { nodes: new Map([[frame.id, frame]]) };
  const chat = { page: { id: "p" }, selection: [frame], inspect: { session: frame } };
  const pick = { session: frame, rev: 2, target, label: "button 2" };

  expect(chatScope(room, chat, undefined, pick).element).toEqual(target);
  expect(chatScope(room, chat).error).toBeTruthy();
  room.nodes.set(frame.id, { ...frame, rev: 3 });
  expect(chatScope(room, chat, undefined, pick)).toMatchObject({
    targets: [],
    error: expect.any(String),
  });
});
