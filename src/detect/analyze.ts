/**
 * Scoring and filtering rules, ported from the desktop detect.py `analyze()`.
 * Input: the text, plus optional spans from an NER model. Output: findings with a score and a level
 * ("high" is handled automatically in semi-automatic mode, "low" asks the user).
 */
import { labelResults, companyResults } from "./labels";
import { patternResults } from "./recognizers";
import { finditer, rx } from "./py";
import {
  BIRTH_CTX,
  COMPANY_WORDS_OK,
  DEFAULT_NEVER,
  GENERIC,
  HONOR,
  LEGAL_SUFFIX,
  NOT_ORG,
  ORG_WORDS,
  PARTICLES,
  PROFILE_HOST,
  PUBLIC_HOST,
  SKILLS,
  SKILL_CTX,
  TITLE_LINES,
  isAllUpper,
  isAlpha,
  isUpperChar,
} from "./words";
import type { AnalyzeOptions, Finding, LocationLevel, Raw } from "./types";

export const ENTS = ["PERSON", "EMAIL_ADDRESS", "PHONE_NUMBER", "URL", "US_SSN", "CREDIT_CARD", "IBAN_CODE", "CASE_NUMBER", "ADDRESS", "LOCATION", "DATE_TIME", "ORGANIZATION", "NRP"];
export const STRUCTURED = new Set(["EMAIL_ADDRESS", "PHONE_NUMBER", "URL", "US_SSN", "CREDIT_CARD", "IBAN_CODE", "CASE_NUMBER", "ADDRESS", "ID"]);
const LOCATION_LEVELS: LocationLevel[] = ["none", "addresses", "full"];

