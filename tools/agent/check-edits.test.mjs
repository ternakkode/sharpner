import { createServer } from "node:http";
import { once } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { localChat } from "./server";
import { localChromium } from "./render-draft";
import { withAgent } from "./acp";
import { checkEdits } from "./check-edits";
import { readEdits } from "./edits";
import { regressions, sourceFindings } from "./visual-findings";

const askAgent = vi.hoisted(() => vi.fn());

vi.mock("./acp", () => ({
  withAgent: vi.fn(async (_chat, _signal, run) => ({ result: await run(askAgent) })),
}));

const original = '<p class="w-[400px]">Before</p>';
const node = {
  id: "n",
  rev: 7,
  name: "Issues",
  width: 390,
  height: null,
  kind: "frame",
  source: original,
};
const context = {
  binding: { sessionId: "private-binding" },
  nodes: [node],
  contextRevision: 12,
  memory: { preferences: [{ rule: { key: "rowHeight", value: 36 } }] },
  references: [
    {
      id: "8805b071-4261-43ba-9cac-dd4a9247892a",
      aspect: "layout",
      notes: "Spacing",
      image: "testPNG",
      link: "",
    },
  ],
  design: { tokens: "@theme { --color-ink: #123456; }", components: [] },
  renderComponents: [{ tag: "x-title", html: "<h1><slot></slot></h1>" }],
  messages: [{ author: "member", body: "Title the list Bugs" }],
  page: "Home",
};
const edit = (replace) =>
  JSON.stringify({ summary: "Changed the title.", edits: [{ index: 0, find: original, replace }] });
const invalid = edit('<p class="w-[430px] text-[#aaa]">Bugs</p>');
const valid = edit("<x-title>Bugs</x-title>");

function respond(...replies) {
  for (const text of replies) askAgent.mockResolvedValueOnce({ text, imagesSkipped: false });
}

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

