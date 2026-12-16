import type { SpacyFiles } from "./model";

type Progress = (loaded: number, total: number) => void;

/** Fetch one model file, from the browser's cache when it is there. Files are cached after the first visit, so the download happens once. */
async function fetchCached(url: string, cache: Cache | null, onBytes: (n: number) => void): Promise<ArrayBuffer> {
  const hit = cache ? await cache.match(url) : undefined;
  if (hit) { const b = await hit.arrayBuffer(); onBytes(b.byteLength); return b; }
  const res = await fetch(url, { credentials: "omit" });
  if (!res.ok) throw new Error(`Could not load ${url} (${res.status})`);
  const reader = res.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (reader) {
    for (;;) { const { done, value } = await reader.read(); if (done) break; chunks.push(value); size += value.length; onBytes(value.length); }
  } else { const b = new Uint8Array(await res.arrayBuffer()); chunks.push(b); size = b.length; onBytes(size); }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  if (cache) { try { await cache.put(url, new Response(out.slice(), { headers: { "content-type": "application/octet-stream" } })); } catch { /* storage full or blocked: works without the cache */ } }
  return out.buffer;
}

/** Load the exported spaCy model from `base` (a folder URL ending in "/"). Total size is known from the manifest's file sizes when given. */
export async function loadSpacyFromUrl(base: string, onProgress?: Progress, expectedTotal = 25_500_000): Promise<SpacyFiles> {
  let cache: Cache | null = null;
  try { cache = await caches.open("anonymizer-model-v2"); } catch { cache = null; }
  let loaded = 0;
  const bump = (n: number) => { loaded += n; onProgress?.(loaded, expectedTotal); };
  const json = (b: ArrayBuffer) => JSON.parse(new TextDecoder().decode(b));
  const manifestBytes = await fetchCached(base + "manifest.json", cache, bump);
  const manifest = json(manifestBytes);
  const [tokenizer, weights, vectors, vectorKeys] = await Promise.all(["tokenizer.json", "weights.bin", manifest.vectors.file ?? "vectors.bin", "vector_keys.bin"].map((f) => fetchCached(base + f, cache, bump)));
  return { manifest, tokenizer: json(tokenizer), weights, vectors, vectorKeys };
}
