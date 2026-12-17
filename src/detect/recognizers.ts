/**
 * Pattern recognizers that the desktop app gets from Presidio (email, phone, URL, SSN, credit card, IBAN)
 * plus its own custom ones (case numbers, street addresses) and a date recognizer.
 * Dates come from the language model on the desktop; here a rule finds the full formats instead.
 */
import { findPhoneNumbersInText } from "libphonenumber-js/max";
import type { CountryCode } from "libphonenumber-js";
import { parse as parseDomain } from "tldts";
import { finditer, rx } from "./py";
import { URL_TLDS } from "./tlds";
import type { Raw } from "./types";

interface Pattern {
  re: RegExp;
  score: number;
  /** true, false, or undefined for "no opinion" (as in Presidio's validate_result) */
  validate?: (t: string) => boolean | undefined;
  /** Presidio's invalidate_result: true drops the match */
  invalidate?: (t: string) => boolean;
}

function run(type: string, patterns: Pattern[], text: string): Raw[] {
  const out: Raw[] = [];
  for (const p of patterns) {
    for (const m of finditer(p.re, text)) {
      if (m.text === "") continue;
      let score = p.score;
      if (p.validate) {
        const v = p.validate(m.text);
        if (v === true) score = 1;
        else if (v === false) score = 0;
      }
      if (p.invalidate && p.invalidate(m.text)) score = 0;
      if (score > 0) out.push({ type, start: m.index, end: m.end, score });
    }
  }
  return out;
}

/** Presidio's remove_duplicates: drop a result that sits inside another result of the same type. */
export function removeDuplicates(results: Raw[]): Raw[] {
  const sorted = [...results].sort((a, b) => b.score - a.score || a.start - b.start || b.end - b.start - (a.end - a.start));
  const kept: Raw[] = [];
  for (const r of sorted) {
    if (r.score === 0) continue;
    const dup = kept.some((k) => k.type === r.type && k.start <= r.start && k.end >= r.end);
    if (!dup) kept.push(r);
  }
  return kept;
}

// ---- email
const EMAIL = rx(
  String.raw`\b((([!#$%&'*+\-/=?^_` + "`" + String.raw`{|}~\w])|([!#$%&'*+\-/=?^_` + "`" + String.raw`{|}~\w][!#$%&'*+\-/=?^_` + "`" + String.raw`{|}~\.\w]{0,}[!#$%&'*+\-/=?^_` + "`" + String.raw`{|}~\w]))[@]\w+(?:-+\w+)*(?:\.\w+(?:-+\w+)*)+)\b`,
  "ims",
);

function validSuffix(domain: string): boolean {
  const r = parseDomain(domain, { allowPrivateDomains: false });
  return r.isIcann === true && !!r.publicSuffix && !!r.domain;
}

const emailRecognizer = (text: string): Raw[] =>
  run("EMAIL_ADDRESS", [{ re: EMAIL, score: 0.5, validate: (t) => validSuffix(t.slice(t.indexOf("@") + 1)) }], text);

// ---- URL
const BASE_URL =
  String.raw`((www\d{0,3}[.])?[a-z0-9.\-]{1,253}[.](?:` + URL_TLDS.join("|") + String.raw`)(?:/[^\s()<>\"']*)?)`;
const URL_PATTERNS: Pattern[] = [
  { re: rx("(?:https?://)" + BASE_URL, "ims"), score: 0.6 },
  { re: rx(BASE_URL, "ims"), score: 0.5 },
  { re: rx(String.raw`["']` + "(https?://" + BASE_URL + String.raw`)["']`, "ims"), score: 0.6 },
  { re: rx(String.raw`["']` + "(" + BASE_URL + String.raw`)["']`, "ims"), score: 0.5 },
];
const urlRecognizer = (text: string) => run("URL", URL_PATTERNS, text);

