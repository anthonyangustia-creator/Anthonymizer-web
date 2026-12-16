/** End to end on PDFs: read text, detect (rules + spaCy in TypeScript), redact, read back. usage: tsx tools/e2e_pdf.ts <dir of pdfs> <spacy export dir> */
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { analyze } from "../src/detect";
import { SpacyNer } from "../src/ner/spacy/model";
import { loadSpacyFromDir } from "../src/ner/spacy/load-node";
import { toRaw } from "../src/ner/spacy/map";
import { anonymizePdfFile, readPdfText } from "../src/files";
import { LeakError } from "../src/redact/verify";

const [dir, model] = process.argv.slice(2);
const ner = new SpacyNer(loadSpacyFromDir(model));
mkdirSync(`${dir}/out`, { recursive: true });
let ok = 0, failed = 0;
for (const f of readdirSync(dir).filter((x) => x.endsWith(".pdf"))) {
  const data = new Uint8Array(readFileSync(`${dir}/${f}`));
  const text = await readPdfText(data);
  const findings = analyze(text, { locationLevel: "addresses", ner: toRaw(ner.recognize(text)) }).filter((x) => x.level === "high");
  const t = Date.now();
  try {
    const r = await anonymizePdfFile(f, data, findings);
    writeFileSync(`${dir}/out/${r.name}`, r.data);
    console.log(`ok     ${f}: ${findings.length} findings, ${r.replacements} boxes, ${Date.now() - t} ms`);
    ok++;
  } catch (e) {
    console.log(`REFUSED ${f}: ${findings.length} findings`, e instanceof LeakError ? e.leaks.slice(0, 3) : (e as Error).message);
    failed++;
  }
}
console.log({ ok, refused: failed });
