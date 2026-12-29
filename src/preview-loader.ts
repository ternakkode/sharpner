import { MAX_BATCH_BYTES, MAX_BATCH_PREVIEWS, PREVIEW_BUNDLE_LENGTHS, PREVIEW_BUNDLE_VERSION } from "../shared/preview-bundle";
import { thumbnailUrl } from "../shared/thumbnail-url";

type PreviewGroup = { key: string; fileId: string; names: string[] };
type PendingPreview = {
  image: HTMLImageElement; url: string; group: PreviewGroup; decoded: (bitmap: ImageBitmap) => void;
  cancelled: boolean; batch?: PreviewBatch; resizeWidth?: number;
};
type PreviewBatch = { group: PreviewGroup; controller: AbortController; items: PendingPreview[]; timeout?: ReturnType<typeof setTimeout> };
type PreviewPayload = { previews: Map<string, Blob>; size: number };
type ReadyBatch = { size: number; retained: number };
type ReadyPreview = { blob: Blob; batch: ReadyBatch };

const MAX_READY_BYTES = 8 * MAX_BATCH_BYTES;
const MAX_INFLIGHT_BATCHES = 4;
const BATCH_TIMEOUT_MS = 15_000;

function previewGroup(fileId: string, names: string[]): PreviewGroup {
  return {
    key: `/a/${fileId}/bundle?version=${PREVIEW_BUNDLE_VERSION}&items=${encodeURIComponent(names.join(","))}`,
    fileId,
    names,
  };
}

// A Worker from before the binary format answers version 2 requests with JSON.
const fromBase64 = (Uint8Array as unknown as { fromBase64?: (text: string) => Uint8Array<ArrayBuffer> }).fromBase64;

function webpBlob(encoded: string) {
  let bytes: Uint8Array<ArrayBuffer>;
  if (fromBase64) bytes = fromBase64(encoded);
  else {
    const binary = atob(encoded);
    bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: "image/webp" });
}

async function readPreviewPayload(response: Response, group: PreviewGroup): Promise<PreviewPayload> {
  const urls = group.names.map((name) => `/a/${group.fileId}/t/${name}`);
  const previews = new Map<string, Blob>();
  const contentType = response.headers.get("content-type");
  if (contentType?.startsWith("application/json")) {
    const data = await response.json() as { previews: { url: string; data?: string }[] };
    const encoded = new Map(data.previews.map((preview) => [preview.url, preview.data]));
    let size = 0;
    for (const url of urls) {
      const value = encoded.get(url);
      if (!value) continue;
      const blob = webpBlob(value);
      size += blob.size;
      if (size > MAX_BATCH_BYTES) throw new Error("Preview batch too large");
      previews.set(url, blob);
    }
    return { previews, size };
  }

  const lengths = response.headers.get(PREVIEW_BUNDLE_LENGTHS)?.split(",");
  if (!lengths || lengths.length !== urls.length || !lengths.every((length) => /^\d{1,7}$/.test(length))) {
    throw new Error("Invalid preview batch lengths");
  }
  const sizes = lengths.map(Number);
  const size = sizes.reduce((total, bytes) => total + bytes, 0);
  if (size > MAX_BATCH_BYTES) throw new Error("Preview batch too large");
  const body = await response.blob();
  if (body.size !== size) throw new Error("Invalid preview batch size");
  let offset = 0;
  for (const [index, bytes] of sizes.entries()) {
    if (bytes > 0) previews.set(urls[index]!, body.slice(offset, offset + bytes, "image/webp"));
    offset += bytes;
  }
  return { previews, size };
}

/** Bounded transport for one admitted viewport preview set. Original images keep native loading. */
export class PreviewLoader {
  private groups = new Map<string, PreviewGroup>();
  private ready = new Map<string, ReadyPreview>();
  private readyBytes = 0;
  private failed = new Set<string>();
  private pending: PendingPreview[] = [];
  private batches = new Map<string, PreviewBatch>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  private readonly maxBatches: number;
  private readonly maxDecodes: number;
  private decoding = 0;
  private waiting = new Map<PendingPreview, Blob>();
  private readonly decode: (blob: Blob, resizeWidth?: number) => Promise<ImageBitmap>;

