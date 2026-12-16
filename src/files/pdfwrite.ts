/**
 * PDF redaction with MuPDF (the same engine PyMuPDF wraps, built for the browser by mupdf.js).
 * Port of pdfparts.py and the PDF half of redact.py: the text under each approved string is removed from the page
 * content, a grey box with the placeholder is drawn in its place, and everything a reader cannot see is removed.
 */
import * as mupdf from "mupdf";
import { makePlaceholder } from "../redact/mapping";
import type { Style } from "../redact/mapping";
import { tokenLine } from "../redact/verify";

type Rect = [number, number, number, number];
export interface Word { r: Rect; t: string; block: number; line: number; c: Array<[number, number]> /* x range of each character */ }

export const STEXT_FULL = "preserve-whitespace,ignore-actualtext,clip=no"; // text placed outside the page is still in the file
const STEXT_PAGE = "preserve-whitespace,ignore-actualtext";

const HIDDEN_ANNOTS = new Set(["Text", "Popup", "FileAttachment", "Sound", "Movie", "Screen", "RichMedia", "3D", "Projection", "PrinterMark", "TrapNet"]);
// catalog entries a reader does not see: bookmarks, accessibility tags (alt text, "actual text"), forms and signatures
const CATALOG_DROP = ["Outlines", "StructTreeRoot", "MarkInfo", "AcroForm", "PageLabels", "Threads", "SpiderInfo", "PieceInfo", "Perms", "Legal", "Metadata",
  "Dests", "OpenAction", "AA", "URI"];
const BIG = 100000;

const rectOf = (q: number[]): Rect => [Math.min(q[0], q[2], q[4], q[6]), Math.min(q[1], q[3], q[5], q[7]), Math.max(q[0], q[2], q[4], q[6]), Math.max(q[1], q[3], q[5], q[7])];
const inter = (a: Rect, b: Rect): Rect => [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
const area = (r: Rect) => Math.max(0, r[2] - r[0]) * Math.max(0, r[3] - r[1]);
const meets = (a: Rect, b: Rect) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];

/** Words on a page with their boxes and the block and line they sit in (what PyMuPDF's get_text("words") gives). */
export function pageWords(page: mupdf.Page, options = STEXT_PAGE, sort = false): Word[] {
  const st = page.toStructuredText(options);
  const words: Word[] = [];
  let block = -1, line = -1, cur: Word | null = null;
  st.walk({
    beginTextBlock() { block++; },
    beginLine() { line++; cur = null; },
    onChar(c, _o, _f, _s, quad) {
      if (/\s/u.test(c)) { cur = null; return; }
      const r = rectOf(quad as number[]);
      if (!cur) { cur = { r, t: "", block, line, c: [] }; words.push(cur); }
      cur.t += c;
      for (let k = 0; k < c.length; k++) cur.c.push([r[0], r[2]]); // a character made of two code units counts twice, so indexes stay aligned with the string
      cur.r = [Math.min(cur.r[0], r[0]), Math.min(cur.r[1], r[1]), Math.max(cur.r[2], r[2]), Math.max(cur.r[3], r[3])];
    },
  });
  st.destroy?.();
  if (sort) {
    const bb = new Map<number, Rect>();
    for (const w of words) { const b = bb.get(w.block); bb.set(w.block, b ? [Math.min(b[0], w.r[0]), Math.min(b[1], w.r[1]), 0, 0] : [w.r[0], w.r[1], 0, 0]); }
    return words.map((w, i) => ({ w, i })).sort((a, b) => {
      const A = bb.get(a.w.block)!, B = bb.get(b.w.block)!;
      return A[1] - B[1] || A[0] - B[0] || a.w.block - b.w.block || a.i - b.i;
    }).map((x) => x.w);
  }
  return words;
}

// ---------------------------------------------------------------- finding text on the page
const isAlnumCh = (c: string) => /[\p{L}\p{N}]/u.test(c);
const alnum = (s: string) => [...s.toLowerCase()].filter(isAlnumCh).join("");
const COMPOUND = /(?<=[\p{L}\p{N}_])[-‐-―/](?=[\p{L}\p{N}_])/gu;

