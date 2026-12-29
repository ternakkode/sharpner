import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Actor, Presence, ServerMsg } from "../shared/types";
import { PRESENCE_GRACE_MS, PRESENCE_SILENT_MS } from "../shared/presence";
import { ViewerAccess } from "./viewer-access";

vi.mock("cloudflare:workers", () => ({ DurableObject: class {} }));
import { FileRoom } from "./room";

const member: Actor = { id: "local-member", name: "Member", avatar: null };
const token = "A".repeat(43);
type Attachment = {
  cid: string; fileId: string; origin: string; actor: Actor; presence: Presence; seenAt: number; activeAt: number; suspectAt?: number;
  shareToken?: string;
};

beforeEach(() => vi.stubGlobal("WebSocket", { OPEN: 1 }));
afterEach(() => vi.unstubAllGlobals());

function socket(patch: Partial<Attachment> = {}) {
  let attachment: Attachment = {
    cid: "member", fileId: "file", origin: "https://sharpner.example", actor: member,
    presence: { pageId: null, selection: [], cursor: null }, seenAt: Date.now(), activeAt: Date.now(), ...patch,
  };
  const ws = {
    readyState: 1,
    deserializeAttachment: () => attachment,
    serializeAttachment: vi.fn((next: Attachment) => { attachment = next; }),
    send: vi.fn(),
    close: vi.fn(),
  };
  ws.close.mockImplementation(() => { ws.readyState = 2; });
  return ws;
}

function fixture(...sockets: ReturnType<typeof socket>[]) {
  // Exercise the real socket methods, without SQLite writes or a thumbnail browser.
  const room = Object.create(FileRoom.prototype) as FileRoom;
  const lookup = vi.fn(async () => ({ id: "file", workspace_id: "workspace" }));
  const apply = vi.fn(async () => {});
  const node = vi.fn((id: string) => ({ id, rev: 1, source: "<p>Saved design</p>" }));
  const acceptWebSocket = vi.fn((ws: ReturnType<typeof socket>) => sockets.push(ws));
  Object.assign(room, {
    ctx: { getWebSockets: () => sockets, acceptWebSocket },
    env: { DB: { prepare: () => ({ bind: () => ({ first: lookup }) }) } },
    viewerAccess: new ViewerAccess(),
    apply,
    sql: { exec: (_query: string, id: string) => ({ toArray: () => [node(id)] }) },
    libraryInfo: vi.fn(async () => null),
    pages: () => [], nodes: () => [], comments: () => [], approvals: () => [], meta: () => null, setMeta: vi.fn(),
  });
  const broadcast = (msg: ServerMsg) => (room as unknown as { broadcast(msg: ServerMsg): void }).broadcast(msg);
  return { room, lookup, apply, node, acceptWebSocket, broadcast };
}

