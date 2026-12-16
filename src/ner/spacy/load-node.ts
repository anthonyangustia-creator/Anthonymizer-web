import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { SpacyFiles } from "./model";

const buf = (p: string) => {
  const b = readFileSync(p);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer; // a fresh, 4-byte aligned copy
};

/** Load the exported model files from a folder (used by tests and the benchmark). */
export function loadSpacyFromDir(dir: string): SpacyFiles {
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf-8"));
  return {
    manifest,
    weights: buf(join(dir, "weights.bin")),
    vectors: buf(join(dir, manifest.vectors.file ?? "vectors.bin")),
    vectorKeys: buf(join(dir, "vector_keys.bin")),
    tokenizer: JSON.parse(readFileSync(join(dir, "tokenizer.json"), "utf-8")),
  };
}