const DEFINED = [
  rx(String.raw`\(\s*(?:the\s+|each\s+a\s+|together,?\s+the\s+|hereinafter\s+(?:referred to as\s+)?(?:the\s+)?)?[\"“]([A-Z][\w' \-]{1,40}?)[,.]?[\"”]`),
  rx(String.raw`[\"“]([A-Z][\w' \-]{1,40}?)[\"”]\s+(?:means|shall mean|has the meaning|shall have the meaning)`),
];

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const overlap = (a: { start: number; end: number }, b: { start: number; end: number }) => a.start < b.end && b.start < a.end;
const wordRe = (w: string, flags = "") => new RegExp("(?<![A-Za-z])" + escapeRe(w) + "(?![A-Za-z])", flags);
const hasWord = (w: string, text: string) => wordRe(w).test(text);
const round2 = (x: number) => Math.round(x * 100) / 100;
const plainName = (w: string) => w.replace(/-/g, "").replace(/'/g, "");

function definedTerms(text: string): Set<string> {
  const out = new Set<string>();
  for (const re of DEFINED) for (const m of finditer(re, text)) out.add(text.slice(...m.groupSpans[1]!).trim().toLowerCase());
  return out;
}

const STRIP_PUNCT = /^[.,:;()&]+|[.,:;()&]+$/g;
function isGeneric(t: string, line: string): boolean {
  const toks = t
    .split(/[\s/]+/)
    .map((w) => w.replace(STRIP_PUNCT, "").toLowerCase())
    .filter(Boolean);
  if (!toks.length) return false;
  if (toks.every((w) => GENERIC.has(w))) return true;
  return toks.every((w) => GENERIC.has(w) || SKILLS.has(w)) && SKILL_CTX.test(line);
}

function score(typ: string, t: string): number {
  if (STRUCTURED.has(typ)) return 0.9;
  if (typ === "PERSON") {
    if (/\d/.test(t)) return 0;
    const words = t.split(/\s+/).filter(Boolean);
    return words.length >= 2 && words.every((w) => isUpperChar(w[0]) && isAlpha(plainName(w))) ? 0.9 : 0.5;
  }
  if (typ === "ORGANIZATION") {
    if (t.includes("\n") || (NOT_ORG.test(t) && !LEGAL_SUFFIX.test(t)) || !isUpperChar(t[0])) return 0;
    if (isAllUpper(t) && t.length <= 6) return 0;
    if (/\d/.test(t)) return 0;
    return ORG_WORDS.test(t) ? 0.9 : 0.5;
  }
  if (typ === "LOCATION") return 0.85;
  return 0.5;
}

/** The text with emails, links and IDs blanked, to ask "does this word also appear in lowercase?" */
function plainText(text: string, out: Finding[]): string {
  const chars = [...text];
  for (const f of out) {
    if (["EMAIL_ADDRESS", "URL", "ID", "CASE_NUMBER"].includes(f.type)) for (let i = f.start; i < f.end; i++) chars[i] = " ";
  }
  return chars.join("");
}

/** A resume starts with the person's name, then contact details, often with no labels. */
function headerName(text: string, out: Finding[], plain: string): Finding[] {
  const m = /\S[^\n]*/.exec(text);
  if (!m) return out;
  let start = m.index;
  let line = m[0].trimEnd();
  const h = HONOR.exec(line);
  if (h) {
    start += h[0].length;
    line = line.slice(h[0].length);
  }
  line = line.split(",")[0].trimEnd();
  const toks = line.split(/\s+/).filter(Boolean);
  if (toks.length < 2 || toks.length > 4 || line.length > 45 || LEGAL_SUFFIX.test(line)) return out;
  if (toks.some((t) => !/^[A-Za-zÀ-ÿ'’.\-]+$/.test(t))) return out;
  if (toks.some((t) => !(isUpperChar(t[0]) || PARTICLES.has(t.toLowerCase())))) return out;
  const low = toks.map((t) => t.toLowerCase().replace(/^\.+|\.+$/g, ""));
  if (low.some((t) => GENERIC.has(t) || TITLE_LINES.has(t))) return out;
  const afterLine = plain.slice(m.index + m[0].length);
  if (low.some((t) => !PARTICLES.has(t) && t.length > 2 && new RegExp("(?<![A-Za-z])" + escapeRe(t) + "(?![A-Za-z])").test(afterLine))) return out;
  const lineEnd = m.index + m[0].length;
  const nearEnd = lineEnd + 500;
  if (!(/@|\+?\d[\d\s().\-]{6,}/.test(text.slice(lineEnd, nearEnd)) || out.some((f) => ["EMAIL_ADDRESS", "PHONE_NUMBER", "URL", "ADDRESS"].includes(f.type) && f.start < nearEnd))) return out;
  const end = start + line.length;
  if (out.some((f) => f.type === "PERSON" && f.start <= start && f.end >= end)) return out;
  const kept = out.filter((f) => !(f.start < end && start < f.end));
  kept.push({ text: text.slice(start, end), type: "PERSON", start, end, score: 0.9, level: "high" });
  return kept;
}

/** Once a name or company is found, treat every other place it appears the same way. */
function spread(out: Finding[], text: string, never: Set<string>, placeTexts: Set<string>, plain: string): Finding[] {
  const taken = new Array<boolean>(text.length + 1).fill(false);
  for (const f of out) for (let i = f.start; i < f.end; i++) taken[i] = true;
  const adds: Finding[] = [];
  const free = (s: number, e: number) => !taken.slice(s, e).some(Boolean);
  const add = (type: string, s: number, e: number, sc: number) => {
    adds.push({ text: text.slice(s, e), type, start: s, end: e, score: sc, level: "high" });
    for (let i = s; i < e; i++) taken[i] = true;
  };
  const seen = new Set<string>();
  for (const f of out.filter((f) => (f.type === "PERSON" || f.type === "ORGANIZATION") && f.level === "high")) {
    if (seen.has(f.text)) continue;
    seen.add(f.text);
    const variants = new Set([f.text]);
    if (f.text.length >= 4 && !never.has(f.text.toUpperCase())) variants.add(f.text.toUpperCase()); // KONZE for Konze
    for (const v of variants) {
      for (const m of finditer(new RegExp("(?<![\\p{L}\\p{N}_])" + escapeRe(v) + "(?![\\p{L}\\p{N}_])", "u"), text)) {
        if (free(m.index, m.end)) add(f.type, m.index, m.end, f.score);
      }
    }
  }
  const toks = new Set<string>();
  for (const f of out) {
    if (f.type === "PERSON" && f.level === "high" && f.text.includes(" ")) {
      for (const w of f.text.split(/\s+/)) {
        if (w.length >= 3 && isUpperChar(w[0]) && isAlpha(plainName(w)) && !GENERIC.has(w.toLowerCase())) toks.add(w);
      }
    }
  }
  for (const w of toks) {
    if (never.has(w.toLowerCase()) || placeTexts.has(w.toLowerCase()) || hasWord(w.toLowerCase(), plain)) continue; // also in lowercase: an ordinary word
    for (const m of finditer(new RegExp("(?<![\\p{L}\\p{N}_])" + escapeRe(w) + "(?![\\p{L}\\p{N}_])", "u"), text)) {
      if (free(m.index, m.end)) add("PERSON", m.index, m.end, 0.8);
    }
  }
  return [...out, ...adds];
}

/** A defined short form such as ("Konze") right after "Konze India Pvt Ltd" is the company's name, so it must still be hidden. */
function definedAliases(text: string, found: Finding[], blocked: Set<string>): Finding[] {
  const add: Finding[] = [];
  const done = new Set<string>();
  const words = (s: string) => new Set(s.match(/[\p{L}\p{N}_]+/gu) ?? []);
  for (const m of finditer(DEFINED[0], text)) {
    const term = text.slice(...m.groupSpans[1]!).trim();
    const tl = term.toLowerCase().replace(/^the\s+/, "");
    if (!tl || blocked.has(tl) || done.has(tl)) continue;
    const dt = words(tl);
    for (const f of found) {
      const fw = words(f.text.toLowerCase());
      const gap = m.index - f.end;
      if ((f.type === "ORGANIZATION" || f.type === "PERSON") && gap >= 0 && gap <= 400 && dt.size < fw.size && [...dt].every((x) => fw.has(x))) {
        done.add(tl);
        for (const o of finditer(new RegExp("(?<![\\p{L}\\p{N}_])" + escapeRe(term) + "(?![\\p{L}\\p{N}_])", "iu"), text)) {
          if (!found.some((x) => overlap(x, { start: o.index, end: o.end }))) add.push({ text: o.text, type: f.type, start: o.index, end: o.end, score: 0.9, level: "high" });
        }
        break;
      }
    }
  }
  return add;
}

export function analyze(text: string, opts: AnalyzeOptions = {}): Finding[] {
  const threshold = opts.threshold ?? 0.8;
  const never = opts.never ?? [];
  const always = opts.always ?? [];
  const locationLevel = opts.locationLevel ?? "addresses";
  if (!LOCATION_LEVELS.includes(locationLevel)) throw new Error(`location_level must be one of ${LOCATION_LEVELS.join(", ")}`);

  const companies = companyResults(text);
  const sure = new Set<Raw>(companies);
  const raw: Raw[] = [...patternResults(text).filter((r) => ENTS.includes(r.type)), ...(opts.ner ?? []).map((r) => ({ ...r })), ...labelResults(text), ...companies];
  for (const r of raw) {
    // a model span must not run across a line break ("Daniel Whitfield\nEmail")
    if (["PERSON", "ORGANIZATION", "LOCATION", "NRP"].includes(r.type)) {
      const nl = text.indexOf("\n", r.start);
      if (nl > r.start && nl < r.end) r.end = nl;
    }
  }
  const rank = (r: Raw) => (STRUCTURED.has(r.type) || sure.has(r) ? 1 : 0);
  raw.sort((a, b) => rank(b) - rank(a) || b.end - b.start - (a.end - a.start));
  const kept: Raw[] = [];
  for (const r of raw) if (!kept.some((k) => overlap(r, k))) kept.push(r);

  const defaultNever = opts.defaultNever ?? DEFAULT_NEVER;
  const nev = new Set<string>([...never.map((n) => n.toLowerCase()), ...defaultNever, ...definedTerms(text)]);
  let out: Finding[] = [];
  for (const r of kept) {
    let t = text.slice(r.start, r.end).trim();
    let typ = r.type;
    if (nev.has(t.toLowerCase()) || (!STRUCTURED.has(typ) && nev.has(t.toLowerCase().replace(/^the\s+/, "")))) continue;
    if ((typ === "LOCATION" && locationLevel !== "full") || (typ === "ADDRESS" && locationLevel === "none")) continue;
    let sc = r.party ? 0.9 : score(typ, t);
    if (["ORGANIZATION", "LOCATION", "NRP"].includes(typ) && /^[A-Z][a-z]{3,}$/.test(t) && hasWord(t.toLowerCase(), text) && !COMPANY_WORDS_OK.has(t.toLowerCase())) continue; // "Offer" is a defined term or heading
    if (["PERSON", "ORGANIZATION", "LOCATION", "NRP"].includes(typ) && /^(?:[\p{L}\p{N}_][  ]){2,}[\p{L}\p{N}_]$/u.test(t)) continue; // letter-spaced heading text
    if (["PERSON", "ORGANIZATION", "LOCATION", "NRP"].includes(typ) && /[\u2192\u2794\u279c\u279d\u279e\u27f6\u00bb\u203a]|\s>\s/.test(t)) continue; // a menu path ("My Services → Apply → Compare"), not a name
    if (["PERSON", "ORGANIZATION", "LOCATION", "NRP"].includes(typ) && (/^[^\p{L}\p{N}]/u.test(t) || /^(?:DD|MM|YY|YYYY)(?:[-/.](?:DD|MM|YY|YYYY))+$/i.test(t))) continue; // a fragment that starts with punctuation, or a date format such as "DD-MM-YYYY", is not a name
    if (["PERSON", "ORGANIZATION", "LOCATION", "NRP"].includes(typ)) {
      const ls = text.lastIndexOf("\n", r.start - 1) + 1;
      let le = text.indexOf("\n", r.end);
      if (le < 0) le = text.length;
      if (isGeneric(t, text.slice(ls, le))) continue;
    }
    if (typ === "URL" && !/^(https?:\/\/|www\.)/.test(t) && !t.includes("/")) continue;
    if (typ === "URL") {
      t = t.replace(/[.,;:)\]'"]+$/, ""); // sentence punctuation is not part of the link
      const host = t.toLowerCase().replace(/^(https?:\/\/)?(www\.)?/, "").split("/")[0];
      if (PUBLIC_HOST.test(host)) continue; // a government, university or similar public page identifies nobody
      if (!PROFILE_HOST.test(host)) sc = Math.min(sc, 0.4); // an ordinary website: ask rather than hide automatically
    }
    if (typ === "DATE_TIME") {
      const ctx = text.slice(Math.max(0, r.start - 40), r.start);
      if (BIRTH_CTX.test(ctx)) {
        typ = "DATE_OF_BIRTH";
        sc = 0.95;
      } else if (!/\d{4}|\d{1,2}[/-]\d{1,2}/.test(t)) continue;
      else sc = 0.4;
    }
    if (typ === "LOCATION" && t.length < 3) continue;
    if (sc === 0) continue;
    const seg = text.slice(r.start, r.end);
    const lead = seg.length - seg.replace(/^\s+/, "").length;
    out.push({ text: t, type: typ, start: r.start + lead, end: r.start + lead + t.length, score: round2(sc), level: sc >= threshold ? "high" : "low" });
  }
  // ambiguity rule: a word that is also part of a person's name (e.g. "Jordan") needs a human decision
  const personWords = new Set(out.filter((f) => f.type === "PERSON").flatMap((f) => f.text.toLowerCase().split(/\s+/)));
  for (const f of out) if ((f.type === "LOCATION" || f.type === "ORGANIZATION") && personWords.has(f.text.toLowerCase())) (f.score = 0.5), (f.level = "low");
  const sureTexts = new Set(companies.map((r) => text.slice(r.start, r.end).trim()));
  for (const f of out) if (f.type === "PERSON" && sureTexts.has(f.text)) f.type = "ORGANIZATION"; // one text is not a company in one place and a person in another
  const placeTexts = new Set(kept.filter((r) => r.type === "LOCATION").map((r) => text.slice(r.start, r.end).trim().toLowerCase()));
  const plain = plainText(text, out);
  out = headerName(text, out, plain);
  out = spread(out, text, nev, placeTexts, plain);
  const heads = new Map<string, string>();
  for (const f of out) {
    // the first word of a company ("Konze" from "Konze India Pvt Ltd") is often used alone, in any letter case: suggest it
    const w = f.type === "ORGANIZATION" && f.level === "high" && f.text.includes(" ") ? f.text.split(/\s+/)[0].replace(/^[,.;:()"']+|[,.;:()"']+$/g, "") : "";
    if (w.length >= 4 && isUpperChar(w[0]) && !nev.has(w.toLowerCase()) && !isGeneric(w, "") && !hasWord(w.toLowerCase(), text)) heads.set(w.toUpperCase(), w);
  }
  for (const lw of heads.keys()) {
    for (const m of finditer(new RegExp("(?<![\\p{L}\\p{N}_])" + escapeRe(lw) + "(?![\\p{L}\\p{N}_])", "u"), text)) {
      if (!out.some((f) => overlap(f, { start: m.index, end: m.end }))) out.push({ text: m.text, type: "ORGANIZATION", start: m.index, end: m.end, score: 0.5, level: "low" });
    }
  }
  out = [...out, ...definedAliases(text, out, new Set<string>([...never.map((n) => n.toLowerCase()), ...defaultNever]))];
  for (const w of always.filter((w) => w.trim())) {
    for (const m of finditer(new RegExp(escapeRe(w.trim()), "iu"), text)) {
      out = out.filter((f) => !overlap(f, { start: m.index, end: m.end })); // the user's own list wins over a detection
      out.push({ text: m.text, type: "CUSTOM", start: m.index, end: m.end, score: 1, level: "high" });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}
