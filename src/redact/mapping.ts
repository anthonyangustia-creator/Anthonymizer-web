/** Placeholders and matching rules. Port of the mapping half of the desktop redact.py. */
import type { Finding } from "../detect/types";

export const TAGS: Record<string, string> = {
  PERSON: "PERSON", EMAIL_ADDRESS: "EMAIL", PHONE_NUMBER: "PHONE", URL: "URL", US_SSN: "SSN", CREDIT_CARD: "CARD",
  IBAN_CODE: "IBAN", CASE_NUMBER: "CASE", ADDRESS: "ADDRESS", LOCATION: "PLACE", DATE_TIME: "DATE",
  DATE_OF_BIRTH: "DOB", ORGANIZATION: "ORG", NRP: "GROUP", CUSTOM: "TERM", ID: "ID",
};

export interface Style { labels?: Record<string, string>; numbered?: boolean; brackets?: boolean }
const DEFAULT_LABELS: Record<string, string> = { PERSON: "NAME", ORG: "COMPANY" };

/** [NAME_1] by default; with a style: your own label per type, with or without numbers and square brackets. */
export function makePlaceholder(tag: string, n: number, style: Style = {}): string {
  const st = { numbered: true, brackets: true, ...style };
  const label = (st.labels?.[tag] ?? "").trim() || DEFAULT_LABELS[tag] || tag;
  const core = st.numbered ? `${label}_${n}` : label;
  return st.brackets ? `[${core}]` : core;
}

const TITLES = new Set("mr mrs ms miss mx dr prof professor sir madam mister".split(" "));
const ORG_SUFFIX = new Set("ltd limited inc incorporated llc llp corp corporation co company pvt pty private plc gmbh ag sa sas bv nv oy ab spa pte sdn bhd the".split(" "));

const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [];
const WS = /\s+/u;
export const normSpace = (s: string) => s.trim().split(WS).join(" ");

function tokens(text: string, typ: string): Set<string> {
  let toks = words(text).filter((t) => t !== "s");
  if (typ === "PERSON") toks = toks.filter((t) => !TITLES.has(t) && [...t].length > 1);
  else if (typ === "ORGANIZATION") {
    const core = toks.filter((t) => !ORG_SUFFIX.has(t));
    if (core.length) toks = core;
  }
  return new Set(toks);
}
const isSubset = (a: Set<string>, b: Set<string>) => a.size < b.size && [...a].every((x) => b.has(x));
const sameSet = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every((x) => b.has(x));

type Key = string; // "TYPE\u0000text"
const kt = (typ: string, text: string): Key => typ + "\u0000" + text;
const split = (k: Key): [string, string] => { const i = k.indexOf("\u0000"); return [k.slice(0, i), k.slice(i + 1)]; };

/** Different forms of one name share a placeholder: "Whitfield", "Mr. Whitfield" and "Daniel Whitfield". A shorter form
 *  is linked only when exactly one longer name contains it. */
function linkVariants(keys: Set<Key>): Map<Key, Key> {
  const canon = new Map<Key, Key>([...keys].map((k) => [k, k]));
  for (const typ of ["PERSON", "ORGANIZATION"]) {
    const ks = [...keys].filter((k) => split(k)[0] === typ);
    const toks = new Map(ks.map((k) => [k, tokens(split(k)[1], typ)]));
    const groups: Key[][] = [];
    for (const k of ks) {
      const g = groups.find((g) => sameSet(toks.get(g[0])!, toks.get(k)!));
      if (g) g.push(k); else groups.push([k]);
    }
    const rep = new Map<Key, Key>();
    for (const g of groups) {
      const best = g.reduce((a, b) => { const ta = split(a)[1], tb = split(b)[1]; return tb.length > ta.length || (tb.length === ta.length && tb > ta) ? b : a; });
      for (const k of g) rep.set(k, best);
    }
    for (const k of ks) canon.set(k, rep.get(k)!);
    const reps = new Set(rep.values());
    for (const k of reps) {
      if (!toks.get(k)!.size) continue;
      const bigger = [...reps].filter((o) => o !== k && isSubset(toks.get(k)!, toks.get(o)!));
      const top = bigger.filter((o) => !bigger.some((x) => isSubset(toks.get(o)!, toks.get(x)!)));
      if (top.length === 1) for (const m of ks) if (canon.get(m) === k) canon.set(m, top[0]);
    }
    for (const k of ks) for (let i = 0; i < 5; i++) { const c = canon.get(k)!; if (canon.get(c) === c) break; canon.set(k, canon.get(c)!); }
  }
  return canon;
}

