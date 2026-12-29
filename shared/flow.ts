import type { CanvasNode } from "./types";

export type FlowFrame = Pick<CanvasNode, "id" | "rev">;
export type Transition = { from: FlowFrame; label: string; to: FlowFrame };
export type Flow = {
  revision: number;
  name: string;
  start: FlowFrame;
  transitions: Transition[];
};

export const transitionLimit = 32;
export const flowNameLimit = 80;
export const actionLimit = 48;

export function flowFrames(flow: Flow): FlowFrame[] {
  return [flow.start, ...flow.transitions.flatMap(({ from, to }) => [from, to])];
}

export function staleFrames(flow: Flow, nodes: ReadonlyMap<string, CanvasNode>): FlowFrame[] {
  return flowFrames(flow).filter(({ id, rev }) => {
    const node = nodes.get(id);

    return !node || node.kind !== "frame" || node.rev !== rev;
  });
}

export function transitionProblem(flow: Flow): string | null {
  const reachable = new Set([flow.start.id]);

  // A Set also visits the frames added while it is being iterated.
  for (const id of reachable) {
    for (const { from, to } of flow.transitions) {
      if (from.id === id) reachable.add(to.id);
    }
  }

  const actions = new Set<string>();

  for (const { from, to, label } of flow.transitions) {
    if (from.id === to.id) return "Choose two different frames for each transition.";

    if (!reachable.has(from.id)) return "Connect every transition to the start frame.";

    const key = JSON.stringify([from.id, label.trim()]);

    if (actions.has(key)) return "Use different action names for transitions from the same frame.";

    actions.add(key);
  }

  return null;
}
