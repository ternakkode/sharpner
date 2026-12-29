import { densityFor, type Suggestion } from "../shared/design-dna";
import type { DesignRule } from "../shared/memory";
import type { Reference } from "../shared/references";

export async function inspectScreenshot(item: Reference): Promise<Suggestion[]> {
  const img = new Image();

  img.src = "data:image/png;base64," + item.image;
  await img.decode();
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");

  if (!ctx) throw new Error("Cannot read pixels in this browser.");

  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  ctx.drawImage(img, 0, 0);

  return pixelSuggestions(item.id, ctx.getImageData(0, 0, canvas.width, canvas.height));
}

type Pixels = Pick<ImageData, "width" | "height" | "data">;

export function pixelSuggestions(id: string, pixels: Pixels): Suggestion[] {
  const rules: DesignRule[] = [];
  const color = accent(pixels);

  if (color) rules.push({ key: "accentColor", value: color });

  const height = repeatedPitch(pixels);

  if (height) {
    rules.push({ key: "rowHeight", value: height });
    rules.push(densityFor(height));
  }

  return rules.map((rule) => ({
    rule,
    evidence: { kind: "screenshot", id },
    reason:
      rule.key === "accentColor"
        ? "Screenshot estimate · frequent color"
        : "Screenshot estimate · repeated bands in image pixels",
    links: [],
  }));
}

function accent({ data, width, height }: Pixels) {
  const colors = new Map<number, number>();
  const step = Math.max(1, Math.ceil((width * height) / 65536));
  let best = 0;
  let count = 0;

  for (let i = 0; i < data.length; i += step * 4) {
    const [r, g, b, a] = [data[i], data[i + 1], data[i + 2], data[i + 3]];

    if (a < 240 || Math.max(r, g, b) - Math.min(r, g, b) < 40) continue;

    const value = (r << 16) | (g << 8) | b;
    const n = (colors.get(value) ?? 0) + 1;

    colors.set(value, n);

    if (n > count) {
      count = n;
      best = value;
    }
  }

  if (count < Math.max(4, (width * height) / step / 200)) return;

  return "#" + best.toString(16).padStart(6, "0");
}

function repeatedPitch({ width, height, data }: Pixels) {
  const starts: number[] = [];
  let previous = -3;

  for (let y = 0; y < height; y++) {
    let changes = 0;

    for (let x = 1; x < width; x++) {
      const i = (y * width + x) * 4;

      if (data[i + 3] < 240 || data[i - 1] < 240) continue;

      if (Math.abs(data[i + 1] - data[i - 3]) > 50) changes++;

      if (changes >= 10) break;
    }

    if (changes < 10) continue;

    if (y - previous > 2) starts.push(y);

    previous = y;
  }

  return typicalInterval(starts);
}

function typicalInterval(starts: number[]) {
  const intervals = starts.slice(1).map((y, i) => y - starts[i]);

  if (intervals.length < 3) return;

  const median = intervals.toSorted((a, b) => a - b)[Math.floor(intervals.length / 2)];

  if (
    median >= 24 &&
    median <= 100 &&
    intervals.filter((v) => Math.abs(v - median) <= 2).length >=
      Math.max(3, intervals.length * 0.75)
  )
    return median;
}