/** Same text -> same placeholder, numbered per type. Original text -> placeholder. */
export function buildMapping(findings: Pick<Finding, "text" | "type" | "start">[], style?: Style): Record<string, string> {
  const mapping: Record<string, string> = {};
  const counters: Record<string, number> = {};
  const seen = new Map<Key, string>();
  const fl = [...findings].sort((a, b) => a.start - b.start);
  const keyOf = (f: { text: string; type: string }) => kt(f.type, normSpace(f.text).toLowerCase());
  const canon = linkVariants(new Set(fl.map(keyOf)));
  for (const f of fl) {
    const key = canon.get(keyOf(f))!;
    if (!seen.has(key)) {
      const tag = TAGS[f.type] ?? f.type;
      counters[tag] = (counters[tag] ?? 0) + 1;
      seen.set(key, makePlaceholder(tag, counters[tag], style));
    }
    mapping[f.text] = seen.get(key)!;
  }
  return mapping;
}

const LETTER = "[\\p{L}\\p{N}]"; // a match must not touch one, so "Ann" never matches inside "Annual"
const reEsc = (s: string) => s.replace(/[.*+?^${}()|[\]\\\/]/g, "\\$&"); // no "-": an escaped hyphen is invalid in a Unicode regex outside a class

/** One regex for all strings, longest first, tolerant of case and runs of whitespace (or sep). Whole words only. */
export function buildPattern(mapping: Record<string, string>, sep = "\\s+"): RegExp {
  const parts: string[] = [];
  for (const s of Object.keys(mapping).sort((a, b) => b.length - a.length)) {
    const ws = s.trim().split(WS).filter(Boolean);
    if (!ws.length) continue;
    let core = ws.map(reEsc).join(sep);
    const first = [...ws[0]][0], lastw = ws[ws.length - 1], last = [...lastw][[...lastw].length - 1];
    if (/[\p{L}\p{N}]/u.test(first)) core = `(?<!${LETTER})` + core;
    if (/[\p{L}\p{N}]/u.test(last)) core += `(?!${LETTER})`;
    parts.push(core);
  }
  return new RegExp(parts.join("|") || "(?!x)x", "giu");
}

export function lookup(mapping: Record<string, string>): (m: string) => string {
  const norm = new Map(Object.entries(mapping).map(([k, v]) => [normSpace(k).toLowerCase(), v]));
  return (m) => norm.get(normSpace(m).toLowerCase())!;
}

/** Replace every mapped string in plain text (used for the preview and for file names). */
export function replaceText(text: string, mapping: Record<string, string>): string {
  const look = lookup(mapping);
  return text.replace(buildPattern(mapping), (m) => look(m));
}

// ---- output file names
const NAME_SEP = "[\\s_.\\-]*";
const BAD_IN_NAME = /[<>:"/\\|?*\x00-\x1f]/g;
const nameKey = (s: string) => s.toLowerCase().replace(/[\s_.\-]+/g, "");

/** The saved file's name without extension, and whether it changed. Hidden text found in the original file name gets the
 *  same placeholder as in the document, without brackets: "Smith_contract.docx" -> "NAME_1_contract_anonymized". */
export function outputStem(fileName: string, mapping: Record<string, string>, findings: Pick<Finding, "text" | "type">[] = []): { stem: string; renamed: boolean } {
  const stem = fileName.replace(/^.*[\\/]/, "").replace(/\.[^.]*$/, "");
  const map = { ...mapping };
  for (const f of findings) {
    if (f.type === "PERSON" && f.text in mapping) {
      for (const w of f.text.match(/[^\W\d_][^\W_]*/gu) ?? []) {
        if ([...w].length > 2 && !TITLES.has(w.toLowerCase()) && !(w in map)) map[w] = mapping[f.text];
      }
    }
  }
  let next = stem;
  if (Object.keys(map).length) {
    const norm = new Map(Object.entries(map).map(([k, v]) => [nameKey(k), v]));
    next = stem.replace(buildPattern(map, NAME_SEP), (m) => (norm.get(nameKey(m)) ?? "_").replace(BAD_IN_NAME, "_").replace(/^\[+|\]+$/g, ""));
  }
  return { stem: next + "_anonymized", renamed: next !== stem };
}
