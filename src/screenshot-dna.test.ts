import { expect, it } from "vitest";
import { pixelSuggestions } from "./screenshot-dna";

it("estimates only visible color and repeated pitch from an image, without inventing identities", () => {
  const width = 64;
  const height = 160;
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  const inspect = () => pixelSuggestions("local", { width, height, data });

  expect(inspect()).toEqual([]);

  for (let y = 0; y < height; y++) {
    if (y % 36 >= 9) continue;

    for (let x = 4; x < 42; x += 2) data.set([23, 99, 185, 255], (y * width + x) * 4);
  }

  expect(inspect().map((s) => s.rule)).toEqual([
    { key: "accentColor", value: "#1763b9" },
    { key: "rowHeight", value: 36 },
    { key: "density", value: "compact" },
  ]);

  for (const s of inspect()) {
    expect(s.reason).toContain("estimate");
    expect(s.evidence).toEqual({ kind: "screenshot", id: "local" });
  }
});