  constructor(options: { maxBatches?: number; maxDecodes?: number; decode?: (blob: Blob, resizeWidth?: number) => Promise<ImageBitmap> } = {}) {
    this.maxDecodes = options.maxDecodes ?? 16;
    this.maxBatches = Math.max(1, Math.min(MAX_INFLIGHT_BATCHES, options.maxBatches ?? MAX_INFLIGHT_BATCHES));
    // A detached image decodes on the main thread at its first drawImage; a bitmap is decoded before then.
    this.decode = options.decode ?? ((blob, resizeWidth) => resizeWidth
      ? createImageBitmap(blob, { resizeWidth, resizeQuality: "high" })
      : createImageBitmap(blob));
  }

  prepare = (urls: string[]) => {
    if (this.disposed) return;
    const previews = new Set(urls.filter((url) => thumbnailUrl.test(url)));
    if (previews.size === this.groups.size && [...previews].every((url) => this.groups.has(url))) return;
    // A preview keeps its group while it stays admitted, so a pan requests only what it newly admits.
    // Sorting the new immutable URLs keeps a view's first keys stable as priorities and completions change.
    const groups = new Map<string, PreviewGroup>();
    const files = new Map<string, { url: string; name: string }[]>();
    for (const url of [...previews].sort()) {
      const group = this.groups.get(url);
      if (group) {
        groups.set(url, group);
        continue;
      }
      const match = thumbnailUrl.exec(url)!;
      const entries = files.get(match[1]!) ?? [];
      entries.push({ url, name: match[2]! });
      files.set(match[1]!, entries);
    }
    for (const [fileId, entries] of files) {
      for (let start = 0; start < entries.length; start += MAX_BATCH_PREVIEWS) {
        const chunk = entries.slice(start, start + MAX_BATCH_PREVIEWS);
        const group = previewGroup(fileId, chunk.map((entry) => entry.name));
        for (const entry of chunk) groups.set(entry.url, group);
      }
    }
    this.groups = groups;
    for (const url of this.ready.keys()) if (!groups.has(url)) this.dropReady(url);
    const keys = new Set([...groups.values()].map((group) => group.key));
    for (const key of this.failed) if (!keys.has(key)) this.failed.delete(key);
  };

  /** A bundle preview arrives through `decoded` as a bitmap; any other preview loads into `image`. */
  load = (image: HTMLImageElement, url: string, decoded: (bitmap: ImageBitmap) => void, resizeWidth?: number): (() => void) => {
    const match = thumbnailUrl.exec(url);
    if (!match || this.disposed) {
      if (!this.disposed) image.src = url;
      return () => image.removeAttribute("src");
    }
    const group = this.groups.get(url) ?? previewGroup(match[1]!, [match[2]!]);
    const item: PendingPreview = { image, url, group, decoded, resizeWidth, cancelled: false };
    const ready = this.ready.get(url);
    if (ready) this.decodePreview(item, ready.blob);
    else if (this.failed.has(group.key)) image.src = url;
    else {
      // A preview that left and returned while its old group is on its way joins that request.
      const batch = this.batches.get(group.key) ?? this.inflightWith(group.fileId, match[2]!);
      if (batch) {
        item.batch = batch;
        batch.items.push(item);
      } else {
        this.pending.push(item);
        this.schedule();
      }
    }
    return () => {
      item.cancelled = true;
      this.waiting.delete(item);
      this.pending = this.pending.filter((candidate) => candidate !== item);
      image.removeAttribute("src");
      if (item.batch?.items.every((entry) => entry.cancelled)) item.batch.controller.abort();
    };
  };

  dispose() {
    this.disposed = true;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.pending = [];
    this.groups.clear();
    this.waiting.clear();
    this.ready.clear();
    this.readyBytes = 0;
    this.failed.clear();
    for (const batch of this.batches.values()) {
      clearTimeout(batch.timeout);
      batch.controller.abort();
    }
    this.batches.clear();
  }

  private schedule() {
    if (this.disposed || this.timer !== null || this.batches.size >= this.maxBatches || !this.pending.length) return;
    this.timer = setTimeout(() => { this.timer = null; this.flush(); }, 0);
  }