// ---- phone (libphonenumber, the same library family Presidio uses)
/** A full numeric date (day-month-year, month-day-year or year-month-day, one kind of separator, a plausible day and month). */
export function looksLikeDate(t: string): boolean {
  const m = /^(\d{1,4})([-./])(\d{1,2})\2(\d{1,4})$/.exec(t.trim());
  if (!m) return false;
  const [a, b, c] = [Number(m[1]), Number(m[3]), Number(m[4])];
  const year = (n: number, len: number) => len === 4 && n >= 1900 && n <= 2100;
  const dm = (x: number, y: number) => (x >= 1 && x <= 31 && y >= 1 && y <= 12);
  if (year(c, m[4].length)) return dm(a, b) || dm(b, a); // 05-11-2026 or 11-05-2026
  if (year(a, m[1].length)) return dm(c, b) || dm(b, c); // 2026-11-05
  return false;
}
const PHONE_REGIONS: CountryCode[] = ["US", "GB", "DE", "FR", "IL", "IN", "CA", "BR"];
function phoneRecognizer(text: string): Raw[] {
  const out: Raw[] = [];
  for (const region of PHONE_REGIONS) {
    for (const f of findPhoneNumbersInText(text, region)) {
      if (!f.number.isValid()) continue; // leniency "valid", as in the desktop app
      // newer phone metadata accepts some Israeli-style 8-digit numbers: "(2005 - 2007" is a year range, not a phone number
      if ((text.slice(f.startsAt, f.endsAt).match(/\d/g) ?? []).length < 7) continue; // amounts like "7213.00"
      if (/^\(?\s*\d{4}\s*[-\u2013\u2014]\s*\d{4}\s*\)?$/.test(text.slice(f.startsAt, f.endsAt))) continue;
      if (looksLikeDate(text.slice(f.startsAt, f.endsAt))) continue; // "05-11-2026" is accepted as a number by some regions' metadata
      out.push({ type: "PHONE_NUMBER", start: f.startsAt, end: f.endsAt, score: 0.4 });
    }
  }
  return removeDuplicates(out);
}

// ---- US social security number
function ssnInvalid(t: string): boolean {
  const delim: Record<string, number> = {};
  for (const c of t) if (c === "." || c === "-" || c === " ") delim[c] = (delim[c] ?? 0) + 1;
  if (Object.keys(delim).length > 1) return true;
  const d = [...t].filter((c) => /\d/.test(c)).join("");
  if ([...d].every((c) => c === d[0])) return true;
  if (d.slice(3, 5) === "00" || d.slice(5) === "0000") return true;
  if (d.slice(0, 3) === "000" || d.slice(0, 3) === "666") return true;
  if (["123456789", "987654320", "078051120"].includes(d)) return true;
  return false;
}
const SSN_PATTERNS: Pattern[] = [
  [String.raw`\b([0-9]{5})-([0-9]{4})\b`, 0.05],
  [String.raw`\b([0-9]{3})-([0-9]{6})\b`, 0.05],
  [String.raw`\b(([0-9]{3})-([0-9]{2})-([0-9]{4}))\b`, 0.05],
  [String.raw`\b[0-9]{9}\b`, 0.05],
  [String.raw`\b([0-9]{3})[- .]([0-9]{2})[- .]([0-9]{4})\b`, 0.5],
].map(([s, score]) => ({ re: rx(s as string, "ims"), score: score as number, invalidate: ssnInvalid }));
const ssnRecognizer = (text: string) => run("US_SSN", SSN_PATTERNS, text);

// ---- credit card (pattern + Luhn)
function luhn(t: string): boolean {
  const digits = [...t.replace(/[- ]/g, "")].map(Number);
  let sum = 0;
  digits
    .slice()
    .reverse()
    .forEach((d, i) => {
      if (i % 2 === 1) {
        const x = d * 2;
        sum += x > 9 ? x - 9 : x;
      } else sum += d;
    });
  return sum % 10 === 0;
}
const CARD = rx(String.raw`\b(?!1\d{12}(?!\d))((4\d{3})|(5[0-5]\d{2})|(6\d{3})|(1\d{3})|(3\d{3}))[- ]?(\d{3,4})[- ]?(\d{3,4})[- ]?(\d{3,5})\b`, "ims");
const cardRecognizer = (text: string) => run("CREDIT_CARD", [{ re: CARD, score: 0.3, validate: (t) => luhn(t) }], text);

