import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { emptyBrand, type Actor, type Op, type ServerMsg } from "../shared/types";
import { staleRule } from "../shared/memory";
import { foundations } from "../shared/design-system";

vi.mock("cloudflare:workers", () => ({ DurableObject: class { constructor(readonly ctx: DurableObjectState, readonly env: Env) {} } }));
vi.mock("@cloudflare/puppeteer", () => ({ default: {} }));
const rooms = vi.hoisted(() => new Map<string, unknown>());
vi.mock("./data", async (original) => ({ ...await original<typeof import("./data")>(), room: (_env: Env, id: string) => rooms.get(id) }));
import { FileRoom } from "./room";

const databases: DatabaseSync[] = [];
afterEach(() => { for (const db of databases.splice(0)) db.close(); rooms.clear(); });
const member: Actor = { id: "alice", name: "Alice", avatar: null };
function fixture(id = "file") {
  const db = new DatabaseSync(":memory:"); databases.push(db);
  const sql = { exec(query: string, ...args: (string | number | null)[]) {
    let rows: unknown[] = [];
    if (!args.length && query.includes(";")) db.exec(query);
    else { const stmt = db.prepare(query); if (stmt.columns().length) rows = stmt.all(...args); else stmt.run(...args); }
    return { toArray: () => rows, [Symbol.iterator]: () => rows[Symbol.iterator]() };
  } };
  const pending: Promise<unknown>[] = [], broadcasts: ServerMsg[] = [];
  const alarm = vi.fn();
  const ctx = { storage: { sql, getAlarm: async () => null, setAlarm: alarm, transactionSync<T>(fn: () => T) {
    db.exec("SAVEPOINT write");
    try { const result = fn(); db.exec("RELEASE write"); return result; }
    catch (e) { db.exec("ROLLBACK TO write; RELEASE write"); throw e; }
  } }, getWebSockets: () => [], waitUntil: (p: Promise<unknown>) => pending.push(p) } as unknown as DurableObjectState;
  const env = { FILES: { delete: async () => {} }, DB: { prepare: () => ({ bind: () => ({ run: async () => {}, first: async () => ({ name: "FraxNet" }), all: async () => ({ results: id === "library" ? [{ id: "product" }] : [] }) }) }) } } as unknown as Env;
  const wake = () => {
    const room = new FileRoom(ctx, env);
    Object.assign(room, { broadcast: (m: ServerMsg) => broadcasts.push(m) });
    rooms.set(id, room); return room;
  };
  const room = wake(), page = room.pages()[0]!;
  const apply = async (ops: Op[]) => { await room.apply(id, "https://sharpner.example", ops, member); while (pending.length) await Promise.all(pending.splice(0)); };
  return { room, page, db, apply, wake, alarm, broadcasts };
}

