export type SourceItem = { id: string; rev: number; source: string };

/** Bound source responses by encoded bytes, not just node count. A single large node stays intact. */
export function* sourceBatches(items: Iterable<SourceItem>, maxBytes = 128 * 1024): Generator<SourceItem[]> {
  const encoder = new TextEncoder();
  const envelope = encoder.encode(JSON.stringify({ type: "source", items: [] })).byteLength;
  let batch: SourceItem[] = [], size = envelope;
  for (const item of items) {
    // JSON in UTF-8 needs at least one byte per source code unit. Avoid encoding
    // a large frame twice when it already needs a message of its own.
    if (item.source.length >= maxBytes) {
      if (batch.length) yield batch;
      yield [item];
      batch = []; size = envelope;
      continue;
    }
    const bytes = encoder.encode(JSON.stringify(item)).byteLength;
    if (batch.length && size + bytes + 1 > maxBytes) {
      yield batch;
      batch = []; size = envelope;
    }
    size += bytes + (batch.length ? 1 : 0);
    batch.push(item);
    if (size >= maxBytes) { yield batch; batch = []; size = envelope; }
  }
  if (batch.length) yield batch;
}
