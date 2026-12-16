/** Read-back check for a saved PDF: every place text can hide (page text including text outside the page, annotations, links,
 *  properties, attachments, and every string stored anywhere in the file). Port of the PDF half of find_leaks. */
import * as mupdf from "mupdf";
import { STEXT_FULL } from "../files/pdfwrite";
import { tokenLine } from "./verify";
import type { Leak } from "./verify";

const SEP = " \x00 ";
const haystack = (strings: string[]) => " " + strings.filter(Boolean).map(tokenLine).join(SEP) + " ";
const safeDecode = (v: string): string => { try { return decodeURIComponent(v); } catch { return v; } };

const latin1 = (b: Uint8Array): string => { let s = ""; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192)); return s; };
const ESC: Record<string, number> = { n: 10, r: 13, t: 9, b: 8, f: 12 };

function decodeBytes(b: number[]): string {
  if (b[0] === 0xfe && b[1] === 0xff) { let s = ""; for (let i = 2; i + 1 < b.length; i += 2) s += String.fromCharCode((b[i] << 8) | b[i + 1]); return s; }
  return String.fromCharCode(...b);
}

/** Text of the literal (...) and hex <...> strings in a PDF object or content stream, decoded as well as we can. */
export function pdfStrings(raw: string): string[] {
  const out: string[] = [];
  for (const m of raw.matchAll(/\((?:\\[\s\S]|[^\\()])*\)/g)) {
    const body = m[0].slice(1, -1), bytes: number[] = [];
    for (let i = 0; i < body.length; i++) {
      const ch = body[i];
      if (ch !== "\\") { bytes.push(ch.charCodeAt(0) & 255); continue; }
      const oct = /^[0-7]{1,3}/.exec(body.slice(i + 1));
      if (oct) { bytes.push(parseInt(oct[0], 8) & 255); i += oct[0].length; }
      else { const e = body[++i]; bytes.push(e === undefined ? 92 : (ESC[e] ?? e.charCodeAt(0)) & 255); }
    }
    out.push(decodeBytes(bytes));
  }
  for (const m of raw.matchAll(/<([0-9A-Fa-f\s]{4,})>/g)) {
    const hex = m[1].replace(/\s/g, "");
    if (hex.length % 2) continue;
    const bytes = hex.match(/../g)!.map((h) => parseInt(h, 16));
    out.push(decodeBytes(bytes));
  }
  return out;
}

type Source = [string, string[]];

function* pdfSources(data: Uint8Array): Generator<Source> {
  const doc = mupdf.Document.openDocument(data, "application/pdf") as mupdf.PDFDocument;
  const pages = doc.countPages();
  for (let i = 0; i < pages; i++) {
    const page = doc.loadPage(i) as mupdf.PDFPage;
    yield [`the text of page ${i + 1}`, [page.toStructuredText(STEXT_FULL).asText()]];
    const notes: string[] = [];
    for (const a of page.getAnnotations()) { for (const f of ["getContents", "getAuthor", "getSubject"] as const) { try { notes.push((a as any)[f]()); } catch { /* no such field */ } } }
    for (const w of page.getWidgets()) { try { notes.push(String((w as any).getValue?.() ?? ""), (w as any).getName?.() ?? "", (w as any).getLabel?.() ?? ""); } catch { /* skip */ } }
    for (const l of page.getLinks()) notes.push(safeDecode(l.getURI?.() ?? ""));
    yield [`the comments, form fields or links on page ${i + 1}`, notes];
  }
  const props: string[] = [];
  for (const k of ["Title", "Author", "Subject", "Keywords", "Creator", "Producer", "CreationDate", "ModDate"]) { try { props.push(doc.getMetaData("info:" + k) ?? ""); } catch { /* none */ } }
  yield ["the document properties", props];
  const files: string[] = [];
  for (const [name, ref] of Object.entries(doc.getEmbeddedFiles())) {
    files.push(name);
    try { const b = doc.getEmbeddedFileContents(ref); if (b) files.push(latin1(b.asUint8Array())); } catch { /* unreadable */ }
  }
  yield ["the attached files", files];
  const n = doc.countObjects();
  for (let x = 1; x < n; x++) { // last resort: every string stored anywhere in the file
    try {
      const obj = doc.newIndirect(x).resolve();
      if (obj.isNull()) continue;
      let strings = pdfStrings(obj.toString(true, true));
      if (obj.isStream()) {
        const sub = obj.get("Subtype");
        const isImage = sub.isName() && sub.asName() === "Image";
        const isFont = !obj.get("Length1").isNull() || (sub.isName() && /Type1C|CIDFontType0C|OpenType/.test(sub.asName()));
        if (!isImage && !isFont) {
          const body = pdfStrings(latin1(obj.readStream().asUint8Array()));
          strings = strings.concat(body.join(""), body.join(" ")); // a word can be split into pieces for kerning
        }
      }
      yield [`PDF object ${x}`, strings];
    } catch { continue; }
  }
}

export function findPdfLeaks(data: Uint8Array, originals: Iterable<string>): Leak[] {
  const needles = new Map<string, string>();
  for (const o of originals) { const line = tokenLine(o); if (line) needles.set(` ${line} `, needles.get(` ${line} `) ?? o); }
  const found = new Map<string, string[]>();
  for (const [where, strings] of pdfSources(data)) {
    const hay = haystack(strings);
    for (const [needle, original] of needles) {
      if (hay.includes(needle)) { const w = found.get(original) ?? []; if (!w.includes(where)) { w.push(where); found.set(original, w); } }
    }
  }
  const out: Leak[] = [];
  for (const [original, wheres] of [...found].sort((a, b) => a[0].toLowerCase().localeCompare(b[0].toLowerCase()))) {
    let named = wheres.filter((w) => !w.startsWith("PDF object"));
    if (!named.length) named = ["other data stored in the file"]; // only the raw scan found it: say so in plain words
    for (const w of named) out.push([original, w]);
  }
  return out;
}

/** Pictures left in a saved PDF: image objects anywhere in the file, and images the page still draws. */
export function findPdfPictures(data: Uint8Array): Leak[] {
  const doc = mupdf.Document.openDocument(data, "application/pdf") as mupdf.PDFDocument;
  const out: Leak[] = [];
  const pages = doc.countPages();
  for (let i = 0; i < pages; i++) {
    const st = (doc.loadPage(i) as mupdf.PDFPage).toStructuredText(STEXT_FULL + ",preserve-images");
    let n = 0;
    st.walk({ onImageBlock() { n++; } });
    if (n) out.push(["a picture", `page ${i + 1}`]);
  }
  const total = doc.countObjects();
  for (let x = 1; x < total; x++) {
    try {
      const obj = doc.newIndirect(x).resolve();
      if (obj.isNull() || !obj.isStream()) continue;
      const sub = obj.get("Subtype");
      if (sub.isName() && sub.asName() === "Image") { out.push(["a picture", `PDF object ${x}`]); break; }
    } catch { continue; }
  }
  return out;
}
