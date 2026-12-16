/**
 * spaCy's English tokenizer (the algorithm in spacy/tokenizer.pyx), driven by the regexes and special-case rules
 * exported from the en_core_web_md model. Produces tokens with their character spans and the normalised form
 * (NORM) that the model embeds.
 */
import { py } from "../../detect/py";
import { hashString } from "./hash";

export interface TokenizerData {
  prefix: string;
  suffix: string;
  infix: string;
  url: string;
  rules: Record<string, Array<{ orth: string; norm?: string }>>;
  lexemeNorm: Record<string, string>;
  baseNorms: Record<string, string>;
  symbols: Record<string, number>;
}

export interface Token {
  start: number;
  end: number;
  text: string;
  norm: string;
}

/** Python's str.isspace() */
export function isSpace(c: string): boolean {
  const n = c.charCodeAt(0);
  return (
    (n >= 9 && n <= 13) || (n >= 28 && n <= 32) || n === 0x85 || n === 0xa0 || n === 0x1680 || (n >= 0x2000 && n <= 0x200a) ||
    n === 0x2028 || n === 0x2029 || n === 0x202f || n === 0x205f || n === 0x3000
  );
}
const allSpace = (s: string) => s.length > 0 && [...s].every(isSpace);

function compile(src: string, flags = ""): RegExp {
  return new RegExp(py(src.replace(/^\(\?u\)/, "")), "u" + flags);
}

export class Tokenizer {
  private prefix: RegExp;
  private suffix: RegExp;
  private infix: RegExp;
  private url: RegExp;
  private rules: Map<string, Array<{ orth: string; norm?: string }>>;
  private norms: Map<string, string>;
  private base: Map<string, string>;
  private symbols: Map<string, number>;

  constructor(d: TokenizerData) {
    this.prefix = compile(d.prefix);
    this.suffix = compile(d.suffix);
    this.infix = compile(d.infix, "g");
    this.url = compile(d.url);
    this.rules = new Map(Object.entries(d.rules));
    this.norms = new Map(Object.entries(d.lexemeNorm));
    this.base = new Map(Object.entries(d.baseNorms));
    this.symbols = new Map(Object.entries(d.symbols));
  }

  /** The id spaCy's string store gives a string: a fixed symbol id for names like "X" and "mark", else its hash. */
  strId(s: string): bigint {
    const sym = this.symbols.get(s);
    return sym !== undefined ? BigInt(sym) : hashString(s);
  }

  /** NORM of a word: the lexeme table, then the base table, then lower case. */
  normOf(s: string): string {
    return this.norms.get(s) ?? this.base.get(s) ?? s.toLowerCase();
  }

  private findPrefix(s: string): number {
    const m = this.prefix.exec(s);
    return m ? m[0].length : 0;
  }
  private findSuffix(s: string): number {
    const m = this.suffix.exec(s);
    return m ? m[0].length : 0;
  }

  /** Tokenize one chunk (no whitespace boundaries inside, other than a whitespace-only chunk). */
  private chunk(text: string, offset: number, out: Token[], useSpecials = true): void {
    const mk = (s: number, e: number, norm?: string): Token => {
      const t = text.slice(s, e);
      return { start: offset + s, end: offset + e, text: t, norm: norm ?? this.normOf(t) };
    };
    const special = (s: number, e: number): boolean => {
      if (!useSpecials) return false;
      const r = this.rules.get(text.slice(s, e));
      if (!r) return false;
      let p = s;
      for (const t of r) {
        out.push({ start: offset + p, end: offset + p + t.orth.length, text: t.orth, norm: t.norm ?? this.normOf(t.orth) });
        p += t.orth.length;
      }
      return true;
    };
    if (special(0, text.length)) return;

    // peel prefixes and suffixes (the tokenizer's _split_affixes)
    let lo = 0;
    let hi = text.length;
    const prefixes: Array<[number, number]> = [];
    const suffixes: Array<[number, number]> = [];
    let lastSize = 0;
    while (hi - lo > 0 && hi - lo !== lastSize) {
      const cur = text.slice(lo, hi);
      if (useSpecials && this.rules.has(cur)) break;
      lastSize = hi - lo;
      const preLen = this.findPrefix(cur);
      if (preLen !== 0) {
        const minusPre = cur.slice(preLen);
        if (minusPre && useSpecials && this.rules.has(minusPre)) {
          prefixes.push([lo, lo + preLen]);
          lo += preLen;
          break;
        }
      }
      const sufLen = this.findSuffix(cur.slice(preLen));
      if (sufLen !== 0) {
        const minusSuf = cur.slice(0, cur.length - sufLen);
        if (minusSuf && useSpecials && this.rules.has(minusSuf)) {
          suffixes.push([hi - sufLen, hi]);
          hi -= sufLen;
          break;
        }
      }
      if (preLen && sufLen && preLen + sufLen <= cur.length) {
        prefixes.push([lo, lo + preLen]);
        suffixes.push([hi - sufLen, hi]);
        lo += preLen;
        hi -= sufLen;
      } else if (preLen) {
        prefixes.push([lo, lo + preLen]);
        lo += preLen;
      } else if (sufLen) {
        suffixes.push([hi - sufLen, hi]);
        hi -= sufLen;
      }
    }

    for (const [s, e] of prefixes) out.push(mk(s, e));
    if (hi > lo) {
      const rest = text.slice(lo, hi);
      if (useSpecials && this.rules.has(rest)) special(lo, hi);
      else if (this.url.test(rest)) out.push(mk(lo, hi));
      else {
        this.infix.lastIndex = 0;
        const matches = [...rest.matchAll(this.infix)].filter((m) => m[0].length > 0 || true);
        if (!matches.length) out.push(mk(lo, hi));
        else {
          let start = 0;
          for (const m of matches) {
            const is = m.index!;
            const ie = is + m[0].length;
            if (is === 0) continue; // an infix at the very start is not a split point
            if (is !== start) out.push(mk(lo + start, lo + is));
            if (is !== ie) out.push(mk(lo + is, lo + ie));
            start = ie;
          }
          if (start < rest.length) out.push(mk(lo + start, hi));
        }
      }
    }
    for (let i = suffixes.length - 1; i >= 0; i--) out.push(mk(suffixes[i][0], suffixes[i][1]));
  }

