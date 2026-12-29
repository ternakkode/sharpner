import { expect, it } from "vitest";
import { transitionProblem, type Flow } from "./flow";

it("allows retry cycles and branches, but requires unambiguous reachable transitions", () => {
  const a = { id: "a", rev: 1 };
  const b = { id: "b", rev: 2 };
  const c = { id: "c", rev: 3 };
  const flow: Flow = {
    name: "Issues",
    revision: 0,
    start: a,
    transitions: [
      { from: c, to: b, label: "Retry" },
      { from: a, to: b, label: "Open" },
      { from: b, to: c, label: "Fail" },
      { from: b, to: a, label: "Close" },
    ],
  };

  expect(transitionProblem(flow)).toBeNull();
  flow.transitions.at(-1)!.label = " Fail ";
  expect(transitionProblem(flow)).toMatch(/different action/);
  flow.transitions.pop();
  flow.transitions.splice(1, 1);
  expect(transitionProblem(flow)).toMatch(/start frame/);
  flow.transitions = [{ from: a, to: a, label: "Retry" }];
  expect(transitionProblem(flow)).toMatch(/different frames/);
});
