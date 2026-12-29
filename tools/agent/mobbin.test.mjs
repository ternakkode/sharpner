import { once } from "node:events";
import { createServer } from "node:http";
import { afterEach, expect, it, vi } from "vitest";
import { localChat } from "./server";

const fileId = crypto.randomUUID();
const body = { action: "search", fileId, platform: "web", query: "Issue list" };
const key = "synthetic-secret";
const link = "https://mobbin.com/screens/one";
const screen = {
  app_name: "Example",
  mobbin_url: link,
  platform: "web",
  image: { url: "https://cdn.example.com/temporary" },
};
const fetchLocal = globalThis.fetch;
let server;

afterEach(() => {
  server.close();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function fixture() {
  server = createServer();
  localChat().configureServer({ middlewares: { use: (handler) => server.on("request", handler) } });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;
  const upstream = vi.fn();

  vi.stubGlobal("fetch", upstream);
  vi.stubEnv("MOBBIN_API_KEY", key);

  function send(input = body, headers = {}) {
    return fetchLocal(origin + "/api/agent/mobbin", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin,
        referer: origin + "/f/" + fileId,
        ...headers,
      },
      body: JSON.stringify(input),
    });
  }

  return { send, upstream, origin };
}

it("requires a local file page, a key and membership before making any search", async () => {
  const { send, upstream, origin } = await fixture();

  for (const headers of [
    { origin: "null" },
    { origin: "" },
    { "x-forwarded-host": "attacker" },
    { referer: origin + "/s/viewer" },
  ]) {
    expect((await send(body, headers)).ok).toBe(false);
  }

  expect((await send({ ...body, platform: "android" })).ok).toBe(false);
  vi.stubEnv("MOBBIN_API_KEY", "");
  expect(await (await send()).json()).toEqual({ enabled: false });
  expect(upstream).not.toHaveBeenCalled();
  vi.stubEnv("MOBBIN_API_KEY", key);
  upstream.mockResolvedValueOnce(new Response("", { status: 404 }));
  expect((await send()).ok).toBe(false);
  expect(upstream).toHaveBeenCalledTimes(1);
  expect(upstream.mock.calls[0][0]).toBe(origin + "/api/files/" + fileId + "/members");
});

it("forwards only explicit standard searches and returns only valid Mobbin links", async () => {
  const { send, upstream } = await fixture();
  const member = () => upstream.mockResolvedValueOnce(Response.json({ members: [] }));

  member();
  expect(await (await send({ action: "status", fileId })).json()).toEqual({ enabled: true });
  expect(upstream).toHaveBeenCalledTimes(1);
  member().mockResolvedValueOnce(Response.json({ screens: [screen] }));
  expect(await (await send()).json()).toEqual({
    enabled: true,
    screens: [{ app: "Example", link }],
  });
  const [url, options] = upstream.mock.calls.at(-1);

  expect(url).toBe("https://api.mobbin.com/v1/screens/search");
  expect(options).toMatchObject({
    method: "POST",
    redirect: "error",
    headers: { authorization: "Bearer " + key },
  });
  expect(JSON.parse(options.body)).toEqual({
    query: body.query,
    platform: "web",
    limit: 6,
    mode: "standard",
  });

  for (const response of [
    new Response(key, { status: 401 }),
    Response.json({ screens: [{ ...screen, mobbin_url: "https://mobbin.com.evil.test/" }] }),
    Response.json({ unexpected: key }),
    Response.json({ screens: [{ ...screen, app_name: key }] }),
  ]) {
    member().mockResolvedValueOnce(response);
    const result = await send();

    expect(result.ok).toBe(false);
    expect(await result.text()).not.toContain(key);
  }
});
