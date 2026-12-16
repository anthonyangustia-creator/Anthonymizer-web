import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Tokenizer, prefixOf, suffixOf, wordShape } from "../src/ner/spacy/tokenizer";

const dir = process.env.SPACY_EXPORT ?? "/home/claude/work/export";
const corpus = process.env.CORPUS ?? "/home/claude/work/corpus";
const refFile = process.env.SPACY_REF ?? "/home/claude/work/ref_ner_only.json";
const have = existsSync(`${dir}/tokenizer.json`) && existsSync(refFile);

describe.skipIf(!have)("tokenizer and word attributes match spaCy on the 120-document corpus", () => {
  const tk = have ? new Tokenizer(JSON.parse(readFileSync(`${dir}/tokenizer.json`, "utf-8"))) : (undefined as never);
  const ref = have ? (JSON.parse(readFileSync(refFile, "utf-8")) as Record<string, { tokens: number[][]; attrs: string[][] }>) : {};
  it("finds the same tokens", () => {
    let bad = 0;
    const examples: string[] = [];
    for (const [name, r] of Object.entries(ref)) {
      const text = readFileSync(`${corpus}/${name}`, "utf-8");
      const mine = tk.tokenize(text).map((t) => [t.start, t.end]);
      if (JSON.stringify(mine) !== JSON.stringify(r.tokens)) {
        bad++;
        const n = Math.min(mine.length, r.tokens.length);
        let i = 0;
        while (i < n && mine[i][0] === r.tokens[i][0] && mine[i][1] === r.tokens[i][1]) i++;
        if (examples.length < 5) examples.push(`${name} token ${i}: mine ${JSON.stringify(text.slice(mine[i]?.[0], mine[i]?.[1]))} vs spaCy ${JSON.stringify(text.slice(r.tokens[i]?.[0], r.tokens[i]?.[1]))}`);
      }
    }
    expect(examples).toEqual([]);
    expect(bad).toBe(0);
  });
  it("computes the same NORM, PREFIX, SUFFIX and SHAPE hashes", () => {
    let bad = 0;
    const examples: string[] = [];
    for (const [name, r] of Object.entries(ref)) {
      const text = readFileSync(`${corpus}/${name}`, "utf-8");
      const toks = tk.tokenize(text);
      toks.forEach((t, i) => {
        const want = r.attrs[i];
        const got = [tk.strId(t.norm), tk.strId(prefixOf(t.text)), tk.strId(suffixOf(t.text)), tk.strId(wordShape(t.text)), tk.strId(t.text)].map(String);
        if (got.join() !== want.join()) {
          bad++;
          if (examples.length < 8) examples.push(`${name} ${JSON.stringify(t.text)} norm=${JSON.stringify(t.norm)} got ${got.map((g, k) => g === want[k] ? "=" : "X").join("")}`);
        }
      });
    }
    expect(examples).toEqual([]);
    expect(bad).toBe(0);
  });
});
