import { once } from "node:events";
import { createServer } from "node:http";
import { afterEach, expect, it, vi } from "vitest";
import { localChat } from "./server";
import { localChromium } from "./render-draft";
import { withAgent } from "./acp";

const askAgent = vi.hoisted(() => vi.fn());
vi.mock("./acp", () => ({
  withAgent: vi.fn(async (_chat, _signal, run) => ({
    result: await run(askAgent),
    binding: { sessionId: "new-private" },
  })),
}));

const fileId = "2f54bc31-374a-43ac-b622-2b534af9f8c3";
const frame = { name: "Issues", width: 390, height: null };
const node = { ...frame, kind: "frame", id: "issues", rev: 2, source: "<p>Open Closed</p>" };
const target = { id: node.id, rev: node.rev };
const reference = { id: crypto.randomUUID(), notes: "Navigation", aspect: "layout" };
const request = {
  fileId,
  pageId: "home",
  threadId: "chat",
  revision: 1,
  provider: "codex",
  model: "model-a",
  effort: "medium",
  action: "explore",
  targets: [target],
  referenceIds: [reference.id],
};
const options = [
  {
    layout: "stack",
    tradeoff: "Tall but readable",
    source: "<main><p>Open</p><p>Closed</p></main>",
  },
  {
    layout: "split",
    tradeoff: "Compare both, less space",
    source: '<main class="flex gap-4"><p>Open</p> <p>Closed</p></main>',
  },
];

function answer(data) {
  askAgent.mockResolvedValueOnce({ text: JSON.stringify(data), imagesSkipped: false });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

async function bridge(test) {
  const calls = [];
  const context = {
    binding: { sessionId: "old-private" },
    nodes: [node],
    contextRevision: 7,
    references: [reference],
    renderComponents: [],
    memory: { preferences: [] },
    messages: [{ author: "member", body: "Compare issues" }],
    design: { tokens: "@theme { --color-ink: #123456; }", components: [] },
  };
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
  const origin = "http://127.0.0.1:" + server.address().port;
  const post = async (json, headers, status = 200) => {
    const response = await fetch(origin + "/api/agent/layouts", {
      method: "POST",
      headers: {
        origin,
        referer: origin + "/f/" + fileId,
        "content-type": "application/json",
        ...headers,
      },
      body: JSON.stringify(json),
    });
    const data = await response.json();

    expect(response.status, data.error).toBe(status);

    return data;
  };

  try {
    await test({
      post,
      calls,
      context,
      origin,
      reject: (json, headers) => post(json, headers, 400),
    });
  } finally {
    server.close();
  }
}

it("requires a local file page, at most one frame and a strict agent reply", () =>
  bridge(async ({ reject, post, origin, context, calls }) => {
    await post(request, { origin: "null" }, 403);
    await post(request, { referer: origin + "/s/view" }, 403);
    await reject({ ...request, targets: [target, { id: "other", rev: 1 }] });
    await reject({ ...request, ops: [] });
    await reject({ ...request, state: "Empty" });
    await reject({ ...request, element: { offset: 0, tag: "p" } });
    await reject({ ...request, targets: [{ ...target, source: "forged" }] });
    expect(calls).toHaveLength(0);
    context.nodes = [{ ...node, kind: "component" }];
    await reject(request);
    expect(askAgent).not.toHaveBeenCalled();
    context.nodes = [node];

    for (const data of [
      { options, frame },
      { options: options.slice(1) },
      { options, changes: [] },
    ]) {
      answer(data);
      await reject(request);
    }

    expect(calls.every((call) => call.action === "read")).toBe(true);
  }));

const chromium = it.skipIf(!localChromium());

chromium(
  "previews without edits, then commits only the chosen source once at the original revisions",
  () =>
    bridge(async ({ post, reject, calls }) => {
      answer({ options });
      const { id, options: previews } = await post(request);

      expect(previews).toHaveLength(2);
      expect(previews[0].screenshot).toMatch(/^\/9j/);
      expect(previews[1]).not.toHaveProperty("source");
      expect(withAgent.mock.calls[0][0]).toMatchObject({
        model: "model-a",
        effort: "medium",
        binding: { sessionId: "old-private" },
      });
      expect(askAgent).toHaveBeenCalledWith(expect.stringContaining("--color-ink"), [reference]);
      expect(askAgent.mock.calls[0][0]).not.toContain("old-private");
      expect(calls.map((call) => call.action)).toEqual(["read"]);
      const choice = { id, fileId, action: "choose", index: 1 };

      await reject({ ...choice, source: "<div>Forged</div>" });
      await post({ ...choice, fileId: crypto.randomUUID() }, {}, 403);
      await post(choice);
      await reject(choice);
      expect(askAgent).toHaveBeenCalledTimes(1);
      expect(calls.map((call) => call.action)).toEqual(["read", "read", "apply"]);
      expect(calls[2]).toMatchObject({
        binding: { sessionId: "new-private" },
        model: "model-a",
        effort: "medium",
        revision: 1,
        targets: [target],
        contextRevision: 7,
        frames: [],
        changes: [{ ...target, source: options[1].source }],
      });
    }),
  20000,
);

chromium(
  "discards new frames on cancellation, stale context, changed references or expiry",
  () =>
    bridge(async ({ post, reject, context, calls }) => {
      context.nodes = [];
      const start = async () => {
        answer({ frame, options });
        const { id } = await post({ ...request, targets: [] });

        return { fileId, id, action: "choose", index: 0 };
      };

      const cancelled = await start();

      await post({ fileId, id: cancelled.id, action: "cancel" });
      await reject(cancelled);
      const stale = await start();

      context.contextRevision++;
      await reject(stale);
      const changed = await start();

      context.references = [{ ...reference, notes: "Changed" }];
      await reject(changed);
      const expired = await start();

      vi.spyOn(Date, "now").mockReturnValue(Date.now() + 700000);
      await reject(expired);
      expect(calls.every((call) => call.action === "read")).toBe(true);
    }),
  30000,
);

chromium(
  "blocks cosmetic duplicates, changed data and QA failures before any choice",
  () =>
    bridge(async ({ reject, calls }) => {
      for (const [source, reason] of [
        [options[0].source.replace("<main>", '<main class="p-5">'), "similar"],
        [options[1].source.replace("Open", "Done"), "content"],
        [options[1].source.replace("flex", "flex w-[600px]"), "overflow"],
      ]) {
        answer({ options: [options[0], { ...options[1], source }] });
        expect((await reject(request)).error).toContain(reason);
      }

      expect(calls.every((call) => call.action === "read")).toBe(true);
    }),
  30000,
);
