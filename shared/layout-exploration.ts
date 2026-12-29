import type { layouts } from "./memory";

export type Layout = (typeof layouts)[number];
export type LayoutPreview = {
  layout: Layout;
  tradeoff: string;
  screenshot: string;
  advice: string;
};

export type Exploration = {
  id: string;
  expiresAt: number;
  name: string;
  width: number;
  options: LayoutPreview[];
  imagesSkipped: boolean;
};