describe("Design System page persistence", () => {
  it("keeps token cascade order when sheets are regrouped or edited, including after hibernation", async () => {
    const { room, page, apply, wake } = fixture();
    await apply([
      { t: "node.put", id: "base", node: { pageId: page.id, kind: "tokens", name: "Base", source: "@theme { --color-primary: blue; }" } },
      { t: "node.put", id: "override", node: { pageId: page.id, kind: "tokens", name: "Override", source: "@theme { --color-primary: purple; }" } },
      { t: "node.put", id: "foundations", node: { pageId: page.id, kind: "section", name: "02 · Foundations" } },
    ]);
    await apply([{ t: "node.put", id: "base", node: { parentId: "foundations", order: 20 } }]);
    expect(foundations(room.ownDesignSystem().tokens).vars.light!["--color-primary"]).toBe("purple");
    await apply([{ t: "node.put", id: "base", node: { source: "@theme { --color-primary: green; }" } }]);
    expect(foundations(wake().ownDesignSystem().tokens).vars.light!["--color-primary"]).toBe("purple");
  });

  it("patches Brand per file, broadcasts it, and preserves it across hibernation and page deletion", async () => {
    const { room, page, apply, wake, alarm, broadcasts } = fixture();
    expect(room.brand()).toEqual(emptyBrand());
    await apply([{ t: "brand.set", brand: { name: "FraxNet", logoUrl: "/a/logo.png", voice: ["Plain verbs"] } }]);
    await apply([{ t: "brand.set", brand: { guidelines: "Paper, ink and cobalt." } }]);
    expect(room.brand()).toEqual({ name: "FraxNet", logoUrl: "/a/logo.png", voice: ["Plain verbs"], guidelines: "Paper, ink and cobalt." });
    expect(broadcasts.at(-1)).toMatchObject({ type: "sync", brand: room.brand() });
    expect(wake().brand()).toEqual(room.brand());
    expect(alarm).not.toHaveBeenCalled();
    await apply([{ t: "page.put", page: { id: "other", name: "Other", sort: 1 } }, { t: "page.del", id: page.id }]);
    expect(room.brand().name).toBe("FraxNet");
    await apply([{ t: "brand.set", brand: { logoUrl: "", voice: [] } }]);
    expect(room.brand()).toMatchObject({ name: "FraxNet", voice: [], logoUrl: "" });
  });

  it("chooses at most one Design System page, keeps nodes on conversion and preserves kind on stale renames", async () => {
    const { room, page, apply, wake } = fixture();
    await apply([{ t: "node.put", id: "screen", node: { pageId: page.id, name: "Existing", source: "<p>Keep me</p>" } }, { t: "page.put", page: { ...page, kind: "design-system" } }]);
    expect(room.pages()[0]!.kind).toBe("design-system");
    await apply([{ t: "page.put", page: { id: page.id, name: "Renamed", sort: page.sort } }]);
    expect(wake().pages()[0]).toMatchObject({ name: "Renamed", kind: "design-system" });
    await apply([{ t: "page.put", page: { id: "second", name: "System", sort: 1, kind: "design-system" } }]);
    expect(room.pages().filter((p) => p.kind === "design-system").map((p) => p.id)).toEqual(["second"]);
    expect(room.node("screen")).toMatchObject({ pageId: page.id, source: "<p>Keep me</p>" });
    await apply([{ t: "page.put", page: { id: "second", name: "System", sort: 1, kind: "canvas" } }]);
    expect(room.pages().some((p) => p.kind === "design-system")).toBe(false);
  });

  it("rolls back invalid Brand and page kinds atomically", async () => {
    const { room, page, apply } = fixture();
    await apply([{ t: "page.put", page: { ...page, kind: "design-system" } }]);
    for (const invalid of [{ t: "brand.set", brand: { logoUrl: "javascript:alert(1)" } }, { t: "brand.set", brand: { voice: "bad" } }, { t: "page.put", page: { id: "invalid", name: "Bad", sort: 1, kind: "other" } }]) {
      await expect(apply([{ t: "brand.set", brand: { name: "Should roll back" } }, invalid as Op])).rejects.toThrow();
      expect(room.brand()).toEqual(emptyBrand());
      expect(room.pages().filter((p) => p.kind === "design-system")).toHaveLength(1);
    }
  });

  it("exports a library's own Brand and registered primitives and updates dependents without thumbnail invalidation", async () => {
    const library = fixture("library"), product = fixture("product");
    product.db.prepare("INSERT INTO meta (k,v) VALUES ('libraryId','library')").run();
    await library.apply([{ t: "brand.set", brand: { name: "FraxNet" } }, { t: "page.put", page: { ...library.page, kind: "design-system" } },
      { t: "node.put", id: "button", node: { pageId: library.page.id, kind: "component", name: "Button/Default", source: "<button>Go</button>" } },
      { t: "page.put", page: { id: "feature", name: "Feature", sort: 1 } }, { t: "node.put", id: "feature", node: { pageId: "feature", kind: "component", name: "Trade/Form", source: "<div>Form</div>" } }]);
    expect(library.room.catalog().primitives.map((n) => n.id)).toEqual(["button"]);
    expect((await product.room.designSystem()).components).toHaveLength(2);
    product.broadcasts.length = 0;
    const rev = library.room.node("button")!.rev;
    await library.apply([{ t: "brand.set", brand: { voice: ["Direct"] } }]);
    const message = product.broadcasts.find((m) => m.type === "library");
    expect(message).toMatchObject({ type: "library", library: { name: "FraxNet", catalog: { brand: { name: "FraxNet", voice: ["Direct"] }, pageId: library.page.id, primitives: [{ id: "button" }] } } });
    expect(library.room.node("button")!.rev).toBe(rev);
    await library.apply([{ t: "node.put", id: "feature", node: { pageId: library.page.id } }]);
    expect(library.room.catalog().primitives).toHaveLength(2);
  });
  it("re-renders only users of the edited component's exact tag", async () => {
    const { room, page, apply } = fixture();
    await apply([
      { t: "node.put", id: "tab", node: { pageId: page.id, kind: "component", name: "Tab", source: "<button>{{label}}</button>" } },
      { t: "node.put", id: "tabs", node: { pageId: page.id, kind: "component", name: "Tabs", source: "<div><slot></slot></div>" } },
      { t: "node.put", id: "bar", node: { pageId: page.id, kind: "component", name: "Toolbar", source: "<nav><x-tab label=\"A\"></x-tab></nav>" } },
      { t: "node.put", id: "uses-tabs", node: { pageId: page.id, kind: "frame", source: "<x-tabs></x-tabs>" } },
      { t: "node.put", id: "uses-tab", node: { pageId: page.id, kind: "frame", source: "<X-Tab label=\"One\"></X-Tab>" } },
      { t: "node.put", id: "uses-bar", node: { pageId: page.id, kind: "frame", source: "<x-toolbar></x-toolbar>" } },
    ]);
    const rev = (id: string) => room.node(id)!.rev;
    const before = { tabs: rev("uses-tabs"), tab: rev("uses-tab"), bar: rev("uses-bar") };
    await apply([{ t: "node.put", id: "tab", node: { source: "<button class=\"px-4\">{{label}}</button>" } }]);
    expect(rev("uses-tabs")).toBe(before.tabs);
    expect(rev("uses-tab")).toBe(before.tab + 1);
    expect(rev("uses-bar")).toBe(before.bar + 1);
  });
});

