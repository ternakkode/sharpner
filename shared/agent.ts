import type { Reference } from "./references";
import type { DesignMemory } from "./memory";
import type { FrameState, StateTurn } from "./frame-review";
import type { CanvasNode, DesignSystem } from "./types";

export const providers = { codex: "Codex CLI", claude: "Claude Code" };
export type Provider = keyof typeof providers;

export type AgentSettings = { model?: string; effort?: string };
export type ChatSettings = { provider: Provider } & Partial<Record<Provider, AgentSettings>>;
export type AgentOption = { value: string; name: string };
export type AgentOptions = { models: AgentOption[]; efforts: AgentOption[] };
export type AgentBinding = AgentSettings & { sessionId: string; directory: string; scope: string };
export type AgentTurn = AgentSettings & { provider: Provider; binding?: AgentBinding };

export type Target = Pick<CanvasNode, "id" | "rev">;
export type DesignSource = Target &
  Pick<CanvasNode, "kind" | "name" | "width" | "height"> & { source: string };
export type ChatTurn = { threadId: string; revision: number; pageId: string };
export type AgentReply = ChatTurn & {
  summary: string;
  targets: Target[];
  contextRevision: number;
  stateTurn?: StateTurn;
  agent?: AgentTurn;
};
export type SelectionContext = {
  references?: Reference[];
  contextRevision: number;
  memory: DesignMemory;
  nodes: DesignSource[];
  state?: FrameState;
  design: DesignSystem;
  page: string;
  messages: { author: string; body: string }[];
  pin?: { x: number; y: number };
};
export type SourceChange = Target & { source: string };

export const maxTargets = 20;

export function hasSource(kind: CanvasNode["kind"]): boolean {
  return kind === "frame" || kind === "component" || kind === "tokens";
}

export const maxContextChars = 200_000;
