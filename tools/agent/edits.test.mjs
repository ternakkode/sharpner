import { expect, it } from "vitest";
import { designPrompt, readEdits } from "./edits";

const context = { nodes: [{ id: "a", rev: 4, source: "<p>Open Open</p>" }] };
const edit = { index: 0, find: "Open Open", replace: "$&" };
const answer = (...edits) => readEdits(context, JSON.stringify({ summary: "Edited", edits }));

it("uses the original identity and revision and applies ordered literal changes", () => {
  expect(answer(edit, { index: 0, find: "$&", replace: "$1" }).changes).toEqual([
    { id: "a", rev: 4, source: "<p>$1</p>" },
  ]);
});

it("rejects ambiguous replacements, missing matches, partial replies and unselected targets", () => {
  for (const patch of [{ find: "Open" }, { find: "Missing" }, { index: 1 }]) {
    expect(() => answer({ ...edit, ...patch })).toThrow();
  }

  expect(() => readEdits(context, '{"edits":[')).toThrow();
});

it("keeps approved examples outside the provider's editable indices", () => {
  const example = { id: "approved", rev: 1, source: "Example" };
  const blank = { nodes: [], memory: { examples: [example] } };
  const result = JSON.stringify({ summary: "Changed", edits: [{ ...edit, find: "Example" }] });

  expect(() => readEdits(blank, result)).toThrow();
  expect(JSON.parse(designPrompt(blank).split("\n").at(-1))).toEqual(blank);
});
