import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { launch, type Page } from "puppeteer-core";
import { scopeDesign } from "../../shared/component-scope";
import { componentProgram, frameDocument, type DesignSystem } from "../../shared/types";
import { measure, type Measurements } from "./visual-findings";

export type Draft = {
  html: string;
  width: number;
  height?: number | null;
  design: DesignSystem;
  screenshot?: boolean;
  compareLayouts?: boolean;
};

export type Inspection = Measurements & {
  screenshot?: string;
  unavailable?: string;
};

const address = "https://draft.invalid/";
const policy = [
  "sandbox allow-scripts",
  "default-src 'none'",
  "script-src 'none'",
  "style-src 'unsafe-inline'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

const browserPaths = [
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/usr/bin/google-chrome",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
];

export function localChromium(): string | undefined {
  return process.env.CHROME_BIN ?? browserPaths.find((path) => existsSync(path));
}

export async function renderDrafts(drafts: Draft[], signal: AbortSignal): Promise<Inspection[]> {
  signal.throwIfAborted();
  const skipped = (unavailable: string) =>
    drafts.map(() => ({ findings: [], text: "", unavailable }));
  const executablePath = localChromium();

  if (!executablePath) return skipped("Chromium unavailable. Set CHROME_BIN to a local browser.");

  if (!drafts.length || drafts.length > 12) return skipped("Check up to six designs at once.");

  const deadline = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
  const results: Inspection[] = [];

  try {
    const tailwind = readFileSync(
      createRequire(import.meta.url).resolve("@tailwindcss/browser"),
      "utf8",
    );
    const browser = await launch({
      executablePath,
      pipe: true,
      signal: deadline,
      timeout: 5000,
      protocolTimeout: 5000,
      env: { PATH: process.env.PATH },
      args: [
        "--js-flags=--max-old-space-size=192",
        "--host-resolver-rules=MAP * ~NOTFOUND",
        "--disable-background-networking",
        "--disable-gpu",
      ],
    });

    try {
      for (const draft of drafts) {
        deadline.throwIfAborted();
        const page = await browser.newPage();

        try {
          results.push(await inspect(page, draft, tailwind));
        } finally {
          await page.close();
        }
      }
    } finally {
      await browser.close();
    }
  } catch {
    signal.throwIfAborted();
    const reason = deadline.aborted
      ? "Visual checks timed out."
      : "Chromium could not render the draft.";

    return results.concat(skipped(reason).slice(results.length));
  }

  return results;
}

async function inspect(page: Page, draft: Draft, tailwind: string): Promise<Inspection> {
  const { html } = draft;
  const width = Math.round(draft.width);
  const height = Math.round(draft.height ?? 800);
  const { tokens, components } = scopeDesign(html, draft.design);

  const size = components.reduce((n, c) => n + c.html.length, html.length + tokens.length);

  if (!(width >= 1 && width <= 4096 && height >= 1 && height <= 8192) || size > 400_000)
    return { findings: [], text: "", unavailable: "Draft exceeds the visual check limits." };

  await page.setViewport({ width, height });
  const doc = frameDocument(html, { design: { tokens, components: [] }, compiledTailwind: true });

  await loadIsolated(page, doc);

  // Only trusted code runs through DevTools. Never evaluate script text from the draft DOM.
  if (components.length)
    await page.evaluate(componentProgram(components, /\sdata-sp-state="/.test(html)));

  await page.evaluate(tailwind);
  const styled = await page.evaluate(() => {
    const style = document.head.lastElementChild;

    return style?.localName === "style" && !!style.textContent;
  });

  if (!styled || page.url() !== address) throw new Error("Missing draft styles");

  if (draft.height == null) await fitViewport(page, width);

  const measurements = await page.evaluate(measure, draft.compareLayouts);
  const screenshot = draft.screenshot ? await capture(page) : undefined;

  return { ...measurements, screenshot };
}

async function capture(page: Page): Promise<string | undefined> {
  const { width, height } = page.viewport()!;

  if (width * height > 4_000_000) return;

  const jpeg = await page.screenshot({ type: "jpeg", quality: 78, encoding: "base64" });

  if (jpeg.length <= 1_000_000) return jpeg;
}

async function loadIsolated(page: Page, body: string): Promise<void> {
  await page.setOfflineMode(true);
  await page.setRequestInterception(true);
  let served = false;

  page.on("request", (request) => {
    if (!served && request.url() === address && request.isNavigationRequest()) {
      served = true;
      void request
        .respond({
          status: 200,
          contentType: "text/html; charset=utf-8",
          headers: { "content-security-policy": policy, "x-dns-prefetch-control": "off" },
          body,
        })
        .catch(() => {});
    } else void request.abort().catch(() => {});
  });
  await page.goto(address, { waitUntil: "load", timeout: 3000 });
}

// Match the canvas's first viewport and the three fit passes in worker/render.ts.
async function fitViewport(page: Page, width: number): Promise<void> {
  for (let pass = 0; pass <= 3; pass++) {
    const measured = await page.evaluate(() =>
      Math.ceil(document.body.getBoundingClientRect().height),
    );
    const height = Math.max(1, Math.min(8000, measured));

    if (height === page.viewport()?.height) return;

    await page.setViewport({ width, height: pass === 3 ? 800 : height });
  }
}
