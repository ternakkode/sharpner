import { createServer } from "node:http";
import { once } from "node:events";
import { expect, it } from "vitest";
import { localChat } from "./server";

it("admits only a same-origin local editor and never runs a command supplied by the page", async () => {
  const server = createServer();
  const plugin = localChat();

  plugin.configureServer({ middlewares: { use: (handler) => server.on("request", handler) } });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  try {
    const origin = `http://127.0.0.1:${server.address().port}`;
    const request = async (headers, body = { command: "codex" }, path = "chat") =>
      (
        await fetch(origin + "/api/agent/" + path, {
          method: "POST",
          headers: { "content-type": "application/json", ...headers },
          body: JSON.stringify(body),
        })
      ).status;

    const fileId = "ff44229a-8180-4318-80a7-30cd840b140b";
    const turn = {
      fileId,
      pageId: "page",
      threadId: "chat",
      revision: 1,
      provider: "codex",
      targets: [{ id: "a", rev: 1 }],
      element: { tag: "button", offset: 0, patch: { text: "Hello" } },
    };

    expect(await request({ origin, referer: origin + "/s/view-only" }, turn)).toBe(403);
    expect(
      await request({ origin, referer: origin + "/f/" + fileId }, { ...turn, targets: [] }),
    ).toBe(400);
    expect(await request({ origin }, undefined, "review")).toBe(400);
    expect(await request({ origin: "null" }, undefined, "review")).toBe(403);
    expect(await request({ origin })).toBe(400);
    expect(await request({})).toBe(403);
    expect(await request({ origin: "null" })).toBe(403);
    expect(await request({ origin: "https://example.com" })).toBe(403);
    expect(await request({ origin, "x-forwarded-for": "192.0.2.1" })).toBe(403);

    const options = { fileId, provider: "claude" };
    const viewer = { origin, referer: origin + "/s/shared" };
    const local = { origin, referer: origin + "/f/" + fileId };

    expect(await request(viewer, options, "options")).toBe(403);
    expect(
      await request(viewer, {
        ...options,
        pageId: "p",
        threadId: "x",
        revision: 2,
        targets: [],
      }),
    ).toBe(403);
    expect(await request(local, { ...options, sessionId: "foreign" }, "options")).toBe(400);
    expect(await request(local, { ...options, configId: "mode" }, "options")).toBe(400);
    expect(await request({ ...local, forwarded: "example" }, options, "options")).toBe(403);
  } finally {
    server.close();
  }
});
