/**
 * Rules that rely on the words around a value: "Address: ...", "Patient ID: ...", "Prepared by KONZE", and
 * company names that end in a legal suffix (Ltd, LLC, GmbH...). Ported from the desktop detect.py.
 */
import { finditer, rx } from "./py";
import { NAME_STARTERS } from "./words";
import type { Raw } from "./types";

// ---- company names
const NAME_W = String.raw`(?:[A-Z][\w&'\u2019\-]*|&)`;
const SUF_STRONG =
  String.raw`(?:Pte\.?\s+Ltd|Sdn\.?\s+Bhd|S\.p\.A\.|S\.A\.S?\.?|B\.V\.|N\.V\.|SpA|SAS|AG|Oy|AB|Pvt\.?\s+Ltd|Pty\.?\s+Ltd|Private\s+Limited|Pty\s+Limited|Ltd|LLC|LLP|Inc|Corp|GmbH|PLC)`;
const COMPANY_RES = [
  rx(String.raw`\b(?<addr>` + NAME_W + String.raw`(?:\s+` + NAME_W + String.raw`){0,5}\s+` + SUF_STRONG + String.raw`)(?![\w])`),
  rx(String.raw`\b(?<addr>` + NAME_W + String.raw`(?:\s+` + NAME_W + String.raw`){1,5}\s+(?:Limited|Corporation|Incorporated))(?![\w])`),
];

const NM = String.raw`[A-Z][\w&'\u2019.\-]*(?:[ \t]+[A-Z][\w&'\u2019.\-]*){0,3}`;
const PARTY_RES = [
  // "Prepared by KONZE", "Client: ACME CORP": an all-capitals name right after a party phrase is a company
  rx(
    String.raw`(?i:prepared (?:by|for)|submitted (?:by|to|for)|presented (?:by|to)|issued (?:by|to)|proposal (?:from|for)|offer from|(?:client|vendor|supplier|provider|customer|company|employer|organi[sz]ation|contractor|licensor|licensee|landlord|tenant)[ \t]*:)[ \t]*(?<addr>[A-Z]{3,}(?:[ \t]+[A-Z]{2,}){0,3})(?![A-Za-z])`,
  ),
  // "For Right Education Team": a team named after a company
  rx(String.raw`\b(?:For|Dear|Hi|Hello|To)[ \t]+(?<addr>` + NM + String.raw`)[ \t]+Team\b`),
];

/** Company names that end in a legal suffix: the suffix proves it is a company. */
export function companyResults(text: string): Raw[] {
  const out: Raw[] = [];
  for (const re of COMPANY_RES) {
    for (const m of finditer(re, text)) {
      let [s, e] = m.spans.addr!;
      for (;;) {
        // drop sentence-starting words that were captured with the name ("Contact Bright Path Ltd")
        const m2 = /^(\S+)\s+(?=\S)/.exec(text.slice(s, e));
        if (m2 && NAME_STARTERS.has(m2[1].replace(/^[,.;:()]+|[,.;:()]+$/g, "").toLowerCase()) && e - s > m2[0].length + 3) s += m2[0].length;
        else break;
      }
      out.push({ type: "ORGANIZATION", start: s, end: e, score: 0.9 });
    }
  }
  for (const re of PARTY_RES) {
    for (const m of finditer(re, text)) {
      const [s, e] = m.spans.addr!;
      out.push({ type: "ORGANIZATION", start: s, end: e, score: 0.9, party: true });
    }
  }
  return out;
}

// ---- label-based addresses and identifiers
const TERM =
  String.raw`(?=\n|\r|\s{2,}|\s\|\s|(?i:\s*\((?:the|hereinafter|herein|referred|\"|\u201c)|\s+(?:email|e-mail|tel|telephone|phone|mobile|mob|fax|personal|date of birth|dob|linkedin)\b|\s+(?:or|and)\s+(?:by|the|his|her)\b)|;|\Z|(?<!Nr)(?<!Opp)(?<!No)(?<!St)(?<!Rd)(?<!Dr)(?<!Fl)(?<!Ste)(?<!nr)(?<!opp)\.\s+[A-Z]|\.\Z)`;
const ADDR_LABELS = [
  String.raw`(?<!mail )(?<!web )(?<!IP )(?i:(?:home |mailing |billing |postal |registered |business |office |street |delivery )?address)\s*[:\-]\s*`,
  String.raw`(?i:bill to|ship to|deliver to|sold to)\s*:\s*(?:[A-Z][\w'\u2019.\-]+(?: [A-Z][\w'\u2019.\-]+){0,3},\s+)?`,
  String.raw`(?i:residing at|resides at|resident at|domiciled at|living at|located at|situated at|situate at)\s+`,
  String.raw`(?i:(?:registered|principal|head|corporate|business) office(?: is| of [^\n,]{0,40})?(?: situated| located)?\s+at|principal place of business(?: is)?(?: situated| located)?(?: at)?|having (?:its|their) (?:registered |principal |corporate )?office at|with (?:its|their) (?:registered |principal |corporate )?office at)\s*[:,]?\s*`,
];
const ADDR_RES = ADDR_LABELS.map((l) => rx(l + String.raw`(?<addr>[^\n]{6,160}?)` + TERM));
ADDR_RES.push(rx(String.raw`,\s+of\s+(?<addr>[^\n()]{8,160}?)(?=\s+\((?:the|"))`));

