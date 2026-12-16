import { readFileSync, existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { embedKeys, hashString } from "../src/ner/spacy/hash";

const file = process.env.SPACY_TESTS ?? "/home/claude/work/hash_tests.json";
describe.skipIf(!existsSync(file))("spaCy hashes match the Python implementation", () => {
  const t = existsSync(file) ? JSON.parse(readFileSync(file, "utf-8")) : { strings: [], embed: [] };
  it("hashes strings like spaCy's hash_string", () => {
    for (const [w, h] of t.strings as Array<[string, string]>) expect(hashString(w).toString(), w).toBe(h);
  });
  it("hashes embedding keys like thinc", () => {
    for (const [id, seed, keys] of t.embed as Array<[string, number, number[]]>) expect(embedKeys(BigInt(id), seed)).toEqual(keys);
  });
});