  /** Split on whitespace boundaries and tokenize each chunk (spaCy's _tokenize_affixes). */
  private affixTokens(text: string, useSpecials: boolean): Token[] {
    const out: Token[] = [];
    if (!text) return out;
    let start = 0;
    let inWs = isSpace(text[0]);
    for (let i = 0; i < text.length; i++) {
      const uc = text[i];
      if (isSpace(uc) !== inWs) {
        if (start < i) this.chunk(text.slice(start, i), start, out, useSpecials);
        start = uc === " " ? i + 1 : i;
        inWs = !inWs;
      }
    }
    if (start < text.length) this.chunk(text.slice(start), start, out, useSpecials);
    return out;
  }

  /** Patterns for the special-case matcher: rules whose affix-only tokenization is a token sequence. */
  private patterns?: Map<string, string[][]>;
  private buildPatterns(): Map<string, string[][]> {
    const byFirst = new Map<string, string[][]>();
    for (const key of this.rules.keys()) {
      const hasAffix = this.findPrefix(key) || this.findSuffix(key) || this.hasInfix(key) || key.includes(" ");
      if (!hasAffix) continue;
      const toks = this.affixTokens(key, false).map((t) => t.text);
      if (!toks.length) continue;
      const list = byFirst.get(toks[0]) ?? [];
      list.push(toks);
      byFirst.set(toks[0], list);
    }
    return byFirst;
  }
  private hasInfix(s: string): boolean {
    this.infix.lastIndex = 0;
    return s.search(this.infix) >= 0;
  }

  /** spaCy's _apply_special_cases: a run of tokens that spells a rule key is replaced by the rule's tokens. */
  private applySpecials(text: string, toks: Token[]): Token[] {
    this.patterns ??= this.buildPatterns();
    const spans: Array<[number, number]> = [];
    for (let i = 0; i < toks.length; i++) {
      const cands = this.patterns.get(toks[i].text);
      if (!cands) continue;
      for (const pat of cands) {
        if (i + pat.length > toks.length) continue;
        if (pat.every((p, k) => toks[i + k].text === p)) spans.push([i, i + pat.length]);
      }
    }
    if (!spans.length) return toks;
    // longest first, then earliest; skip a span whose first or last token is already taken
    spans.sort((a, b) => b[1] - b[0] - (a[1] - a[0]) || a[0] - b[0]);
    const seen = new Set<number>();
    const keep: Array<[number, number]> = [];
    for (const [s, e] of spans) {
      if (!seen.has(s) && !seen.has(e - 1)) keep.push([s, e]);
      for (let k = s; k < e; k++) seen.add(k);
    }
    keep.sort((a, b) => a[0] - b[0]);
    const out: Token[] = [];
    let i = 0;
    for (const [s, e] of keep) {
      while (i < s) out.push(toks[i++]);
      const key = text.slice(toks[s].start, toks[e - 1].end);
      const rule = this.rules.get(key);
      if (!rule) continue; // not a rule once the spaces between the tokens are counted: leave the tokens alone
      let p = toks[s].start;
      for (const t of rule) {
        out.push({ start: p, end: p + t.orth.length, text: t.orth, norm: t.norm ?? this.normOf(t.orth) });
        p += t.orth.length;
      }
      i = e;
    }
    while (i < toks.length) out.push(toks[i++]);
    return out;
  }

  tokenize(text: string): Token[] {
    return this.applySpecials(text, this.affixTokens(text, true));
  }
}

/** spaCy's word_shape: letters become X or x, digits d, runs longer than four are cut to four. */
export function wordShape(text: string): string {
  const chars = [...text];
  if (chars.length >= 100) return "LONG";
  const shape: string[] = [];
  let last = "";
  let seq = 0;
  for (const c of chars) {
    let sc: string;
    if (/\p{L}/u.test(c)) sc = c !== c.toLowerCase() && c === c.toUpperCase() ? "X" : "x";
    else if (/\p{Nd}/u.test(c)) sc = "d";
    else sc = c;
    if (sc === last) seq++;
    else {
      seq = 0;
      last = sc;
    }
    if (seq < 4) shape.push(sc);
  }
  return shape.join("");
}

export const prefixOf = (s: string) => [...s][0] ?? "";
export const suffixOf = (s: string) => [...s].slice(-3).join("");
export { allSpace };
