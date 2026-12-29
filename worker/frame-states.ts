import type { StateLink, StateTurn } from "../shared/frame-review";
import type { CanvasNode, Op } from "../shared/types";

export const STATE_SCHEMA = `CREATE TABLE IF NOT EXISTS frame_states (
  frameId TEXT PRIMARY KEY, originalId TEXT NOT NULL, originalRev INTEGER NOT NULL,
  state TEXT NOT NULL, UNIQUE(originalId, originalRev, state))`;

export function linkState(
  sql: SqlStorage,
  turn: StateTurn,
  ops: Op[],
  original: CanvasNode | undefined,
  designRev: string,
): void {
  if (designRev !== turn.designRev)
    throw new Error("The design system changed. Review the frame again.");

  const [op] = ops;

  if (
    original?.kind !== "frame" ||
    ops.length !== 1 ||
    op?.t !== "node.put" ||
    op.node.kind !== "frame" ||
    op.node.pageId !== original.pageId ||
    sql.exec("SELECT 1 FROM nodes WHERE id = ?", op.id).toArray().length
  )
    throw new Error("A state must be a new frame on the same page.");

  const existing = sql
    .exec(
      "SELECT 1 FROM frame_states WHERE originalId = ? AND originalRev = ? AND state = ?",
      original.id,
      original.rev,
      turn.state,
    )
    .toArray();

  if (existing.length) throw new Error("This state already exists. Review the frame again.");

  sql.exec(
    "INSERT INTO frame_states VALUES (?, ?, ?, ?)",
    op.id,
    original.id,
    original.rev,
    turn.state,
  );
}

export function stateLinks(sql: SqlStorage, id: string): StateLink[] {
  return sql
    .exec<StateLink>(
      "SELECT * FROM frame_states WHERE originalId = ? OR frameId = ? ORDER BY originalRev DESC",
      id,
      id,
    )
    .toArray();
}
