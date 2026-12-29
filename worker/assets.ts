import { MAX_BATCH_BYTES, MAX_BATCH_PREVIEWS, PREVIEW_BUNDLE_LENGTHS, PREVIEW_BUNDLE_VERSION } from "../shared/preview-bundle";
import { thumbnailName } from "../shared/thumbnail-url";

function imageResponse(object: R2ObjectBody) {
  return new Response(object.body, { headers: {
    "content-type": object.httpMetadata?.contentType ?? "application/octet-stream",
    "cache-control": "public, max-age=31536000, immutable",
    "content-security-policy": "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox",
    "x-content-type-options": "nosniff",
    etag: object.httpEtag,
  } });
}

/** Asset URLs contain immutable object revisions and random IDs; they are public capabilities. */
export async function serveAsset(
  request: Request,
  bucket: R2Bucket,
  cache: Pick<Cache, "match" | "put">,
  ctx: Pick<ExecutionContext, "waitUntil">,
) {
  const url = new URL(request.url);
  // Queries do not select a different R2 object. Keep one edge entry for each immutable path.
  const key = new Request(`${url.origin}${url.pathname}`);
  const cached = await cache.match(key).catch(() => undefined);
  if (cached) {
    const response = new Response(cached.body, cached);
    response.headers.set("server-timing", 'asset;desc="edge-hit"');
    return response;
  }
  const obj = await bucket.get(url.pathname.slice(3));
  if (!obj) return new Response("Not Found", { status: 404 });
  const response = imageResponse(obj);
  ctx.waitUntil(cache.put(key, response.clone()).catch(() => {}));
  response.headers.set("server-timing", 'asset;desc="edge-miss"');
  return response;
}

const FILE_ID = /^[a-f0-9-]{36}$/i;
const MAX_CONCURRENT_PREVIEWS = 8;
const BASE64_CHUNK_SIZE = 16_384;

type PreviewBytes = { chunks: Uint8Array[]; size: number };

/** All readers in a batch consume the same budget, including incomplete previews. */
async function readPreviewBytes(body: ReadableStream<Uint8Array>, budget: { remaining: number }): Promise<PreviewBytes | undefined> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) return { chunks, size };
      const data = part.value;
      if (data.byteLength > budget.remaining) {
        // A tee'd cache stream may wait for its other reader before resolving cancellation.
        void reader.cancel().catch(() => {});
        return undefined;
      }
      budget.remaining -= data.byteLength;
      size += data.byteLength;
      chunks.push(data);
    }
  } finally {
    reader.releaseLock();
  }
}

function previewBase64(preview: PreviewBytes | undefined) {
  if (!preview) return undefined;
  const chunks: string[] = [];
  for (const data of preview.chunks) {
    for (let start = 0; start < data.length; start += BASE64_CHUNK_SIZE) {
      chunks.push(String.fromCharCode(...data.subarray(start, start + BASE64_CHUNK_SIZE)));
    }
  }
  return btoa(chunks.join(""));
}

/** An immutable bundle of existing thumbnail capabilities, with bounded R2 reads and response size. */
export async function servePreviewBatch(
  request: Request,
  fileId: string,
  bucket: R2Bucket,
  cache: Pick<Cache, "match" | "put">,
  ctx: Pick<ExecutionContext, "waitUntil">,
) {
  const url = new URL(request.url);
  const names = [...new Set((url.searchParams.get("items") ?? "").split(","))].sort();
  if (!FILE_ID.test(fileId) || names.length > MAX_BATCH_PREVIEWS || !names.every((name) => thumbnailName.test(name))) {
    return new Response("Invalid preview batch", { status: 400 });
  }
  const binary = url.searchParams.get("version") === PREVIEW_BUNDLE_VERSION;
  url.search = "";
  url.searchParams.set("version", binary ? PREVIEW_BUNDLE_VERSION : "1");
  url.searchParams.set("items", names.join(","));
  const key = new Request(url);
  const cached = await cache.match(key).catch(() => undefined);
  if (cached) {
    const response = new Response(cached.body, cached);
    response.headers.set("server-timing", 'asset;desc="edge-hit"');
    return response;
  }
  const previews: (PreviewBytes | undefined)[] = new Array(names.length).fill(undefined);
  const previewUrls = names.map((name) => `/a/${fileId}/t/${name}`);
  const budget = { remaining: MAX_BATCH_BYTES };
  let next = 0;
  let objectHits = 0;
  let r2Reads = 0;
  await Promise.all(Array.from({ length: Math.min(MAX_CONCURRENT_PREVIEWS, names.length) }, async () => {
    while (next < names.length) {
      const index = next++;
      const name = names[index]!;
      try {
        const assetKey = new Request(new URL(previewUrls[index]!, url.origin));
        let asset = await cache.match(assetKey).catch(() => undefined);
        if (asset?.status === 200) objectHits++;
        else {
          r2Reads++;
          const object = await bucket.get(`${fileId}/t/${name}`);
          if (!object) continue;
          if (object.size > budget.remaining) {
            void object.body.cancel().catch(() => {});
            continue;
          }
          asset = imageResponse(object);
          ctx.waitUntil(cache.put(assetKey, asset.clone()).catch(() => {}));
        }
        if (!asset.body) continue;
        previews[index] = await readPreviewBytes(asset.body, budget);
      } catch { /* The browser can retry this one image through its normal immutable URL. */ }
    }
  }));
  const complete = previews.every((preview) => binary ? Boolean(preview?.size) : preview !== undefined);
  const headers = new Headers({
    "cache-control": complete ? "public, max-age=31536000, immutable" : "no-store",
    "content-security-policy": "default-src 'none'; sandbox",
    "x-content-type-options": "nosniff",
  });
  let response: Response;
  if (binary) {
    headers.set("content-type", "application/octet-stream");
    headers.set(PREVIEW_BUNDLE_LENGTHS, previews.map((preview) => preview?.size ?? 0).join(","));
    const chunks = previews.flatMap((preview) => preview?.chunks ?? []);
    response = new Response(new Blob(chunks as BlobPart[]), { headers });
  } else {
    response = Response.json({
      version: 1,
      previews: previewUrls.map((url, index) => ({ url, data: previewBase64(previews[index]) })),
    }, { headers });
  }
  if (complete) ctx.waitUntil(cache.put(key, response.clone()).catch(() => {}));
  response.headers.set("server-timing", `asset;desc="edge-miss", objectCache;desc="${objectHits} hits", r2;desc="${r2Reads} reads"`);
  return response;
}
