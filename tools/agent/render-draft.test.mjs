import { expect, it } from "vitest";
import { rowHeightFindings } from "./visual-findings";
import { once } from "node:events";
import { createServer } from "node:http";
import { localChromium, renderDrafts } from "./render-draft";

const design = {
  components: [{ tag: "x-card", html: '<div class="w-[420px]"><slot></slot></div>' }],
  tokens: "@theme { --color-ink: #123456; }",
};

it.skipIf(!localChromium())(
  "measures local Tailwind and components with network and authored scripts blocked",
  async () => {
    let requests = 0;
    const server = createServer((_, res) => {
      requests++;
      res.end();
    });

    server.listen(0, "127.0.0.1");
    await once(server, "listening");

    try {
      const url = "http://127.0.0.1:" + server.address().port;
      const html = `<script>document.body.innerHTML="";</script><img src="${url}" onerror="document.body.replaceChildren()"><style>@import "${url}";</style><iframe src="${url}"></iframe>
      <x-card>Title</x-card><x-missing></x-missing>
      <div id="actions" style="overflow:hidden;height:10px"><button style="height:40px">Save</button></div>
      <script>document.body.replaceChildren()</script>`;
      const draft = { html, design, width: 390, height: 600, screenshot: true };
      const [invalid, valid] = await renderDrafts(
        [
          draft,
          {
            ...draft,
            height: null,
            html: '<p class="truncate w-12 text-ink">A long title with intentional ellipsis</p><table><tbody><tr class="h-[44px]"><td>One</td></tr><tr class="h-[44px]"><td>Two</td></tr></tbody></table>',
          },
        ],
        new AbortController().signal,
      );

      expect(invalid.unavailable).toBeUndefined();
      expect(invalid.findings).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ rule: "horizontalOverflow", actual: 420, expected: 390 }),
          expect.objectContaining({ target: "x-missing" }),
          expect.objectContaining({ target: "#actions (vertical)", expected: 10, actual: 40 }),
        ]),
      );
      expect(valid.findings).toEqual([]);
      const memory = { preferences: [{ rule: { key: "rowHeight", value: 36 } }] };

      const advice = (body) => rowHeightFindings({ memory, messages: [{ body }] }, valid.rowHeight);

      for (const body of [
        "Create an issues table with six rows at 390px width",
        "Add three rows with 16px icons and a taller header",
        "Keep the row height and use a compact toolbar",
        "Use a taller table with six more rows",
      ]) {
        expect(advice(body), body).toMatchObject([{ rule: "rowHeight", actual: 44, expected: 36 }]);
      }

      for (const body of [
        "Try taller rows",
        "Use 48px rows",
        "Set the row height to 48 px",
        "Make rows shorter",
        "Try a denser table",
      ]) {
        expect(advice(body), body).toEqual([]);
      }

      expect(rowHeightFindings({ memory, messages: [] }, invalid.rowHeight)).toEqual([]);
      expect(valid.screenshot).toMatch(/^\/9j/);
      expect(requests).toBe(0);
    } finally {
      server.close();
    }
  },
  20000,
);
