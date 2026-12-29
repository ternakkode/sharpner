import { expect, it } from "vitest";
import { reviewFrame } from "./review-frame";
import { localChromium } from "./render-draft";

it.skipIf(!localChromium())(
  "measures the authored component at each width with the file's tokens",
  async () => {
    const source = {
      node: { kind: "frame", source: "<x-issues>Issues</x-issues>", height: null, width: 1200 },
      design: {
        tokens: ":root { --minimum: 482px; }",
        components: [
          { tag: "x-issues", html: '<div style="min-width:var(--minimum)"><slot></slot></div>' },
        ],
      },
      links: [],
    };

    const review = await reviewFrame(source, new AbortController().signal);

    expect(review.node).toEqual(source.node);
    expect(review.checks.every((check) => !check.unavailable)).toBe(true);
    expect(review.checks).toMatchObject([
      { width: 1440, findings: [] },
      { width: 768, findings: [] },
      { width: 390, findings: [{ detail: "Horizontal overflow of 92px." }] },
    ]);
  },
  20000,
);