describe("Chat memory", () => {
  const base = { version: 1, action: "save", origin: "member", pageId: null, source: null,
    rule: { key: "rowHeight", value: 40 } } as const;

  it("keeps explicit choices across wakes, scopes them by page and rejects concurrent changes", async () => {
    const { room, apply, wake, page } = fixture("project");
    const other = fixture("unrelated");

    await apply([{ t: "page.put", page: { id: "second", name: "Bugs", sort: 2 } }]);
    const read = async (pageId: string) => (await wake().chatContext({
      pageId, targets: [], messages: [{ author: "member", body: "Try a spacious board this time" }],
    })).context.memory.preferences;

    expect(await read(page.id)).toEqual([]);
    const save = { ...base, revision: (await room.memory()).revision };
    const [first, concurrent] = await Promise.all([room.updateMemory(save), room.updateMemory(save)]);

    expect(concurrent).toBeNull();
    expect((await other.room.memory()).preferences).toEqual([]);
    const revision = first!.revision;

    expect(await room.updateMemory({ ...save, revision, pageId: "missing" })).toBeNull();
    expect(await room.updateMemory({ ...save, revision, source: { id: "foreign", rev: 1 } })).toBeNull();
    await expect(room.updateMemory({ ...save, revision })).rejects.toThrow("already exists");
    const id = first!.preferences[0]!.id;
    const second = (await room.updateMemory({ ...save, revision, pageId: page.id, rule: { key: "rowHeight", value: 52 } }))!;
    const edited = (await wake().updateMemory({ ...save, revision: second.revision, id, rule: { key: "rowHeight", value: 36 } }))!;

    expect((await read(page.id)).map((p) => p.rule.value)).toEqual([52]);
    expect((await read("second")).map((p) => p.rule.value)).toEqual([36]);
    expect(await room.updateMemory({ version: 1, action: "forget", revision, id })).toBeNull();
    await room.updateMemory({ version: 1, action: "forget", revision: edited.revision, id });
    expect(await read("second")).toEqual([]);
    expect((await wake().memory()).preferences).toHaveLength(1);
  });

  it("discovers resolved components on a blank page without importing library memory or editable targets", async () => {
    const library = fixture("library"), file = fixture("product");

    await library.apply([
      { t: "brand.set", brand: { name: "Studio" } },
      { t: "node.put", id: "button", node: { pageId: library.page.id, kind: "component", name: "Button", source: "Shadowed" } },
      { t: "node.put", id: "toolbar", node: { pageId: library.page.id, kind: "component", name: "Issue Toolbar", source: "<x-button label='Add'></x-button><slot/>" } },
      { t: "node.put", id: "tokens", node: { pageId: library.page.id, kind: "tokens", source: "--accent: blue" } },
    ]);
    await library.room.updateMemory({ ...base, revision: (await library.room.memory()).revision, reason: "Private" });
    await file.room.setLibrary("product", "library");
    const pageId = file.page.id;

    await file.apply([
      { t: "page.put", page: { id: "blank", name: "Bugs", sort: 2 } },
      { t: "brand.set", brand: { name: "Acme" } },
      { t: "node.put", id: "button", node: { pageId, kind: "component", name: "Button", description: "Primary action", source: "<button>{{label}}</button>" } },
      { t: "node.put", id: "draft", node: { pageId, kind: "frame", name: "Draft", source: "Never include" } },
      { t: "node.put", id: "approved", node: { pageId, kind: "frame", name: "Issues", source: "<x-issue-toolbar/>" + "x".repeat(8000) } },
    ]);
    file.room.approve("product", ["approved"], true, member);
    const input = { pageId: "blank", targets: [], messages: [{ author: "member", body: "Make an issue toolbar" }] };
    const current = file.wake();
    const { context } = await current.chatContext(input);

    expect(context.nodes).toEqual([]);
    expect(context.design).toMatchObject({ tokens: "--accent: blue", components: [
      { tag: "x-issue-toolbar" }, { tag: "x-button", html: "<button>{{label}}</button>" },
    ] });
    expect(context.memory).toMatchObject({
      brand: { name: "Acme" }, library: { brand: { name: "Studio" } }, preferences: [],
      catalog: [{ tag: "x-issue-toolbar", slot: true }, { tag: "x-button", props: ["label"], usage: "Primary action" }],
      examples: [{ id: "approved", truncated: true }],
    });
    expect(context.memory.examples[0]!.source).toHaveLength(6000);
    expect(JSON.stringify(context)).not.toMatch(/Never include|Shadowed|Private/);
    const source = { id: "approved", rev: current.node("approved")!.rev };

    expect(await current.updateMemory({ ...base, revision: context.contextRevision, source })).toBeTruthy();
    await library.apply([{ t: "node.put", id: "toolbar", node: { source: "<nav>Updated</nav>" } }]);
    const refreshed = await current.chatContext(input);

    expect(refreshed.memory.preferences[0]).toMatchObject({ status: staleRule });
    expect(refreshed.context.memory).toMatchObject({ preferences: [], examples: [] });
    expect(refreshed.context.design.components[0]!.html).toBe("<nav>Updated</nav>");
    expect(await current.updateMemory({ ...base, revision: refreshed.memory.revision, source })).toBeNull();
  });

  it("stops sending missing references and falls back to the file rule when a page exception goes stale", async () => {
    const { room, apply, page } = fixture();
    const pageId = page.id;

    await apply([
      { t: "node.put", id: "tokens", node: { pageId, kind: "tokens", source: "@theme { --color-ink: black; --color-moss: green }" } },
      { t: "node.put", id: "button", node: { pageId, kind: "component", name: "Button", source: "<button/>" } },
    ]);
    const input = { pageId, targets: [], messages: [] };
    const save = async (value: string, local = false) => room.updateMemory({ ...base, revision: (await room.memory()).revision,
      pageId: local ? pageId : null, origin: "design-dna", rule: { key: value.startsWith("--") ? "primaryColor" : "primaryAction", value } });

    expect(await save("--color-fake")).toBeNull();
    await save("--color-ink");
    await save("--color-moss", true);
    await save("x-button");
    const before = await room.chatContext(input);

    expect(before.context.memory.preferences.map((p) => p.rule.value)).toEqual(["x-button", "--color-moss"]);
    await apply([
      { t: "node.put", id: "tokens", node: { source: "@theme { --color-ink: black }" } },
      { t: "node.del", ids: ["button"] },
    ]);
    const after = await room.chatContext(input);

    expect(after.memory.preferences.map((p) => p.staleReason)).toEqual([undefined, "Token missing", "Component missing"]);
    expect(after.context.memory.preferences.map((p) => p.rule.value)).toEqual(["--color-ink"]);
  });
});