async function turn(element) {
  const calls = [];
  const server = createServer();

  localChat().configureServer({
    middlewares: {
      use: (fn) =>
        server.on("request", (req, res) =>
          fn(req, res, async () => {
            let json = "";

            for await (const chunk of req) json += chunk;
            const body = JSON.parse(json);

            calls.push(body);
            res.end(JSON.stringify(body.action === "read" ? context : { created: [] }));
          }),
        ),
    },
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  try {
    const origin = `http://127.0.0.1:${server.address().port}`;
    const result = await fetch(origin + "/api/agent/chat", {
      method: "POST",
      headers: {
        origin,
        referer: origin + "/f/2f54bc31-374a-43ac-b622-2b534af9f8c3",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        fileId: "2f54bc31-374a-43ac-b622-2b534af9f8c3",
        referenceIds: element?.patch ? undefined : [context.references[0].id],
        element,
        targets: [{ id: "n", rev: 7 }],
        revision: 3,
        threadId: "test",
        pageId: "home",
        provider: "claude",
        model: "model-a",
        effort: "medium",
      }),
    });

    expect(result.status).toBe(200);
    expect(calls.map((c) => c.action)).toEqual(["read", "apply"]);

    return { applied: calls[1], result: await result.json() };
  } finally {
    server.close();
  }
}

it.skipIf(!localChromium())(
  "never uses a full frame repair for a scoped change or sends visual edits to an agent",
  async () => {
    const target = { tag: "p", offset: 0 };
    const visual = await turn({ ...target, patch: { text: "Done" } });

    expect(askAgent).not.toHaveBeenCalled();
    expect(visual.applied.visual).toBe(true);
    expect(visual.applied.changes[0].source).toBe(original.replace("Before", "Done"));
    respond(JSON.stringify({ summary: "Changed", patch: { text: "W".repeat(150) } }));
    const spoken = await turn(target);

    expect(askAgent).toHaveBeenCalledTimes(1);
    expect(askAgent.mock.calls[0][0]).not.toContain("testPNG");
    expect(askAgent.mock.calls[0][1]).toEqual(context.references);
    expect(spoken.applied.changes).toEqual([]);
    expect(spoken.result.summary).toContain("Draft not applied");
  },
  30000,
);

it.skipIf(!localChromium())(
  "repairs a new regression once, with original context and revisions, and measures the result",
  async () => {
    respond(invalid, valid);
    const { applied, result } = await turn();

    expect(askAgent).toHaveBeenCalledTimes(2);
    expect(withAgent).toHaveBeenCalledTimes(1);
    expect(withAgent.mock.calls[0][0]).toMatchObject({
      provider: "claude",
      model: "model-a",
      effort: "medium",
    });
    const [[prompt], [repair]] = askAgent.mock.calls;

    expect(repair).toContain(prompt);
    expect(prompt).toContain('"key":"rowHeight","value":36');
    expect(applied.contextRevision).toBe(12);
    expect(repair).toContain("Horizontal overflow of 40px");
    expect(repair).toContain('"width":390');
    expect(repair).not.toContain("<slot>");
    expect(repair).not.toContain("testPNG");
    expect(repair).not.toContain("private-binding");
    expect(result).not.toHaveProperty("binding");

    for (const call of askAgent.mock.calls) expect(call[1]).toEqual(context.references);
    expect(applied).not.toHaveProperty("referenceIds");
    expect(applied).toMatchObject({
      changes: [{ id: "n", rev: 7, source: "<x-title>Bugs</x-title>" }],
      revision: 3,
      targets: [{ id: "n", rev: 7 }],
    });
    expect(applied.summary).toContain("Repaired and rechecked");
    expect(applied.summary).toContain("Raw color");
    expect(result.summary).toBe(applied.summary);
    expect(result.screenshot).toMatch(/^\/9j/);
    expect(result.draft).toBeUndefined();
  },
  30000,
);

it.skipIf(!localChromium())(
  "keeps an unresolved draft off the canvas and never asks a third time",
  async () => {
    respond(invalid, edit("<x-unknown>Bugs</x-unknown>"));
    const { applied, result } = await turn();

    expect(askAgent).toHaveBeenCalledTimes(2);
    expect(applied).toMatchObject({ changes: [], frames: [] });
    expect(result.summary).toBe(applied.summary);
    expect(applied.summary).toContain("Unknown component <x-unknown>");
    expect(result.draft.changes[0].source).toContain("Bugs");
  },
  30000,
);

it.skipIf(!localChromium())(
  "leaves existing overflow alone and rejects a repair that drops the edit",
  async () => {
    respond(edit(original.replace("Before", "Bugs")));
    expect((await turn()).applied.changes).toHaveLength(1);
    expect(askAgent).toHaveBeenCalledTimes(1);
    respond(invalid, '{"summary":"Oops","edits":[]}');
    expect((await turn()).applied.changes).toEqual([]);
    expect(askAgent).toHaveBeenCalledTimes(3);
  },
  30000,
);

it("distinguishes unavailable rendering, replies without edits and cancellation", async () => {
  vi.stubEnv("CHROME_BIN", "/missing/chrome");
  respond(invalid);
  const { applied, result } = await turn();

  expect(applied.summary).toContain("Visual checks unavailable");
  expect(applied.changes).toEqual([]);
  expect(result.draft.changes[0].rev).toBe(7);
  expect(askAgent).toHaveBeenCalledTimes(1);
  respond('{"summary":"Hello","edits":[]}');
  expect((await turn()).applied.summary).toBe("Hello");
  const aborted = AbortSignal.abort();

  await expect(
    checkEdits(context, readEdits(context, invalid), invalid, askAgent, aborted),
  ).rejects.toThrow();
  expect(askAgent).toHaveBeenCalledTimes(2);
});

it("flags new token references without guessing about local definitions or fallbacks", () => {
  const findings = sourceFindings(
    '<p style="--local:red;color:var(--local);border-color:var(--color-ink);background:var(--missing);fill:var(--fallback,red)">',
    context.design.tokens,
  );

  expect(findings.map((f) => f.target)).toEqual(["--missing"]);
  expect(regressions(findings, findings)).toEqual([]);
});

it.skipIf(!localChromium())(
  "discards a late repair after Stop, even if the provider returns a valid edit",
  async () => {
    const controller = new AbortController();

    askAgent.mockImplementationOnce(async () => {
      controller.abort();

      return { text: valid, imagesSkipped: false };
    });
    await expect(
      checkEdits(context, readEdits(context, invalid), invalid, askAgent, controller.signal),
    ).rejects.toThrow();
    expect(askAgent).toHaveBeenCalledTimes(1);
  },
  20000,
);

it.skipIf(!localChromium())(
  "holds a repair that hides the requested text to avoid overflow",
  async () => {
    respond(invalid, edit("<p hidden>Bugs</p>"));
    const { applied, result } = await turn();

    expect(applied.changes).toEqual([]);
    expect(applied.summary).toContain("visible text");
    expect(result.draft.changes[0].source).toContain("w-[430px]");
  },
  30000,
);
