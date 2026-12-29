import { once } from "node:events";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi, onTestFinished as registerCleanup } from "vitest";
import { localChat } from "./server";

async function setup(mode = "ok") {
  const bin = await mkdtemp(join(tmpdir(), "voice-test-"));

  await writeFile(
    join(bin, "codex"),
    `#!${process.execPath}
    if (process.env.MOBBIN_API_KEY) process.exit(1);
    const mode = ${JSON.stringify(mode)};
    const reply = (data) => console.log(JSON.stringify(data));
    const threadId = "private";
    const transcript = (role,text,thread=threadId)=>reply({method:"thread/realtime/transcript/done",params:{threadId:thread,role,text}});
    require("node:fs").writeFileSync(__dirname+"/pid",String(process.pid));
    require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
      const {id,method,params} = JSON.parse(line);
      if(method==="initialize") reply({id,result:{private:true}});
      if(method==="account/read") reply({id,result:{account:mode==="login"?null:{type:"chatgpt",email:"private"}}});
      if(method==="thread/start") {
        if(!params.ephemeral || !params.isolatedDynamicTools || params.dynamicTools.length || params.environments.length) process.exit(1);
        reply({id,result:{thread:{id:threadId,ephemeral:true},isolatedDynamicTools:mode!=="unsupported"}});
      }
      if(method==="thread/realtime/start"){
        if(params.includeStartupContext!==false || params.transport.type!=="websocket") process.exit(1);
        reply({id,result:{}});
        reply({method:"thread/realtime/started",params:{threadId}});
        transcript("user","before audio");
      }
      if(method==="thread/realtime/appendAudio"){
        transcript("assistant","private");
        transcript("user","private","other");
        transcript("user","Make it blue");
        transcript("user","duplicate");
      }
    });
  `,
    { mode: 0o700 },
  );
  vi.stubEnv("PATH", bin);
  vi.stubEnv("MOBBIN_API_KEY", "test-only");
  const server = createServer();

  localChat().configurePreviewServer({
    middlewares: { use: (handler) => server.on("request", handler) },
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  registerCleanup(async () => {
    vi.unstubAllEnvs();
    server.closeAllConnections();
    server.close();
    await rm(bin, { recursive: true, force: true });
  });
  const origin = `http://127.0.0.1:${server.address().port}`;

  function request(body, headers = {}, signal) {
    return fetch(origin + "/api/agent/voice", {
      method: "POST",
      headers: { origin, "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal,
    });
  }

  return { request, bin };
}

it("rejects foreign, sandboxed, forwarded and unbounded voice requests before starting Codex", async () => {
  const { request, bin } = await setup();

  for (const headers of [
    { origin: "null" },
    { origin: "https://example.com" },
    { forwarded: "for=example.com" },
    { "x-forwarded-host": "example.com" },
    { "content-type": "text/plain" },
  ])
    expect((await request({ start: true }, headers)).status).toBe(403);
  expect((await request({ start: true, method: "turn/start" })).status).toBe(400);
  expect((await request({ audio: "x".repeat(18000) })).status).toBe(400);
  await expect(readFile(join(bin, "pid"))).rejects.toMatchObject({ code: "ENOENT" });
});

it.each(["login", "unsupported"])(
  "fails closed with %s and discloses no CLI context",
  async (mode) => {
    const { request } = await setup(mode);
    const result = await (await request({ start: true })).json();

    expect(result.error).toContain(mode === "login" ? "login" : "isolated");
    expect(JSON.stringify(result)).not.toContain("private");
  },
);

it("relays one final member transcript, ignores the agent, and terminates on disconnect", async () => {
  const { request, bin } = await setup();
  const controller = new AbortController();
  const response = await request({ start: true }, {}, controller.signal);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  const first = JSON.parse((await reader.read()).value);

  expect(first).toEqual({ session: expect.any(String) });
  expect((await request({ start: true })).status).toBe(409);
  expect((await request({ ...first, audio: "invalid" })).status).toBe(400);
  expect((await request({ ...first, audio: "A".repeat(12800) })).status).toBe(204);
  expect(JSON.parse((await reader.read()).value)).toEqual({ text: "Make it blue" });
  expect((await reader.read()).done).toBe(true);
  await vi.waitFor(async () => {
    expect((await request({ start: true }, {}, controller.signal)).ok).toBe(true);
  });
  const pid = Number(await readFile(join(bin, "pid"), "utf8"));

  controller.abort();
  await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow());
});
