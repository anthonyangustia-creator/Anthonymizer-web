/** usage: tsx tools/one_pdf.ts <pdf> <spacy dir> <out prefix>   (runs fully-automatic detection, saves with pictures replaced and kept) */
import { readFileSync, writeFileSync } from "node:fs";
import { analyze } from "../src/detect";
import { SpacyNer } from "../src/ner/spacy/model";
import { loadSpacyFromDir } from "../src/ner/spacy/load-node";
import { toRaw } from "../src/ner/spacy/map";
import { anonymizePdfFile, readPdfText } from "../src/files";
const [pdf, model, out] = process.argv.slice(2);
const data = new Uint8Array(readFileSync(pdf));
const text = await readPdfText(data);
const ner = new SpacyNer(loadSpacyFromDir(model));
const findings = analyze(text, { locationLevel: "addresses", ner: toRaw(ner.recognize(text)) }).filter((f) => f.type !== "DATE_TIME");
console.log("findings:", findings.map((f) => `${f.type}:${f.text}`).join(" | "));
for (const pictures of [true, false]) {
  const r = await anonymizePdfFile("x.pdf", data, findings, { pictures });
  writeFileSync(`${out}_${pictures ? "replace" : "keep"}.pdf`, r.data);
  console.log(pictures ? "replace" : "keep", "boxes", r.replacements, "pictures", r.pictures);
}