describe("FileRoom member sockets", () => {
  it("does not allow presence payloads to impersonate another member in the avatar stack", async () => {
    const ws = socket();
    const { room } = fixture(ws);
    await room.webSocketMessage(ws as unknown as WebSocket, JSON.stringify({ type: "presence", presence: {
      pageId: "screens", selection: [], cursor: null, id: "forged", name: "Someone else", avatar: "https://example.test/forged", agent: true,
    } }));
    expect(room.peers()).toEqual([{ ...member, cid: "member", pageId: "screens", selection: [], cursor: null }]);
    await room.webSocketMessage(ws as unknown as WebSocket, JSON.stringify({ type: "presence", presence: { pageId: "screens", selection: [], cursor: { x: "invalid", y: 4 } } }));
    expect(room.peers()[0]!.cursor).toBeNull();
  });

  it("drops a browser that went silent, so agents and peers no longer see it", () => {
    const gone = socket({ cid: "laptop", seenAt: 0, suspectAt: Date.now() - PRESENCE_GRACE_MS }), here = socket({ cid: "desktop" });
    const { room } = fixture(gone, here);
    expect(room.peers().map((p) => p.cid)).toEqual(["desktop"]);
    expect(gone.close).toHaveBeenCalled();
    expect(here.send).toHaveBeenCalledWith(JSON.stringify({ type: "peer.leave", cid: "laptop" }));
  });

  it("gives a silent browser time to speak, because a computer that slept looks the same", async () => {
    const ws = socket({ seenAt: Date.now() - PRESENCE_SILENT_MS });
    const { room } = fixture(ws);
    expect(room.peers()).toHaveLength(1);
    expect(ws.deserializeAttachment().suspectAt).toBeDefined();
    await room.webSocketMessage(ws as unknown as WebSocket, JSON.stringify({ type: "presence", presence: { pageId: null, selection: [], cursor: null }, idleMs: 0 }));
    expect(ws.deserializeAttachment().suspectAt).toBeUndefined();
    expect(ws.close).not.toHaveBeenCalled();
  });

  it("lists the browser used last first, also after an unused one reconnects", async () => {
    const laptop = socket({ cid: "laptop", activeAt: 0, seenAt: Date.now() - 1000 }), desktop = socket({ cid: "desktop", activeAt: Date.now() - 1000 });
    const { room } = fixture(laptop, desktop);
    const say = (presence: Presence, idleMs: number) => room.webSocketMessage(laptop as unknown as WebSocket, JSON.stringify({ type: "presence", presence, idleMs }));
    const before = laptop.deserializeAttachment().seenAt;
    await say({ pageId: null, selection: [], cursor: null }, 60_000);
    expect(laptop.deserializeAttachment().seenAt).toBeGreaterThan(before);
    expect(desktop.send).not.toHaveBeenCalled();
    expect(room.peers().map((p) => p.cid)).toEqual(["desktop", "laptop"]);
    await say({ pageId: "page", selection: [], cursor: null }, 60_000);
    expect(room.peers().map((p) => p.cid)).toEqual(["desktop", "laptop"]);
    await say({ pageId: "page", selection: ["frame"], cursor: null }, 0);
    expect(desktop.send).toHaveBeenCalled();
    expect(room.peers().map((p) => p.cid)).toEqual(["laptop", "desktop"]);
  });

  it("opens a member's socket with the file, and announces it to the others", async () => {
    const server = socket(), other = socket({ cid: "other" });
    const { room, acceptWebSocket } = fixture(other);
    vi.stubGlobal("WebSocketPair", class { 0 = {}; 1 = server; });
    // Node's Response does not implement Workers' 101 + webSocket response extension.
    vi.stubGlobal("Response", class { constructor(_body: unknown, readonly init: { status: number }) {} });
    await room.fetch(new Request("https://sharpner.example/ws", { headers: {
      upgrade: "websocket", "x-file": "file", "x-origin": "https://sharpner.example", "x-actor": JSON.stringify(member),
    } }));
    expect(acceptWebSocket).toHaveBeenCalledWith(server);
    expect(server.deserializeAttachment()).toMatchObject({ fileId: "file", actor: member });
    expect(JSON.parse(server.send.mock.calls[0]![0])).toMatchObject({ type: "init", peers: [{ cid: "other" }] });
    expect(JSON.parse(other.send.mock.calls[0]![0])).toMatchObject({ type: "peer", peer: { id: member.id } });
  });

  it("lets members read sources and appear as peers", async () => {
    const ws = socket();
    const { room } = fixture(ws);
    await room.webSocketMessage(ws as unknown as WebSocket, JSON.stringify({ type: "source", ids: ["node"] }));
    expect(JSON.parse(ws.send.mock.calls[0]![0])).toEqual({ type: "source", items: [{ id: "node", rev: 1, source: "<p>Saved design</p>" }] });
    expect(room.peers()).toEqual([{ ...member, pageId: null, selection: [], cursor: null, cid: "member" }]);
    expect(ws.close).not.toHaveBeenCalled();
  });

  it("refuses canvas edits from a member's browser and resyncs that tab", async () => {
    const ws = socket();
    const { room, apply } = fixture(ws);
    for (const ops of [[{ t: "node.put", id: "node", node: { x: 40, y: 80 } }], [{ t: "node.del", ids: ["node"] }], [{ t: "page.del", id: "page" }]]) {
      await room.webSocketMessage(ws as unknown as WebSocket, JSON.stringify({ type: "ops", ops }));
    }
    expect(apply).not.toHaveBeenCalled();
    expect(ws.send.mock.calls.map(([raw]) => JSON.parse(raw).type)).toEqual(["init", "init", "init"]);
    expect(ws.close).not.toHaveBeenCalled();
  });

  it("leaves closing sockets out of messages and peers", () => {
    const closing = socket({ cid: "closing" }), current = socket();
    closing.close();
    const { room, broadcast } = fixture(closing, current);
    broadcast({ type: "sync", nodeDels: ["node"], by: member });
    expect(closing.send).not.toHaveBeenCalled();
    expect(current.send).toHaveBeenCalledTimes(1);
    expect(room.peers().map((peer) => peer.cid)).toEqual(["member"]);
  });

  it("lets link viewers read sources without seeing members", async () => {
    const viewer = socket({ cid: "viewer", shareToken: token });
    const { room, broadcast } = fixture(viewer);
    await room.webSocketMessage(viewer as unknown as WebSocket, JSON.stringify({ type: "source", ids: ["node"] }));
    expect(JSON.parse(viewer.send.mock.calls[0]![0]).type).toBe("source");
    broadcast({ type: "sync", nodeDels: ["node"], by: member });
    expect(JSON.parse(viewer.send.mock.calls[1]![0])).toEqual({ type: "sync", nodeDels: ["node"], by: null });
    broadcast({ type: "activity", ids: ["node"], by: { ...member, agent: true } });
    expect(viewer.send).toHaveBeenCalledTimes(2);
    expect(room.peers()).toEqual([]);
    expect(viewer.close).not.toHaveBeenCalled();
  });
});
