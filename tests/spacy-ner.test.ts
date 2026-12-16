import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SpacyNer } from "../src/ner/spacy/model";
import { loadSpacyFromDir } from "../src/ner/spacy/load-node";

const dir = process.env.SPACY_EXPORT ?? "/home/claude/work/export";
const corpus = process.env.CORPUS ?? "/home/claude/work/corpus";
const refFile = process.env.SPACY_REF ?? "/home/claude/work/ref_ner_only.json";
const have = existsSync(`${dir}/weights.bin`) && existsSync(refFile);

describe.skipIf(!have)("spaCy NER in TypeScript matches spaCy (tokenizer, tok2vec, decoder only, no parser)", () => {
  it("finds nearly the same entities on the 120-document corpus", () => {
    const ner = new SpacyNer(loadSpacyFromDir(dir));
    const ref = JSON.parse(readFileSync(refFile, "utf-8")) as Record<string, { ents: Array<[number, number, string]> }>;
    let total = 0, same = 0;
    const diffs: string[] = [];
    for (const [name, r] of Object.entries(ref)) {
      const text = readFileSync(`${corpus}/${name}`, "utf-8");
      const mine = ner.recognize(text).map((e) => `${e.start}:${e.end}:${e.label}`).sort();
      const want = r.ents.map(([s, e, l]) => `${s}:${e}:${l}`).sort();
      total += want.length;
      same += want.filter((w) => mine.includes(w)).length;
      const extra = mine.filter((m) => !want.includes(m));
      const missing = want.filter((w) => !mine.includes(w));
      if ((extra.length || missing.length) && diffs.length < 10) diffs.push(`${name}: +${extra.slice(0, 3)} -${missing.slice(0, 3)}`);
    }
    console.log(`entities agreeing with spaCy: ${same} of ${total}`, diffs);
    // 98.9% on the corpus; the rest are close calls around whitespace tokens and long digit strings (see docs/PORTING.md)
    expect(same / total).toBeGreaterThan(0.98);
  }, 600000);
});
