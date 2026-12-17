/** Review logic, free of any page code so it can be tested: grouping, the three modes, the caution levels, marking and keeping text. */
import type { Finding } from "../detect/types";
import { buildMapping, normSpace, replaceText } from "../redact/mapping";
import type { Style } from "../redact/mapping";

export type Mode = "guided" | "semi" | "auto";
export type Caution = "cautious" | "balanced" | "fast";
/** Semi-automatic asks about every item whose score is below this. */
export const CAUTION_THRESHOLD: Record<Caution, number> = { cautious: 0.99, balanced: 0.8, fast: 0.45 };

export const gkey = (f: Pick<Finding, "type" | "text">): string => f.type + "\u0000" + normSpace(f.text).toLowerCase();

/** All places where the same text was found. One decision covers them all. */
export interface Group {
  key: string;
  type: string;
  findings: Finding[];
  /** true = hide, false = keep visible, null = not decided yet */
  decision: boolean | null;
}
export const groupText = (g: Group): string => g.findings[0].text.trim();
export const groupScore = (g: Group): number => Math.min(...g.findings.map((f) => f.score));

export function makeGroups(findings: Finding[]): Group[] {
  const by = new Map<string, Finding[]>();
  for (const f of findings) by.set(gkey(f), [...(by.get(gkey(f)) ?? []), f]);
  return [...by.entries()].map(([key, fs]) => ({ key, type: fs[0].type, findings: fs, decision: null as boolean | null })).sort((a, b) => a.findings[0].start - b.findings[0].start);
}

/** Ordinary dates stay visible unless the user ticks them (dates of birth are a different type, so they are always included). */
export const defaultSelected = (type: string): boolean => type !== "DATE_TIME";

/** Set the decisions the mode makes by itself and return the groups the user must be asked about.
 *  Fully automatic asks nothing; guided asks about everything; semi-automatic asks about items scoring below the caution threshold. */
export function planReview(groups: Group[], mode: Mode, caution: Caution): Group[] {
  if (mode === "auto") { for (const g of groups) g.decision = defaultSelected(g.type); return []; }
  const thr = CAUTION_THRESHOLD[caution];
  const ask = groups.filter((g) => mode === "guided" || groupScore(g) < thr);
  const asked = new Set(ask);
  for (const g of groups) g.decision = asked.has(g) ? null : true;
  return ask;
}

const isWordCh = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c);

/** Every place `term` appears in the text (any capitals, whole words only: "Ann" is not found inside "Annual"). */
export function occurrences(text: string, term: string, type: string): Finding[] {
  const q = term.trim();
  if (!q) return [];
  const lower = text.toLowerCase(), needle = q.toLowerCase(), out: Finding[] = [];
  for (let i = lower.indexOf(needle); i >= 0; i = lower.indexOf(needle, i + needle.length)) {
    if (isWordCh(text[i - 1]) && isWordCh(q[0])) continue;
    if (isWordCh(text[i + q.length]) && isWordCh(q[q.length - 1])) continue;
    out.push({ text: text.slice(i, i + q.length), type, start: i, end: i + q.length, score: 1, level: "high" });
  }
  return out;
}

/** Hide text the program missed. It replaces any group with the same text, and every place it appears is covered. Returns the new group, or null if not found. */
export function markText(groups: Group[], text: string, term: string, type: string): Group | null {
  const found = occurrences(text, term, type);
  if (!found.length) return null;
  const key = gkey(found[0]);
  const g: Group = { key, type, findings: found, decision: true };
  const i = groups.findIndex((x) => x.key === key);
  if (i >= 0) groups[i] = g; else groups.push(g);
  groups.sort((a, b) => a.findings[0].start - b.findings[0].start);
  return g;
}

/** Change what a group hides (Guided "Edit…"): the new text replaces the old one everywhere it appears. */
export function editGroup(groups: Group[], g: Group, text: string, newTerm: string): boolean {
  const found = occurrences(text, newTerm, g.type);
  if (!found.length) return false;
  g.findings = found;
  g.key = gkey(found[0]);
  return true;
}

/** The findings that will be hidden: every place of every group whose decision is true. */
export const chosenFindings = (groups: Group[]): Finding[] =>
  groups.filter((g) => g.decision).flatMap((g) => g.findings).sort((a, b) => a.start - b.start);

/** What the saved text will look like: the same replacement rules the writers use. */
export function previewText(text: string, groups: Group[], style?: Style): string {
  const chosen = chosenFindings(groups);
  return chosen.length ? replaceText(text, buildMapping(chosen, style)) : text;
}

/** The tag a ticked group turns into in the saved text, or null when it stays visible. */
export function tagOf(groups: Group[], g: Group, style?: Style): string | null {
  if (!g.decision) return null;
  return buildMapping(chosenFindings(groups), style)[g.findings[0].text] ?? null;
}

/** Non-overlapping stretches of the original text for the highlighted view: plain text, or a group's place. */
export interface Segment { text: string; group: Group | null }
export function segments(text: string, groups: Group[]): Segment[] {
  const spans = groups.flatMap((g) => g.findings.map((f) => ({ s: f.start, e: f.end, g }))).sort((a, b) => a.s - b.s || b.e - a.e);
  const out: Segment[] = [];
  let at = 0;
  for (const sp of spans) {
    if (sp.s < at) continue; // overlaps one already shown
    if (sp.s > at) out.push({ text: text.slice(at, sp.s), group: null });
    out.push({ text: text.slice(sp.s, sp.e), group: sp.g });
    at = sp.e;
  }
  if (at < text.length) out.push({ text: text.slice(at), group: null });
  return out;
}

/** The inverse mapping for the optional mapping file: placeholder -> the fullest form of the original text. Contains the hidden text: keep it apart from the output. */
export function inverseMapping(findings: Finding[], style?: Style): Record<string, string> {
  const mapping = buildMapping(findings, style), inverse: Record<string, string> = {};
  for (const [orig, ph] of Object.entries(mapping)) if (!(ph in inverse) || orig.length > inverse[ph].length) inverse[ph] = orig;
  return inverse;
}