  private flush() {
    this.pending = this.pending.filter((item) => !item.cancelled);
    while (!this.disposed && this.batches.size < this.maxBatches && this.pending.length) {
      const group = this.pending[0]!.group;
      const items: PendingPreview[] = [];
      this.pending = this.pending.filter((item) => {
        if (item.group.key !== group.key) return true;
        items.push(item);
        return false;
      });
      const batch: PreviewBatch = { group, controller: new AbortController(), items };
      for (const item of items) item.batch = batch;
      this.batches.set(group.key, batch);
      batch.timeout = setTimeout(() => batch.controller.abort(), BATCH_TIMEOUT_MS);
      void this.fetchBatch(group, batch);
    }
  }

  private async fetchBatch(group: PreviewGroup, batch: PreviewBatch) {
    // New consumers can join this array while the request is in flight.
    const { controller, items } = batch;
    try {
      const response = await fetch(group.key, { signal: controller.signal, credentials: "omit" });
      if (!response.ok) throw new Error("Preview batch unavailable");
      const { previews, size } = await readPreviewPayload(response, group);
      controller.signal.throwIfAborted();
      const readyBatch: ReadyBatch = { size, retained: 0 };
      for (const name of group.names) {
        const url = `/a/${group.fileId}/t/${name}`;
        const blob = previews.get(url);
        if (!blob) this.failed.add(group.key);
        else if (this.groups.has(url)) {
          this.dropReady(url);
          this.ready.set(url, { blob, batch: readyBatch });
          readyBatch.retained++;
        }
      }
      // A slice can retain the whole response Blob, so account for a batch until its last slice leaves.
      if (readyBatch.retained > 0) this.readyBytes += size;
      for (const url of this.ready.keys()) {
        if (this.readyBytes <= MAX_READY_BYTES) break;
        this.dropReady(url);
      }
      for (const item of items) {
        if (this.disposed || item.cancelled) continue;
        const blob = previews.get(item.url);
        if (blob) this.decodePreview(item, blob);
        else item.image.src = item.url;
      }
    } catch {
      if (!controller.signal.aborted) this.failed.add(group.key);
      for (const item of items) {
        if (!this.disposed && !item.cancelled) item.image.src = item.url;
      }
    } finally {
      clearTimeout(batch.timeout);
      for (const item of items) item.batch = undefined;
      this.batches.delete(group.key);
      this.schedule();
    }
  }

  private inflightWith(fileId: string, name: string) {
    for (const batch of this.batches.values()) if (batch.group.fileId === fileId && batch.group.names.includes(name)) return batch;
    return undefined;
  }

  private dropReady(url: string) {
    const ready = this.ready.get(url);
    if (!ready) return;
    this.ready.delete(url);
    if (--ready.batch.retained === 0) this.readyBytes -= ready.batch.size;
  }

  private decodePreview(item: PendingPreview, blob: Blob) {
    // A cancelled createImageBitmap still consumes a decoder until it settles.
    // Keep that slot occupied across rapid viewport and page changes.
    if (this.decoding >= this.maxDecodes) {
      this.waiting.set(item, blob);
      return;
    }
    this.decoding++;
    void this.decodeOne(item, blob);
  }

  private async decodeOne(item: PendingPreview, blob: Blob) {
    let bitmap: ImageBitmap;
    try {
      bitmap = await this.decode(blob, item.resizeWidth);
    } catch {
      if (this.disposed || item.cancelled) return;
      // Fall back to the immutable URL, and send this group's retries there instead of refetching it.
      this.dropReady(item.url);
      this.failed.add(item.group.key);
      item.image.src = item.url;
      return;
    } finally {
      this.decoding--;
      const next = this.waiting.entries().next();
      if (!next.done) {
        const [item, blob] = next.value;
        this.waiting.delete(item);
        this.decodePreview(item, blob);
      }
    }
    // No cache entry will draw or release a bitmap that resolves after its load ended.
    if (this.disposed || item.cancelled) bitmap.close();
    else {
      // The thumbnail cache now owns the pixels. Only undecoded siblings need the bundle.
      this.dropReady(item.url);
      item.decoded(bitmap);
    }
  }
}