// ---- IBAN (generic pattern, mod-97 checksum, length per country)
const IBAN_LENGTHS: Record<string, number> = Object.fromEntries(
  `AD24 AE23 AL28 AT20 AZ28 BA20 BE16 BG22 BH22 BR29 BY28 CH21 CR22 CY28 CZ24 DE22 DK18 DO28 EE20 EG29 ES24 FI18 FO18 FR27 GB22 GE22 GI23 GL18 GR27 GT28 HR21 HU28 IE22 IL23 IQ23 IS26 IT27 JO30 KW30 KZ20 LB28 LC32 LI21 LT20 LU20 LV21 MC27 MD24 ME22 MK19 MR27 MT31 MU30 NL18 NO15 PK24 PL28 PS29 PT25 QA29 RO24 RS22 SA24 SC31 SE24 SI19 SK24 SM27 ST25 SV28 TL23 TN24 TR26 UA29 VA22 VG24 XK20`
    .split(" ")
    .map((s) => [s.slice(0, 2), Number(s.slice(2))]),
);
function ibanValid(t: string): boolean {
  const s = t.replace(/[- ]/g, "");
  if (IBAN_LENGTHS[s.slice(0, 2)] !== s.length) return false;
  const moved = s.slice(4) + s.slice(0, 4);
  let rem = 0;
  for (const ch of moved) {
    const v = /\d/.test(ch) ? ch : String(ch.charCodeAt(0) - 55);
    for (const d of v) rem = (rem * 10 + Number(d)) % 97;
  }
  return rem === 1;
}
const IBAN = rx(String.raw`(?<![A-Z0-9])([A-Z]{2}[0-9]{2}(?:[ -]?[A-Z0-9]{4}){2,6})((?:[ -]?[A-Z0-9]{4})?)((?:[ -]?[A-Z0-9]{1,3})?)(?![A-Z0-9])`, "ms");
function ibanRecognizer(text: string): Raw[] {
  const out: Raw[] = [];
  for (const m of finditer(IBAN, text)) {
    for (let g = m.groupSpans.length - 1; g >= 1; g--) {
      const sp = m.groupSpans[g];
      const end = sp && sp[1] > 0 ? sp[1] : m.end;
      const cur = text.slice(m.index, end);
      if (cur === "") continue;
      if (ibanValid(cur)) {
        out.push({ type: "IBAN_CODE", start: m.index, end, score: 1 });
        break;
      }
    }
  }
  return out;
}

// ---- case numbers (custom)
const CASE = rx(String.raw`(?-i:\b[A-Z]{1,4}-\d{4}-\d{3,8}\b)`, "ms");
const caseRecognizer = (text: string) => run("CASE_NUMBER", [{ re: CASE, score: 0.85 }], text);

// ---- street addresses (custom)
const street =
  String.raw`\b\d{1,5}\s+(?:[A-Z][\w'.-]*\s+){1,4}(?:Street|St|Road|Rd|Avenue|Ave|Lane|Ln|Drive|Dr|Boulevard|Blvd|Way|Court|Ct|Via|Place|Pl)\b(?:,?\s+[A-Z][a-z]+){0,3}(?:,?\s+[A-Z]{1,2}\d[A-Z\d]?\s?\d[A-Z]{2}|,?\s+(?:[A-Z]{2}\s+)?\d{5}(?:-\d{4})?)?(?:,\s+[A-Z][a-z]+(?:\s[A-Z][a-z]+)*)?`;
