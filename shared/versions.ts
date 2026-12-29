import type { DesignSource } from "./agent";
import type { CanvasNode, DesignSystem } from "./types";

export const versionLimit = 20;

export type Version = {
  id: string;
  createdAt: number;
  restoredAt: number | null;
  agent: string;
  page: string;
  names: string[];
};

export type SavedNode = DesignSource &
  Pick<
    CanvasNode,
    "pageId" | "parentId" | "order" | "createdAt" | "specimen" | "examples" | "description"
  >;

export type Snapshot = { nodes: SavedNode[]; design: DesignSystem };
export type Comparison = { before: Snapshot; after: Snapshot };