const ID_RES = [
  rx(
    String.raw`(?i:\b(?:national insurance(?:\s*/\s*tax)?|tax|social security|patient|employee|staff|student|member|membership|customer|client|account|policy|passport|driver'?s? licen[cs]e|licen[cs]e|insurance)\s*(?:id|number|no\.?|#))\s*[:#]?\s+(?<addr>[A-Z0-9][A-Z0-9\-/]{4,24})\b`,
  ),
  rx(String.raw`\b(?<addr>(?:MRN|EMP|CUST|ACC)[- ]?\d{5,10})\b`),
  // business and tax numbers: generic labels (number word required), then specific labels (number word optional)
  rx(
    String.raw`(?i:\b(?:company|registration|registered|business|entity|corporate|incorporation|tax|vat|gst|trade|licen[cs]e)\s*(?:id|number|no\.?|#))\s*[:#]?\s+(?<addr>(?:[A-Z]{1,3}[- ]?)?\d[A-Z0-9\-/]{4,24})\b`,
  ),
  rx(String.raw`\b(?:NZBN|ABN|ACN|GSTIN|GST|PAN|CIN|EIN|TFN|IRD|UEN|CRN|VAT)\b(?i:\s*(?:id|number|no\.?|#))?\s*[:#]?\s*(?<addr>(?:GB)?\d[\d \-]{6,20}\d|[A-Z0-9]{9,21})\b`),
  rx(String.raw`\b(?<addr>94\d{2}[ ]?\d{4}[ ]?\d{4}[ ]?\d)\b`),
  rx(String.raw`\b(?<addr>\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z])\b`),
  rx(String.raw`\b(?<addr>[LU]\d{5}[A-Z]{2}\d{4}[A-Z]{3}\d{6})\b`),
  rx(String.raw`\b(?<addr>[A-Z]{5}\d{4}[A-Z])\b`),
  rx(String.raw`\b(?<addr>[A-CEGHJ-PR-TW-Z][A-CEGHJ-NPR-TW-Z]\s?\d{2}\s?\d{2}\s?\d{2}\s?[A-D])\b`),
];

const STREET_LINE = rx(
  String.raw`^[ \t]*(?:(?:Unit|Flat|Apt\.?|Suite|Level|Floor|Lot|Blk|Block)[ \t]+)?(?!(?:19|20)\d\d\b)\d+[A-Za-z]?(?:[/\-]\d+[A-Za-z]?)?,?[ \t]+(?:[A-Za-z0-9'\u2019.\-]+[ \t]+){0,7}?(?:Street|St|Road|Rd|Avenue|Ave|Drive|Dr|Lane|Ln|Boulevard|Blvd|Way|Court|Ct|Place|Pl|Terrace|Crescent|Cres|Highway|Hwy|Parade|Close|Square|Circle|Village|Subdivision)\b[^\n]{0,80}`,
  "m",
);

const rtrimLen = (s: string) => s.replace(/\s+$/, "").length;
const ltrimLen = (s: string) => s.length - s.replace(/^\s+/, "").length;

/** A postal address written as a block with no label: a street line, then up to three short lines below it. */
function blockAddresses(text: string): Raw[] {
  const out: Raw[] = [];
  for (const m of finditer(STREET_LINE, text)) {
    const first = m.index + ltrimLen(m.text);
    const lines: Array<[number, number]> = [[first, m.end]];
    let end = m.end;
    for (let k = 0; k < 3; k++) {
      if (text.slice(end, end + 1) !== "\n") break;
      const ls = end + 1;
      let le = text.indexOf("\n", ls);
      if (le < 0) le = text.length;
      const raw = text.slice(ls, le);
      const line = raw.trim();
      if (
        !line ||
        line.length > 60 ||
        line.split(/\s+/).length > 7 ||
        !/[A-Z]/.test(line) ||
        /[@|:]|https?|www\.|\.(?:com|co|nz|org|net)\b/.test(line) ||
        /^(mobile|phone|tel|cell|email|e-mail|linkedin|website|fax|dob)\b/i.test(line) ||
        (line.match(/\d/g) ?? []).length > 8 ||
        /^(dear|to whom|re:|subject|date|ref)\b/i.test(line) ||
        (/[.:?!]$/.test(line) && !/\d/.test(line))
      )
        break;
      lines.push([ls + ltrimLen(raw), ls + rtrimLen(raw)]);
      end = le;
    }
    for (const [s, e] of lines) out.push({ type: "ADDRESS", start: s, end: e, score: 0.85 });
  }
  return out;
}

export function labelResults(text: string): Raw[] {
  const out: Raw[] = [];
  for (const [kind, res] of [
    ["ADDRESS", ADDR_RES],
    ["ID", ID_RES],
  ] as const) {
    for (const re of res) {
      for (const m of finditer(re, text)) {
        const [s, e0] = m.spans.addr!;
        let e = e0;
        while (e > s && " .,".includes(text[e - 1])) e--;
        const v = text.slice(s, e);
        if (kind === "ID" && !/\d/.test(v)) continue;
        if (kind === "ADDRESS" && (v.includes("@") || v.toLowerCase().startsWith("http") || !/[A-Za-z]/.test(v))) continue;
        out.push({ type: kind, start: s, end: e, score: 0.9 });
      }
    }
  }
  return [...out, ...blockAddresses(text)];
}