const euro = String.raw`\b\d{1,5}\s+(?:Via|Rue|Calle|Strasse|Straße|Viale|Piazza)\s+[A-Z]\w+(?:,\s*[A-Z]\w+\s+\d{4,5})?(?:,\s*[A-Z][a-z]+(?:\s[A-Z][a-z]+)*)?`;
const part = String.raw`(?:(?:de|du|des|la|le|l'|di|del|della|dei|da|do|dos|das|van|von|der|den|y)\s+)*`;
const word = String.raw`[A-ZÀ-Ý][\wÀ-ÿ'’\-]*`;
const tail = String.raw`(?:,?\s*\d{4,5}(?:-\d{3,4})?\s+` + word + String.raw`(?:[ -]` + word + String.raw`){0,2})?(?:,\s*` + word + String.raw`(?: ` + word + String.raw`)?)?`;
const kinds =
  String.raw`(?:Rue|Avenue|Boulevard|Bd|Allée|Chemin|Place|Via|Viale|Piazza|Corso|Calle|Carrer|Avenida|Paseo|Plaza|Rua|Strada|Strasse|Straße)`;
const numberFirst = String.raw`\b\d{1,5}[A-Za-z]?,?\s+` + kinds + String.raw`\s+` + part + word + String.raw`(?:\s+` + word + String.raw`){0,2}` + tail;
const streetFirst = String.raw`\b` + kinds + String.raw`\s+` + part + word + String.raw`(?:\s+` + word + String.raw`){0,2},?\s+\d{1,5}[A-Za-z]?` + tail;
const german = String.raw`\b[A-ZÄÖÜ][\wäöüß\-]*(?:straße|strasse|weg|platz|allee|gasse)\s+\d{1,4}[a-z]?` + String.raw`(?:,?\s*\d{5}\s+` + word + String.raw`)?`;
const postcodeLine =
  String.raw`^[ \t]*(?:\d{4,5}(?:-\d{3,4})?\s+` + word + String.raw`(?:[ -]` + word + String.raw`){0,2}|` + word + String.raw`(?: ` + word + String.raw`)?,\s*[A-Z]{2}\s+\d{5}(?:-\d{4})?)(?:,\s*` + word + String.raw`(?: ` + word + String.raw`)?)?[ \t]*$`;
const floor =
  String.raw`\b\d{1,4}(?:[-/]\d{1,4})?,\s*\d{1,2}(?:st|nd|rd|th)\s+Floor(?:,\s*(?:[A-Z][\w'.&-]*|Nr\.?|Opp\.?)(?:\s+(?:[A-Z][\w'.&-]*|Nr\.?|Opp\.?|of|the)){0,4})*(?:[,\s\u2013-]+[1-9]\d{5})?`;
const ADDRESS_PATTERNS: Pattern[] = [
  { re: rx("(?-i:" + floor + ")", "ms"), score: 0.85 },
  { re: rx("(?-i:" + street + ")", "ms"), score: 0.8 },
  { re: rx("(?-i:" + euro + ")", "ms"), score: 0.8 },
  ...[numberFirst, streetFirst, german, postcodeLine].map((p) => ({ re: rx("(?-i:" + p + ")", "ms"), score: 0.8 })),
];
const addressRecognizer = (text: string) => run("ADDRESS", ADDRESS_PATTERNS, text);

// ---- dates (full formats only; a bare year is not a date worth asking about)
const MONTH = String.raw`(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?`;
const DATE_PATTERNS: Pattern[] = [
  String.raw`\b\d{1,2}(?:st|nd|rd|th)?\s+(?:of\s+)?` + MONTH + String.raw`,?\s+\d{4}\b`,
  MONTH + String.raw`\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{4}\b`,
  String.raw`\b\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\b`,
  String.raw`\b\d{4}-\d{2}-\d{2}\b`,
  String.raw`\b` + MONTH + String.raw`\s+\d{4}\b`,
].map((s) => ({ re: rx(s, "i"), score: 0.85 }));
const dateRecognizer = (text: string) => run("DATE_TIME", DATE_PATTERNS, text);

/** All pattern-based findings for a text, with Presidio's same-type duplicate removal applied. */
export function patternResults(text: string): Raw[] {
  return removeDuplicates([
    ...emailRecognizer(text),
    ...urlRecognizer(text),
    ...phoneRecognizer(text),
    ...ssnRecognizer(text),
    ...cardRecognizer(text),
    ...ibanRecognizer(text),
    ...caseRecognizer(text),
    ...addressRecognizer(text),
    ...dateRecognizer(text),
  ]);
}
