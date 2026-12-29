import { scopeDesign } from "../shared/component-scope";
import { renderedHtml, type DesignSystem, type Op } from "../shared/types";
import {
  versionLimit,
  type Comparison,
  type SavedNode,
  type Snapshot,
  type Version,
} from "../shared/versions";
import type { FileRoom } from "./room";

export const VERSION_SCHEMA = `CREATE TABLE IF NOT EXISTS versions (
  id TEXT PRIMARY KEY, summary TEXT NOT NULL, comparison TEXT NOT NULL, restored_at INTEGER)`;

const maxBytes = 1024 * 1024;

export const conflict =
  "A design or dependency changed since this turn. Compare the saved versions or ask Chat for a new edit.";
export const protectedFrame =
  "A new frame now has a pin or approval, or is the cover. Restore would remove it.";
export const missingVersion = "This version is no longer available.";

type Checkpoint = Comparison & { designRev: string | null; affected: [string, number][] };
type Restore = { ops: Op[]; check: (touched: Set<string>) => void };
type Capture = {
  room: Pick<FileRoom, "node" | "pages">;
  design: () => DesignSystem;
  designRev: () => string | null;
};

function snapshot({ room, design }: Capture, ids: string[]): Snapshot {
  const nodes: SavedNode[] = [];

  for (const id of ids) {
    const n = room.node(id);

    if (!n) continue;

    nodes.push({
      id,
      pageId: n.pageId,
      parentId: n.parentId,
      order: n.order,
      createdAt: n.createdAt,
      kind: n.kind,
      name: n.name,
      rev: n.rev,
      source: n.source,
      width: n.width,
      height: n.height,
      specimen: n.specimen,
      examples: n.examples,
      description: n.description,
    });
  }

  if (!nodes.length) return { nodes, design: { tokens: "", components: [] } };

  const system = design();
  const documents = nodes.map((n) => renderedHtml(n, n.source, system)).join("\n");

  return { nodes, design: scopeDesign(documents, system) };
}

export class VersionHistory {
  constructor(private sql: SqlStorage) {}

  list(): Version[] {
    return this.sql
      .exec<{ summary: string; restored_at: number | null }>(
        "SELECT summary, restored_at FROM versions ORDER BY rowid DESC",
      )
      .toArray()
      .map((row) => ({ ...(JSON.parse(row.summary) as Version), restoredAt: row.restored_at }));
  }

  get(id: string): (Checkpoint & Pick<Version, "restoredAt">) | null {
    const row = this.sql
      .exec<{ comparison: string; restored_at: number | null }>(
        "SELECT comparison, restored_at FROM versions WHERE id = ?",
        id,
      )
      .toArray()[0];

    return row
      ? { ...(JSON.parse(row.comparison) as Checkpoint), restoredAt: row.restored_at }
      : null;
  }

  capture(input: Capture, ops: Op[], agent: string): (touched: Set<string>) => void {
    const changedIds = new Set<string>();

    for (const op of ops) {
      if (op.t !== "node.put") throw new Error("Chat can only save design sources.");

      changedIds.add(op.id);
    }

    const ids = [...changedIds];
    const before = snapshot(input, ids);

    return (touched) => {
      const after = snapshot(input, ids);
      const changed = after.nodes.some(
        (node) => before.nodes.find((n) => n.id === node.id)?.source !== node.source,
      );

      if (!changed) return;

      const affected: Checkpoint["affected"] = [];

      if (touched.size > ids.length) {
        for (const { id, rev } of this.sql.exec<{ id: string; rev: number }>(
          "SELECT id, rev FROM nodes",
        )) {
          if (touched.has(id) && !changedIds.has(id)) affected.push([id, rev]);
        }
      }

      const comparison = JSON.stringify({
        before,
        after,
        designRev: input.designRev(),
        affected,
      } satisfies Checkpoint);

      if (new TextEncoder().encode(comparison).length > maxBytes)
        throw new Error(
          "This change exceeds the 1 MiB version limit. Nothing was applied. Ask for a smaller edit.",
        );

      const page = input.room.pages().find((p) => p.id === after.nodes[0]!.pageId)!;
      const id = crypto.randomUUID();
      const summary = {
        id,
        createdAt: Date.now(),
        agent,
        page: page.name,
        names: after.nodes.map((n) => n.name),
      };

      this.sql.exec(
        "INSERT INTO versions (id, summary, comparison) VALUES (?, ?, ?)",
        id,
        JSON.stringify(summary),
        comparison,
      );
      this.sql.exec(
        "DELETE FROM versions WHERE rowid NOT IN (SELECT rowid FROM versions ORDER BY rowid DESC LIMIT ?)",
        versionLimit,
      );
    };
  }

  restore(input: Capture, id: string): Restore {
    const saved = this.get(id);

    if (!saved) throw new Error(missingVersion);

    const { before, after, affected, designRev } = saved;

    const ids = after.nodes.map((n) => n.id);

    if (
      saved.restoredAt !== null ||
      designRev !== input.designRev() ||
      JSON.stringify(snapshot(input, ids)) !== JSON.stringify(after)
    )
      throw new Error(conflict);

    const allowed = new Set(ids);

    if (affected.length) {
      const revisions = new Map(affected);

      for (const node of this.sql.exec<{ id: string; rev: number }>("SELECT id, rev FROM nodes")) {
        if (revisions.get(node.id) === node.rev) allowed.add(node.id);
      }

      if (allowed.size !== ids.length + affected.length) throw new Error(conflict);
    }

    const ops = after.nodes.map((node): Op => {
      const old = before.nodes.find((n) => n.id === node.id);

      if (old) return { t: "node.put", id: node.id, node: { source: old.source } };

      if (
        node.kind !== "frame" ||
        this.sql
          .exec(
            `SELECT 1 FROM approvals WHERE node_id = ?
         UNION ALL SELECT 1 FROM comment_threads WHERE node_id = ?
         UNION ALL SELECT 1 FROM meta WHERE k = 'coverNodeId' AND v = ? LIMIT 1`,
            node.id,
            node.id,
            node.id,
          )
          .toArray().length
      )
        throw new Error(protectedFrame);

      return { t: "node.del", ids: [node.id] };
    });

    this.sql.exec("UPDATE versions SET restored_at = ? WHERE id = ?", Date.now(), id);

    return {
      ops,
      check(touched) {
        for (const nodeId of touched) if (!allowed.has(nodeId)) throw new Error(conflict);
      },
    };
  }
}