/** "Education-supplied" or "Client/Provider" is one word in the PDF, but a name can end at the hyphen or slash. */
function splitCompounds(words: Word[]): Word[] {
  const out: Word[] = [];
  for (const w of words) {
    const cuts = [...w.t.matchAll(COMPOUND)].map((m) => m.index!);
    if (!cuts.length) { out.push(w); continue; }
    const edges = [0, ...cuts.map((c) => c + 1)], ends = [...cuts, w.t.length];
    edges.forEach((a, i) => {
      const b = ends[i], c = w.c.slice(a, b);
      out.push({ ...w, t: w.t.slice(a, b), c, r: [c.length ? Math.min(...c.map((x) => x[0])) : w.r[0], w.r[1], c.length ? Math.max(...c.map((x) => x[1])) : w.r[2], w.r[3]] });
    });
  }
  return out;
}

/** Rectangles covering `text` on the page, matched as WHOLE WORDS only. One list of line rectangles per match. Works across line wraps. */
export function findRects(words: Word[], text: string): Rect[][] {
  words = splitCompounds(words);
  const target = alnum(text);
  if (!target) return [];
  const seq: Word[] = [], pos: number[] = [];
  let cat = "";
  for (const w of words) { const a = alnum(w.t); if (a) { seq.push(w); pos.push(cat.length); cat += a; } }
  const starts = new Map(pos.map((p, i) => [p, i]));
  const ends = new Map(seq.map((w, i) => [pos[i] + alnum(w.t).length, i]));
  const poss = new Map<number, [number, number]>(); // "Apple's": the name may end before the 's
  seq.forEach((w, i) => {
    const m = /^(.*?)['’]s\W*$/u.exec(w.t);
    if (m && alnum(m[1])) poss.set(pos[i] + alnum(m[1]).length, [i, m[1].length]);
  });
  const rects: Rect[][] = [];
  const lead = text.trimStart()[0] ?? "", trail = text.trimEnd().slice(-1);
  for (let at = cat.indexOf(target); at >= 0; at = cat.indexOf(target, at + 1)) {
    const end = at + target.length;
    const stem = starts.has(at) && poss.has(end) && !ends.has(end) ? poss.get(end)![1] : null;
    if (!(starts.has(at) && (ends.has(end) || stem !== null))) continue; // a match must begin and finish on word edges
    const i = starts.get(at)!, j = stem === null ? ends.get(end)! : poss.get(end)![0];
    const lines = new Map<string, Word[]>();
    for (const w of seq.slice(i, j + 1)) { const k = `${w.block}/${w.line}`; lines.set(k, [...(lines.get(k) ?? []), w]); }
    const group: Rect[] = [];
    const firstKey = `${seq[i].block}/${seq[i].line}`, lastKey = `${seq[j].block}/${seq[j].line}`;
    for (const [key, ws] of lines) {
      let x0 = Math.min(...ws.map((w) => w.r[0])), y0 = Math.min(...ws.map((w) => w.r[1]));
      let x1 = Math.max(...ws.map((w) => w.r[2])), y1 = Math.max(...ws.map((w) => w.r[3]));
      if (key === firstKey && isAlnumCh(lead)) { // drop punctuation stuck to the word, e.g. "(Chicago"
        const first = seq[i].t, k = first.length - first.replace(/^[(\[{"'“‘<]+/u, "").length;
        if (k && seq[i].c[k]) x0 = seq[i].c[k][0];
      }
      if (key === lastKey && isAlnumCh(trail)) {
        const last = seq[j].t, k = last.length - (stem !== null ? stem : last.replace(/[)\]}"'”’>.,;:!?]+$/u, "").length);
        const keep = last.length - k;
        if (k && keep > 0 && seq[j].c[keep - 1]) x1 = seq[j].c[keep - 1][1];
      }
      group.push([x0, y0, x1, y1]);
    }
    rects.push(group);
  }
  return rects;
}

// ---------------------------------------------------------------- preparing the document
type LayerState = Array<[number, boolean]>;

export interface Prepared { doc: mupdf.PDFDocument; layers: LayerState }

/** Make what a reader sees the only content: visible comments and form fields become page text, everything hidden is removed. */
export function openPrepared(data: ArrayBuffer | Uint8Array): Prepared {
  const doc = mupdf.Document.openDocument(data instanceof Uint8Array ? data : new Uint8Array(data), "application/pdf");
  if (!(doc instanceof mupdf.PDFDocument)) throw new Error("This file is not a PDF.");
  // layers that are switched off are skipped by text extraction, yet any reader can switch them on: switch all on while working
  const layers: LayerState = [];
  for (let i = 0; i < doc.countLayers(); i++) { layers.push([i, doc.isLayerVisible(i)]); doc.setLayerVisible(i, true); }
  const n = doc.countPages();
  for (let i = 0; i < n; i++) {
    const page = doc.loadPage(i);
    let pending = false;
    for (const a of page.getAnnotations()) if (a.getType() === "Redact") pending = true;
    if (pending) page.applyRedactions(false, mupdf.PDFPage.REDACT_IMAGE_PIXELS, 0, mupdf.PDFPage.REDACT_TEXT_REMOVE); // marks someone added but never applied
    for (const a of page.getAnnotations()) if (HIDDEN_ANNOTS.has(a.getType())) page.deleteAnnotation(a); // sticky notes, pop-ups, attachments, media
    for (const l of page.getLinks()) page.deleteLink(l); // the text stays on the page, the address goes
  }
  doc.bake(true, true); // visible comments, stamps, highlights and form fields become page content
  const root = doc.getTrailer().get("Root");
  for (const k of CATALOG_DROP) if (!root.get(k).isNull()) root.delete(k);
  for (let i = 0; i < n; i++) outsidePage(doc.loadPage(i) as mupdf.PDFPage);
  return { doc, layers };
}

/** Remove text placed outside the visible page: it is in the file and can be copied, but no viewer shows it. */
function outsidePage(page: mupdf.PDFPage): void {
  const r = page.getBounds() as Rect;
  const words = pageWords(page, STEXT_FULL);
  if (!words.some((w) => !meets(w.r, r))) return;
  for (const box of [[-BIG, -BIG, BIG, r[1]], [-BIG, r[3], BIG, BIG], [-BIG, r[1], r[0], r[3]], [r[2], r[1], BIG, r[3]]] as Rect[]) {
    page.createAnnotation("Redact").setRect(box);
  }
  page.applyRedactions(false, mupdf.PDFPage.REDACT_IMAGE_NONE, mupdf.PDFPage.REDACT_LINE_ART_NONE, mupdf.PDFPage.REDACT_TEXT_REMOVE);
}

// ---------------------------------------------------------------- labels
const GREY = [0.88, 0.88, 0.88];
let helv: mupdf.Font | null = null;
function textWidth(s: string, size: number): number {
  helv ??= new mupdf.Font("Helvetica");
  let w = 0;
  for (const ch of s) w += helv.advanceGlyph(helv.encodeCharacter(ch.codePointAt(0)!)) * size;
  return w;
}
const shortForm = (ph: string) => ph.replace(/_\d+(\]?)$/, "$1"); // [ORG_3] -> [ORG]
function abbrevs(ph: string): string[] { // [COMPANY_1] -> [COM_1] -> [COM]
  const m = /^\[?([A-Za-z]+)(_\d+)?\]?$/.exec(ph);
  if (!m || m[1].length <= 3) return [];
  const a = m[1].slice(0, 3);
  return m[2] ? [`[${a}${m[2]}]`, `[${a}]`] : [`[${a}]`];
}
/** The biggest label that fits in the box (up to the size of the surrounding text), or "" when none is readable. */
function fitLabel(width: number, height: number, ph: string, biggest = 11): { text: string; size: number } {
  const avail = width - 1.5, base = Math.min(biggest, Math.max(6, 0.62 * height));
  for (const cand of new Set([ph, shortForm(ph), ...abbrevs(ph)])) {
    for (let fs = base; fs >= 4.5; fs -= 0.5) if (textWidth(cand, fs) <= avail) return { text: cand, size: fs };
  }
  return { text: "", size: 0 };
}

/** A grey box, with the label in it when there is one. Drawn as a page annotation and baked into the page content later. */
function drawBox(page: mupdf.PDFPage, r0: Rect, ph: string | null, biggest = 11): void {
  const fit = ph ? fitLabel(r0[2] - r0[0], r0[3] - r0[1], ph, biggest) : { text: "", size: 0 };
  // Boxes over a line of text are trimmed to stay inside the line, which can leave them thinner than a readable label.
  // A box that carries a label is grown (centred) to the height of the label, so the label is never cut off.
  const need = 1.25 * fit.size, cy = (r0[1] + r0[3]) / 2;
  const r: Rect = fit.text && r0[3] - r0[1] < need ? [r0[0], cy - need / 2, r0[2], cy + need / 2] : r0;
  const box = page.createAnnotation("Square");
  box.setRect(r);
  box.setInteriorColor(GREY as any);
  box.setColor(GREY as any);
  box.setBorderWidth(0);
  box.update();
  if (fit.text) {
    const h = r[3] - r[1], top = r[1] + Math.max(0, (h - 1.25 * fit.size) / 2) + 0.14 * fit.size; // centre the line of text in the box
    const t = page.createAnnotation("FreeText");
    t.setRect([r[0], top, r[2], r[3]]);
    t.setDefaultAppearance("Helv", fit.size, [0, 0, 0]);
    t.setBorderWidth(0);
    t.setQuadding(1);
    t.setContents(fit.text);
    t.update();
  }
}

// ---------------------------------------------------------------- redacting
const shrink = (r: Rect): Rect => { const h = r[3] - r[1]; return [r[0] + 0.4, r[1] + 0.22 * h, r[2] - 0.4, r[3] - 0.22 * h]; }; // stay inside the line: glyph boxes of neighbouring lines overlap by a few points

function redactPage(page: mupdf.PDFPage, mapping: Record<string, string>): number {
  const words = pageWords(page);
  const sorted = pageWords(page, STEXT_PAGE, true);
  const sets = [words, ...(JSON.stringify(sorted) !== JSON.stringify(words) ? [sorted] : [])]; // a name can be stored out of reading order
  const claimed: Rect[] = [];
  const labels: Array<{ ph: string; boxes: Rect[] }> = [];
  let n = 0;
  // longest text first: when "Konze" lies inside "Konze India Pvt Ltd", the long form wins and no second box is drawn on top of it
  for (const [original, ph] of Object.entries(mapping).sort((a, b) => b[0].length - a[0].length)) {
    for (const group of sets.flatMap((ws) => findRects(ws, original))) {
      if (group.some((r) => claimed.some((c) => meets(r, c) && area(inter(r, c)) > 0.3 * area(r)))) continue;
      claimed.push(...group);
      const boxes = group.map(shrink);
      for (const b of boxes) { page.createAnnotation("Redact").setRect(b); n++; }
      labels.push({ ph, boxes });
    }
  }
  if (labels.length) page.applyRedactions(false, mupdf.PDFPage.REDACT_IMAGE_PIXELS, mupdf.PDFPage.REDACT_LINE_ART_REMOVE_IF_COVERED, mupdf.PDFPage.REDACT_TEXT_REMOVE); // removes the text, and blanks a photo or scan under the box
  for (const { ph, boxes } of labels) { // the label goes in the widest line piece, the other pieces are plain grey
    const widest = boxes.reduce((x, y) => (y[2] - y[0] > x[2] - x[0] ? y : x));
    for (const b of boxes) drawBox(page, b, b === widest ? ph : null);
  }
  return n;
}

/** Read the page back the way the final check does. If an approved text can still be found (the word search missed it),
 *  find it with the page's own text search and hide it too, whole words only. */
function secondPass(page: mupdf.PDFPage, mapping: Record<string, string>): void {
  for (let round = 0; round < 2; round++) {
    const hay = " " + tokenLine(page.toStructuredText(STEXT_FULL).asText()) + " ";
    const found: Array<[Rect, string]> = [];
    for (const [original, ph] of Object.entries(mapping).sort((a, b) => b[0].length - a[0].length)) {
      if (!hay.includes(` ${tokenLine(original)} `)) continue;
      for (const quads of page.search(original, "" as any)) {
        const r = quads.map((q) => rectOf(q as any)).reduce((a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])] as Rect);
        const inside = pageWords(page).filter((w) => { const cx = (w.r[0] + w.r[2]) / 2, cy = (w.r[1] + w.r[3]) / 2; return r[0] - 1 <= cx && cx <= r[2] + 1 && r[1] - 1 <= cy && cy <= r[3] + 1; });
        if (inside.map((w) => alnum(w.t)).join("") !== alnum(original)) continue; // not a whole word: "the" inside "other's"
        if (found.some(([c]) => meets(r, c) && area(inter(r, c)) > 0.3 * area(r))) continue;
        found.push([r, ph]);
      }
    }
    if (!found.length) return;
    const boxes = found.map(([r, ph]) => ({ r, ph, box: shrink(r) }));
    for (const b of boxes) page.createAnnotation("Redact").setRect(b.box);
    page.applyRedactions(false, mupdf.PDFPage.REDACT_IMAGE_PIXELS, mupdf.PDFPage.REDACT_LINE_ART_REMOVE_IF_COVERED, mupdf.PDFPage.REDACT_TEXT_REMOVE);
    for (const b of boxes) drawBox(page, b.box, b.ph);
  }
}

// ---------------------------------------------------------------- scrubbing
function scrub(doc: mupdf.PDFDocument): void {
  for (const k of ["Title", "Author", "Subject", "Keywords", "Creator", "Producer", "CreationDate", "ModDate", "Trapped"]) {
    try { doc.setMetaData("info:" + k, ""); } catch { /* not present */ }
  }
  const trailer = doc.getTrailer();
  if (!trailer.get("Info").isNull()) trailer.delete("Info");
  const root = trailer.get("Root");
  // jump targets, name trees (attachments, scripts), layer titles and who made them
  const names = root.get("Names");
  if (!names.isNull()) for (const k of ["EmbeddedFiles", "JavaScript", "Dests", "AP", "IDS", "URLS"]) if (!names.get(k).isNull()) names.delete(k);
  const oc = root.get("OCProperties");
  if (!oc.isNull()) {
    let i = 0;
    oc.get("OCGs").forEach((g) => { g.put("Name", doc.newString(`Layer ${++i}`)); for (const k of ["Usage", "CreatorInfo"]) if (!g.get(k).isNull()) g.delete(k); });
    if (!oc.get("Configs").isNull()) oc.delete("Configs");
    if (!oc.get("D").isNull()) oc.get("D").put("Name", doc.newString("(Default)"));
    const order = oc.get("D").get("Order");
    if (order.isArray()) { let g = 0; for (let i2 = 0; i2 < order.length; i2++) { const e = order.get(i2); if (e.isString()) order.put(i2, doc.newString(`Group ${++g}`)); } }
  }
  const n = doc.countPages();
  for (let i = 0; i < n; i++) {
    const p = doc.loadPage(i).getObject();
    for (const k of ["Thumb", "PieceInfo", "AA", "Metadata", "B", "StructParents"]) if (!p.get(k).isNull()) p.delete(k);
  }
  for (const name of Object.keys(doc.getEmbeddedFiles())) doc.deleteEmbeddedFile(name);
}


// ---------------------------------------------------------------- pictures
const BACKGROUND_TEXT = 25;  // a picture with at least this many text characters on it is a background (panel, letterhead, template), not a photo
const SMALLEST_SIDE = 20;    // points: thinner or smaller pictures (shadow strips, rules, corner pieces, icons) are removed without a label

/** Where pictures sit on the page (placed outside the page too). The same picture drawn twice on top of itself counts once. */
export function pictureRects(page: mupdf.Page): Rect[] {
  const st = page.toStructuredText(STEXT_FULL + ",preserve-images");
  const out: Rect[] = [];
  st.walk({ onImageBlock(bbox) { out.push(bbox as Rect); } });
  st.destroy?.();
  const kept: Rect[] = [];
  for (const r of out) if (!kept.some((k) => area(r) > 0 && area(inter(r, k)) > 0.9 * Math.max(area(r), area(k)))) kept.push(r);
  return kept;
}
const labelled = (page: mupdf.Page, r: Rect): boolean => { const b = page.getBounds() as Rect, v = inter(r, b); return meets(r, b) && v[2] - v[0] >= SMALLEST_SIDE && v[3] - v[1] >= SMALLEST_SIDE; };

export function countPdfPictures(data: ArrayBuffer | Uint8Array): { pictures: number; pages: number } {
  const doc = mupdf.Document.openDocument(data instanceof Uint8Array ? data : new Uint8Array(data), "application/pdf");
  let pictures = 0;
  const pages = doc.countPages();
  for (let i = 0; i < pages; i++) { const page = doc.loadPage(i); pictures += pictureRects(page).filter((r) => labelled(page, r)).length; }
  return { pictures, pages };
}

/** Positions of the visible characters on the page (not spaces). */
function textChars(page: mupdf.Page): Array<[number, number]> {
  const st = page.toStructuredText(STEXT_FULL);
  const out: Array<[number, number]> = [];
  st.walk({ onChar(c, origin) { if (c.trim()) out.push([origin[0], origin[1]]); } });
  st.destroy?.();
  return out;
}

/** Remove every picture from the page (the image data goes, not just a cover) and put a grey labelled box where it was. */
function replacePictures(page: mupdf.PDFPage, next: () => string): number {
  const rects = pictureRects(page);
  if (!rects.length) return 0;
  for (const r of rects) page.createAnnotation("Redact").setRect(r);
  page.applyRedactions(false, mupdf.PDFPage.REDACT_IMAGE_REMOVE, mupdf.PDFPage.REDACT_LINE_ART_NONE, mupdf.PDFPage.REDACT_TEXT_NONE);
  let n = 0;
  const b = page.getBounds() as Rect;
  const chars = textChars(page);
  let chips = 0;
  for (const r of rects.filter((x) => labelled(page, x)).sort((a, c) => a[1] - c[1] || a[0] - c[0])) {
    const v = inter(r, b), label = next();
    // A picture with real text printed on it is a background (a card panel, letterhead, form template, a scan with a text layer), not a photo:
    // a grey box over it would hide the text. The picture is still removed; a small tag in its bottom-left corner shows where it was.
    if (chars.filter((c) => c[0] >= v[0] && c[0] <= v[2] && c[1] >= v[1] && c[1] <= v[3]).length >= BACKGROUND_TEXT) {
      const w = Math.min(v[2] - v[0], label.length * 5.2 + 10);
      drawBox(page, [v[0] + 6, v[3] - 18 - 13 * chips, v[0] + 6 + w, v[3] - 6 - 13 * chips++], label, 8); // bottom-left, clear of logos at the top
    } else drawBox(page, v, label, 14);
    n++;
  }
  return n;
}

export interface PdfResult { data: Uint8Array; replacements: number; pictures: number }

/** Redact every approved text, then scrub what a reader cannot see. */
export function anonymizePdf(data: ArrayBuffer | Uint8Array, mapping: Record<string, string>, opts: { stripMetadata?: boolean; style?: Style; save?: string; pictures?: boolean } = {}): PdfResult {
  const { doc, layers } = openPrepared(data);
  let n = 0, pics = 0;
  const nextLabel = () => makePlaceholder("IMAGE", ++pics, opts.style);
  const pages = doc.countPages();
  for (let i = 0; i < pages; i++) {
    const page = doc.loadPage(i) as mupdf.PDFPage;
    if (opts.pictures !== false) replacePictures(page, nextLabel);
    n += redactPage(page, mapping);
    secondPass(page, mapping);
  }
  doc.bake(true, false); // the grey boxes and labels become part of the page
  for (const [i, on] of layers) doc.setLayerVisible(i, on); // the document keeps its original look
  if (opts.stripMetadata !== false) scrub(doc);
  const out = doc.saveToBuffer(opts.save ?? "garbage=deduplicate,compress").asUint8Array();
  return { data: new Uint8Array(out), replacements: n, pictures: pics };
}
