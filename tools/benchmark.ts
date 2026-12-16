/**
 * Score the detector on the generated corpus. Same scoring as the desktop tools/benchmark.py.
 * Usage: npx tsx tools/benchmark.ts <corpus dir> [--json out.json]
 * The corpus is made by the desktop repo: python tools/make_corpus.py <dir>
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SpacyNer } from "../src/ner/spacy/model";
import { loadSpacyFromDir } from "../src/ner/spacy/load-node";
import { toRaw } from "../src/ner/spacy/map";
import { analyze } from "../src/detect";
import type { Finding, Raw } from "../src/detect";

type Truth = Record<string, { truth: Array<[string, string]> }>;

export function spans(text: string, items: Array<[string, string]>): Array<[number, number, string]> {
  const out = new Map<string, [number, number, string]>();
  for (const [t, typ] of items) {
    let i = text.indexOf(t);
    while (i >= 0) {
      out.set(`${i}:${i + t.length}:${typ}`, [i, i + t.length, typ]);
      i = text.indexOf(t, i + 1);
    }
  }
  return [...out.values()].sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2].localeCompare(b[2]));
}

type Counts = Record<"auto" | "asked" | "partial" | "missed", number>;
const zero = (): Counts => ({ auto: 0, asked: 0, partial: 0, missed: 0 });

export interface BenchResult {
  docs: number;
  planted: number;
  byType: Record<string, Counts>;
  fpHigh: number;
  fpLow: number;
  dateQuestions: number;
  topFp: Array<[string, number]>;
  secPerDoc: number;
}

export function score(corpus: string, detect: (text: string, name: string) => Finding[]): BenchResult {
  const truth = JSON.parse(readFileSync(join(corpus, "truth.json"), "utf-8")) as Truth;
  const names = Object.keys(truth);
  const byType: Record<string, Counts> = { ALL: zero() };
  const fp = new Map<string, number>();
  let fpHigh = 0, fpLow = 0, dates = 0, run = 0, planted = 0;
  for (const name of names) {
    const text = readFileSync(join(corpus, name), "utf-8");
    const t0 = performance.now();
    const fs = detect(text, name);
    run += performance.now() - t0;
    const tspans = spans(text, truth[name].truth);
    planted += truth[name].truth.length;
    for (const [s, e, typ] of tspans) {
      let all = 0, hi = 0;
      for (let i = s; i < e; i++) {
        if (fs.some((f) => f.start <= i && i < f.end)) all++;
        if (fs.some((f) => f.level === "high" && f.start <= i && i < f.end)) hi++;
      }
      const n = e - s;
      const key = hi >= 0.8 * n ? "auto" : all >= 0.8 * n ? "asked" : all > 0 ? "partial" : "missed";
      (byType[typ] ??= zero())[key]++;
      byType.ALL[key]++;
    }
    for (const f of fs) {
      if (tspans.some(([s, e]) => f.start < e && s < f.end)) continue;
      if (f.type === "DATE_TIME") { dates++; continue; }
      const k = `${f.level}/${f.type} ${JSON.stringify(f.text.trim().slice(0, 40))}`;
      fp.set(k, (fp.get(k) ?? 0) + 1);
      if (f.level === "high") fpHigh++; else fpLow++;
    }
  }
  return { docs: names.length, planted, byType, fpHigh, fpLow, dateQuestions: dates, topFp: [...fp].sort((a, b) => b[1] - a[1]).slice(0, 14), secPerDoc: run / names.length / 1000 };
}

export function report(label: string, r: BenchResult): string {
  const t = r.byType.ALL;
  const tot = t.auto + t.asked + t.partial + t.missed;
  const pc = (x: number) => `${((100 * x) / tot).toFixed(1)}%`;
  const L = [`=== ${label}  (${r.docs} documents, ${r.planted} planted items)`];
  L.push(`  handled automatically: ${pc(t.auto)}   found but would ask: ${pc(t.asked)}   partial: ${pc(t.partial)}   MISSED: ${pc(t.missed)}`);
  L.push(`  wrong items auto-anonymized: ${(r.fpHigh / r.docs).toFixed(2)} per doc   wrong items that cause a question: ${(r.fpLow / r.docs).toFixed(2)} per doc   date questions: ${(r.dateQuestions / r.docs).toFixed(2)} per doc`);
  L.push(`  speed: ${r.secPerDoc.toFixed(3)} s/doc`);
  L.push("  by type (auto / asked / partial / missed):");
  for (const [typ, c] of Object.entries(r.byType).sort()) if (typ !== "ALL") L.push(`    ${typ.padEnd(12)} ${String(c.auto).padStart(4)} ${String(c.asked).padStart(4)} ${String(c.partial).padStart(4)} ${String(c.missed).padStart(4)}`);
  L.push("  most common wrong items: " + r.topFp.slice(0, 10).map(([k, v]) => `${k} x${v}`).join("; "));
  return L.join("\n");
}

// ---- command line
const isMain = process.argv[1]?.endsWith("benchmark.ts");
if (isMain) {
  const args = process.argv.slice(2);
  const corpus = args[0];
  if (!corpus) { console.error("usage: tsx tools/benchmark.ts <corpus dir> [--ner spans.json] [--json out.json]"); process.exit(1); }
  const opt = (flag: string) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
  const nerFile = opt("--ner");
  const ner = nerFile ? (JSON.parse(readFileSync(nerFile, "utf-8")) as Record<string, Raw[]>) : undefined;
  const spacyDir = opt("--spacy");
  let live: SpacyNer | undefined;
  if (spacyDir) live = new SpacyNer(loadSpacyFromDir(spacyDir));
  const res = score(corpus, (text, name) =>
    analyze(text, { locationLevel: "addresses", ner: live ? toRaw(live.recognize(text)) : ner?.[name] ?? [] }));
  console.log(report(spacyDir ? "rules + spaCy NER running in TypeScript" : nerFile ? `rules + NER spans from ${nerFile}` : "rules only (no NER model)", res));
  const j = opt("--json");
  if (j) writeFileSync(j, JSON.stringify(res, null, 1));
}
