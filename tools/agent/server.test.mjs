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
    const request = async (headers, path = "chat") =>
      (
        await fetch(origin + "/api/agent/" + path, {
          method: "POST",
          headers: { "content-type": "application/json", ...headers },
          body: JSON.stringify({ command: "codex" }),
        })
      ).status;

    expect(await request({ origin }, "review")).toBe(400);
    expect(await request({ origin: "null" }, "review")).toBe(403);
    expect(await request({ origin })).toBe(400);
    expect(await request({})).toBe(403);
    expect(await request({ origin: "null" })).toBe(403);
    expect(await request({ origin: "https://example.com" })).toBe(403);
    expect(await request({ origin, "x-forwarded-for": "192.0.2.1" })).toBe(403);
  } finally {
    server.close();
  }
});
