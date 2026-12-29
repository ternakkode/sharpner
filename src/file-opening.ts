import { previewCurrent } from "../shared/types";
import { api, type FileInfo, type User, type Workspace } from "./api";
import { Room } from "./room";
import { thumbnailSource } from "./thumbnail-cache";

export type FileMeta = { user: User; file: FileInfo; workspace: Workspace; files: { id: string; name: string }[]; shareToken: string | null };

/** Start the member requests while the editor downloads. The route owns both until it unmounts. */
function start(fileId: string) {
  const controller = new AbortController();
  const room = new Room(fileId);
  const meta = api<FileMeta>(`/files/${fileId}`, { signal: controller.signal });
  // The request can fail before the editor subscribes to the original promise.
  void meta.catch(() => room.close());

  // A single linked screen already has a destination. Fetch its small preview as soon
  // as the authorized snapshot arrives. The fitted camera still decides all promotions.
  const params = new URLSearchParams(location.search);
  const ids = params.getAll("node");
  const unsubscribe = room.subscribe(() => {
    if (room.status !== "open") return;
    unsubscribe();
    const node = ids.length === 1 && room.nodes.get(ids[0]!);
    if (!node || node.kind !== "frame" || !previewCurrent(node)) return;
    if (params.get("page") && params.get("page") !== node.pageId) return;
    const url = thumbnailSource(node);
    if (!url) return;
    const image = new Image();
    image.fetchPriority = "high";
    image.src = url;
  });
  return { room, meta, close() { unsubscribe(); controller.abort(); room.close(); } };
}

// A direct link can open its connection before React runs. A navigation or a failed
// editor download must not leave an unclaimed room sending presence in the background.
function prepare() {
  const fileId = typeof location !== "undefined" && location.pathname?.match(/^\/f\/([\w-]+)\/?$/)?.[1];
  if (!fileId) return;
  const session = start(fileId);
  const abandon = () => { release(); session.close(); };
  const timer = setTimeout(abandon, 15_000);
  const release = () => {
    clearTimeout(timer);
    removeEventListener("pagehide", abandon);
    removeEventListener("popstate", abandon);
    opening = undefined;
  };
  addEventListener("pagehide", abandon);
  addEventListener("popstate", abandon);
  return { fileId, session, release };
}

let opening = prepare();

export function openFile(fileId: string) {
  const pending = opening;
  if (!pending) return start(fileId);
  pending.release();
  if (pending.fileId === fileId) return pending.session;
  pending.session.close();
  return start(fileId);
}
