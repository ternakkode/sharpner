import type { DesignSource } from "./agent";
import type { DesignSystem } from "./types";

export const reviewWidths = { Desktop: 1440, Tablet: 768, Mobile: 390 };
export const frameStates = ["Empty", "Loading", "Error with retry", "Success"] as const;
export type FrameState = (typeof frameStates)[number];

export type StateLink = {
  originalId: string;
  originalRev: number;
  frameId: string;
  state: FrameState;
};

export type ReviewSource = {
  node: DesignSource;
  design: DesignSystem;
  links: StateLink[];
};

export type WidthCheck = {
  width: number;
  findings: { detail: string; severity: "advice" | "error" }[];
  unavailable?: string;
};

export type FrameReview = ReviewSource & { checks: WidthCheck[] };
export type StateTurn = { state: FrameState; designRev: string };
