import { reviewWidths, type FrameReview, type ReviewSource } from "../../shared/frame-review";
import { renderedHtml } from "../../shared/types";
import { renderDrafts } from "./render-draft";
import { sourceFindings } from "./visual-findings";

export async function reviewFrame(source: ReviewSource, signal: AbortSignal): Promise<FrameReview> {
  const { node, design } = source;
  const html = renderedHtml(node, node.source, design);
  const widths = Object.values(reviewWidths);

  const drafts = widths.map((width) => ({ html, design, width, height: node.height }));
  const inspections = await renderDrafts(drafts, signal);
  const issues = sourceFindings(node.source, design.tokens);

  const checks = inspections.map(({ unavailable, findings }, i) => ({
    width: widths[i]!,
    unavailable,
    findings: [...findings, ...issues],
  }));

  return { ...source, checks };
}
