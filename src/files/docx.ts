/**
 * Word (.docx) files: read the visible text, replace it, remove what a reader cannot see, save.
 * Port of the desktop docxparts.py and the Word half of redact.py, working on the zip directly (JSZip + xmldom).
 */
import JSZip from "jszip";
import { NS, El, children, descendants, drop, is, isEl, isW, iterW, parseXml, serialize, unwrap } from "./xml";
import { buildPattern, lookup } from "../redact/mapping";

// content-type suffix -> kind, in reading order (a resume often keeps the name in the page header, so headers come first)
const KINDS: Array<[string, string]> = [["header+xml", "header"], ["document.main+xml", "body"], ["footer+xml", "footer"], ["footnotes+xml", "footnotes"], ["endnotes+xml", "endnotes"]];
const CHARS: Record<string, string> = { tab: "\t", ptab: "\t", br: "\n", cr: "\n", noBreakHyphen: "-" };

export interface Rel { id: string; type: string; target: string; external: boolean; el: El }
export interface Part { name: string; kind: string; doc: El; dirty: boolean }

/** An opened .docx: every file in the zip, the package relationships, and the parsed text parts. */
export class Docx {
  zip!: JSZip;
  contentTypes = new Map<string, string>(); // part name (no leading slash) -> content type
  parts: Part[] = [];

  static async open(data: ArrayBuffer | Uint8Array): Promise<Docx> {
    const d = new Docx();
    d.zip = await JSZip.loadAsync(data);
    const ctXml = d.zip.file("[Content_Types].xml");
    if (!ctXml) throw new Error("This is not a Word document (no [Content_Types].xml).");
    const ct = parseXml(await ctXml.async("string"));
    const defaults = new Map<string, string>();
    for (const e of children(ct.documentElement)) {
      if (e.localName === "Default") defaults.set(e.getAttribute("Extension").toLowerCase(), e.getAttribute("ContentType"));
    }
    for (const name of Object.keys(d.zip.files)) {
      if (d.zip.files[name].dir || name === "[Content_Types].xml") continue;
      d.contentTypes.set(name, defaults.get(name.split(".").pop()!.toLowerCase()) ?? "application/octet-stream");
    }
    for (const e of children(ct.documentElement)) {
      if (e.localName === "Override") d.contentTypes.set(e.getAttribute("PartName").replace(/^\//, ""), e.getAttribute("ContentType"));
    }
    const found: Array<{ i: number; name: string; kind: string }> = [];
    for (const [name, type] of d.contentTypes) {
      const i = KINDS.findIndex(([suffix]) => type.endsWith(suffix));
      if (i >= 0 && d.zip.file(name)) found.push({ i, name, kind: KINDS[i][1] });
    }
    found.sort((a, b) => a.i - b.i || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const f of found) d.parts.push({ name: f.name, kind: f.kind, doc: parseXml(await d.zip.file(f.name)!.async("string")), dirty: false });
    return d;
  }
}

// ---------------------------------------------------------------- paragraphs
/** The innermost paragraph an element belongs to (a text box puts paragraphs inside a paragraph). */
function owner(el: El): El | null {
  for (let p = el.parentNode; p; p = p.parentNode) if (isW(p, "p")) return p;
  return null;
}
const inFallback = (p: El) => { for (let a = p.parentNode; a; a = a.parentNode) if (is(a, NS.mc, "Fallback")) return true; return false; };

/** Every paragraph, nested ones included. A text box is stored twice (a modern copy and an older fallback copy):
 *  the writer changes both, the detector reads it once (skipFallback). */
export function* paragraphs(root: El, skipFallback = false): Generator<El> {
  for (const p of iterW(root, "p")) if (!(skipFallback && inFallback(p))) yield p;
}

function* walkOwn(p: El): Generator<El> {
  for (const e of descendants(p)) if (e.namespaceURI === NS.w && (e.localName === "t" || e.localName in CHARS) && owner(e) === p) yield e;
}
const tText = (t: El): string => { let s = ""; for (let c = t.firstChild; c; c = c.nextSibling) s += c.data ?? ""; return s; };
const setText = (t: El, s: string) => { while (t.firstChild) t.removeChild(t.firstChild); t.appendChild(t.ownerDocument.createTextNode(s)); };

export function paragraphText(p: El): string {
  let out = "";
  for (const e of walkOwn(p)) out += e.localName === "t" ? tText(e) : CHARS[e.localName];
  return out;
}

/** [w:t, text of the tabs and line breaks just before it]: the breaks separate words even though they are not text nodes. */
function textNodesWithGaps(p: El): Array<[El, string]> {
  const out: Array<[El, string]> = [];
  let gap = "";
  for (const e of walkOwn(p)) {
    if (e.localName === "t") { out.push([e, gap]); gap = ""; } else gap += CHARS[e.localName];
  }
  return out;
}

/** All visible text: page headers first, then the main text with its tables, text boxes and content controls,
 *  then footers, footnotes and endnotes. Same joining as the desktop app, so offsets mean the same thing. */
export function docxText(d: Docx): string {
  const parts: string[] = [];
  for (const part of d.parts) {
    for (const p of paragraphs(part.doc.documentElement, true)) {
      const t = paragraphText(p);
      if (part.kind === "body" || t.trim()) parts.push(t); // blank lines matter in the main text (address blocks), not elsewhere
    }
  }
  return parts.join("\n");
}

export async function readDocxText(data: ArrayBuffer | Uint8Array): Promise<string> {
  return docxText(await Docx.open(data));
}

// ---------------------------------------------------------------- replacing text
function replaceInParagraph(p: El, pat: RegExp, repl: (m: string) => string): number {
  const tg = textNodesWithGaps(p);
  if (!tg.length) return 0;
  const texts = tg.map(([t]) => tText(t));
  // tabs and line breaks between text nodes are part of the searched text, but belong to no node
  let full = "";
  const bounds: Array<[number, number]> = [];
  tg.forEach(([, gap], i) => { full += gap; bounds.push([full.length, full.length + texts[i].length]); full += texts[i]; });
  const matches = [...full.matchAll(pat)];
  for (const m of matches.reverse()) { // back to front so earlier offsets stay valid
    const s = m.index!, e = s + m[0].length;
    const first = bounds.findIndex(([a, b]) => a <= s && s < b);
    const last = bounds.findIndex(([a, b]) => a < e && e <= b);
    if (first < 0 || last < 0) continue; // the match starts or ends inside a tab or break: leave it, the check will report it
    const head = texts[first].slice(0, s - bounds[first][0]);
    const tail = texts[last].slice(e - bounds[last][0]);
    const nodes = tg.map(([t]) => t);
    texts[first] = head + repl(m[0]) + (first === last ? tail : "");
    setText(nodes[first], texts[first]);
    nodes[first].setAttributeNS("http://www.w3.org/XML/1998/namespace", "xml:space", "preserve");
    for (let i = first + 1; i < last; i++) { texts[i] = ""; setText(nodes[i], ""); }
    if (last !== first) { texts[last] = tail; setText(nodes[last], tail); }
  }
  return matches.length;
}

// ---------------------------------------------------------------- removing what a reader cannot see
const TRACK_DROP = ["del", "moveFrom", "moveFromRangeStart", "moveFromRangeEnd", "moveToRangeStart", "moveToRangeEnd", "customXmlDelRangeStart", "customXmlDelRangeEnd",
  "customXmlInsRangeStart", "customXmlInsRangeEnd", "customXmlMoveFromRangeStart", "customXmlMoveFromRangeEnd", "customXmlMoveToRangeStart", "customXmlMoveToRangeEnd",
  "rPrChange", "pPrChange", "sectPrChange", "tblPrChange", "tblPrExChange", "tcPrChange", "trPrChange", "tblGridChange", "numberingChange", "cellIns", "cellDel", "cellMerge"];
const TRACK_UNWRAP = ["ins", "moveTo"];
const COMMENT_MARKS = ["commentRangeStart", "commentRangeEnd", "commentReference"];
// fields that point outside the document or copy in file properties: keep what they show, drop the instruction
const RISKY_FIELDS = new Set("HYPERLINK INCLUDEPICTURE INCLUDETEXT LINK DDE DDEAUTO AUTHOR LASTSAVEDBY USERNAME USERINITIALS USERADDRESS FILENAME DOCPROPERTY TITLE SUBJECT KEYWORDS COMMENTS TEMPLATE INFO".split(" "));
const attrNS = (el: El, ns: string, local: string): string | null => (el.hasAttributeNS(ns, local) ? el.getAttributeNS(ns, local) : null);
const fieldKeyword = (instr: string | null): string => (/^\s*(\w+)/.exec(instr ?? "")?.[1] ?? "").toUpperCase();

function cleanFields(root: El): void {
  for (const f of [...iterW(root, "fldSimple")]) if (RISKY_FIELDS.has(fieldKeyword(attrNS(f, NS.w, "instr")))) unwrap(f);
  const stack: Array<{ marks: El[]; instr: El[] }> = [];
  const done: Array<{ marks: El[]; instr: El[] }> = [];
  for (const el of iterW(root, "fldChar", "instrText")) {
    if (el.localName === "instrText") { stack[stack.length - 1]?.instr.push(el); continue; }
    const kind = attrNS(el, NS.w, "fldCharType");
    if (kind === "begin") stack.push({ marks: [el], instr: [] });
    else if (kind === "separate" && stack.length) stack[stack.length - 1].marks.push(el);
    else if (kind === "end" && stack.length) { const f = stack.pop()!; f.marks.push(el); done.push(f); }
  }
  for (const f of done) {
    if (RISKY_FIELDS.has(fieldKeyword(f.instr.map(tText).join("")))) for (const el of [...f.marks, ...f.instr]) drop(el);
  }
}

/** Remove from one part what a reader does not see but the file still carries. Returns the relationship ids that are now unused. */
function cleanTextPart(root: El, rels: Rel[]): Set<string> {
  const all = (local: string) => [...iterW(root, local)];
  for (const t of TRACK_DROP) for (const el of all(t)) drop(el);   // deleted text and change records (with author names) go
  for (const t of TRACK_UNWRAP) for (const el of all(t)) unwrap(el); // inserted text stays
  for (const t of COMMENT_MARKS) {
    for (const el of all(t)) {
      const run = el.parentNode; drop(el);
      if (run && isW(run, "r") && children(run).every((c) => isW(c, "rPr"))) drop(run);
    }
  }
  for (const el of all("dataBinding")) drop(el);
  const dead = new Set<string>();
  for (const h of all("hyperlink")) { const id = attrNS(h, NS.r, "id"); if (id) { dead.add(id); unwrap(h); } }
  for (const local of ["hlinkClick", "hlinkHover"]) {
    for (const el of [...descendants(root)].filter((e) => e.namespaceURI === NS.a && e.localName === local)) {
      const id = attrNS(el, NS.r, "id"); if (id) dead.add(id); drop(el);
    }
  }
  for (const rel of rels) { // anything else stored on the web: opening or converting the file would fetch it
    if (!rel.external) continue;
    for (const el of descendants(root)) {
      for (let i = el.attributes.length - 1; i >= 0; i--) {
        const a = el.attributes[i];
        if (a.value === rel.id && a.namespaceURI === NS.r) el.removeAttributeNode(a);
      }
    }
    dead.add(rel.id);
  }
  for (const el of descendants(root)) if (el.hasAttributeNS(NS.o, "href")) el.removeAttributeNS(NS.o, "href");
  cleanFields(root);
  let n = 0;
  for (const el of descendants(root)) { // alt text, titles and names of pictures and shapes
    if (el.localName === "docPr" || el.localName === "cNvPr") {
      n++;
      el.removeAttribute("descr"); el.removeAttribute("title");
      if (el.hasAttribute("name")) el.setAttribute("name", `Object ${n}`);
    } else if (el.namespaceURI === NS.v) {
      el.removeAttribute("alt"); el.removeAttributeNS(NS.o, "title");
    }
  }
  return dead;
}

// ---- package relationships
function relsPath(part: string): string {
  const i = part.lastIndexOf("/");
  return (i < 0 ? "" : part.slice(0, i + 1)) + "_rels/" + part.slice(i + 1) + ".rels";
}
function resolve(base: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const dir = base.includes("/") ? base.slice(0, base.lastIndexOf("/")).split("/") : [];
  for (const seg of target.split("/")) { if (seg === "..") dir.pop(); else if (seg && seg !== ".") dir.push(seg); }
  return dir.join("/");
}
async function readRels(zip: JSZip, owner: string): Promise<{ doc: El | null; rels: Rel[] }> {
  const f = zip.file(relsPath(owner));
  if (!f) return { doc: null, rels: [] };
  const doc = parseXml(await f.async("string"));
  const rels = children(doc.documentElement).filter((e) => e.localName === "Relationship").map((el) => ({
    id: el.getAttribute("Id"), type: el.getAttribute("Type"), target: el.getAttribute("Target"), external: el.getAttribute("TargetMode") === "External", el,
  }));
  return { doc, rels };
}
const writeRels = (zip: JSZip, owner: string, doc: El) => zip.file(relsPath(owner), serialize(doc));

const DROP_DOC_RELS = ["/comments", "/commentsExtended", "/commentsIds", "/commentsExtensible", "/people", "/customXml", "/glossaryDocument"];
const DROP_PKG_RELS = ["/custom-properties", "/metadata/thumbnail"];
const APP_XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><Application>Microsoft Office Word</Application></Properties>';
const CORE_BLANK = ["creator", "lastModifiedBy", "description", "title", "subject", "keywords", "category", "contentStatus", "identifier", "language", "version"];

/** Delete parts nothing points to any more (what python-docx does when it saves), and their content-type entries. */
async function dropUnreachable(d: Docx): Promise<void> {
  const reach = new Set<string>(["[Content_Types].xml", "_rels/.rels"]);
  const queue = [""];
  while (queue.length) {
    const owner = queue.pop()!;
    const { rels } = await readRels(d.zip, owner);
    if (owner) reach.add(relsPath(owner));
    for (const r of rels) {
      if (r.external) continue;
      const target = resolve(owner, r.target);
      if (!reach.has(target) && d.zip.file(target)) { reach.add(target); queue.push(target); }
    }
  }
  for (const name of Object.keys(d.zip.files)) {
    if (d.zip.files[name].dir) continue;
    if (!reach.has(name)) { d.zip.remove(name); d.contentTypes.delete(name); }
  }
  const ct = parseXml(await d.zip.file("[Content_Types].xml")!.async("string"));
  for (const e of children(ct.documentElement)) {
    if (e.localName === "Override" && !d.zip.file(e.getAttribute("PartName").replace(/^\//, ""))) drop(e);
  }
  d.zip.file("[Content_Types].xml", serialize(ct));
}

async function stripHidden(d: Docx): Promise<void> {
  // text parts: tracked changes, comment anchors, link addresses, alt text, risky fields
  for (const part of d.parts) {
    const { doc, rels } = await readRels(d.zip, part.name);
    const dead = cleanTextPart(part.doc.documentElement, rels);
    for (const r of rels) if (dead.has(r.id)) drop(r.el);
    if (doc) writeRels(d.zip, part.name, doc);
    part.dirty = true;
  }
  // package level: comments, stored data, building blocks, custom properties, thumbnail
  const main = [...d.contentTypes].find(([, t]) => t.endsWith("document.main+xml"))?.[0] ?? "word/document.xml";
  const dr = await readRels(d.zip, main);
  for (const r of dr.rels) if (DROP_DOC_RELS.some((s) => r.type.endsWith(s))) drop(r.el);
  if (dr.doc) writeRels(d.zip, main, dr.doc);
  const pr = await readRels(d.zip, "");
  for (const r of pr.rels) if (DROP_PKG_RELS.some((s) => r.type.endsWith(s))) drop(r.el);
  if (pr.doc) writeRels(d.zip, "", pr.doc);
  // settings: template path (can hold a user name), document variables, mail-merge data source
  const settingsName = [...d.contentTypes].find(([, t]) => t.endsWith("settings+xml"))?.[0];
  if (settingsName && d.zip.file(settingsName)) {
    const st = parseXml(await d.zip.file(settingsName)!.async("string"));
    const sr = await readRels(d.zip, settingsName);
    for (const local of ["attachedTemplate", "docVars", "mailMerge"]) {
      for (const el of [...iterW(st.documentElement, local)]) {
        const id = attrNS(el, NS.r, "id");
        drop(el);
        const rel = sr.rels.find((r) => r.id === id);
        if (rel) drop(rel.el);
      }
    }
    for (const r of sr.rels) if (r.type.endsWith("/attachedTemplate")) drop(r.el);
    d.zip.file(settingsName, serialize(st));
    if (sr.doc) writeRels(d.zip, settingsName, sr.doc);
  }
  // file properties
  const core = [...d.contentTypes].find(([, t]) => t.endsWith("core-properties+xml"))?.[0];
  if (core && d.zip.file(core)) {
    const cp = parseXml(await d.zip.file(core)!.async("string"));
    for (const el of children(cp.documentElement)) {
      if (CORE_BLANK.includes(el.localName)) { while (el.firstChild) el.removeChild(el.firstChild); }
      else if (el.localName === "revision") { while (el.firstChild) el.removeChild(el.firstChild); el.appendChild(cp.createTextNode("1")); }
      else if (el.localName === "lastPrinted") drop(el);
    }
    d.zip.file(core, serialize(cp));
  }
  if (d.zip.file("docProps/app.xml")) d.zip.file("docProps/app.xml", APP_XML); // Company, Manager, template name, title list
  await dropUnreachable(d);
}

export interface AnonymizeResult { data: Uint8Array; replacements: number }

/** Anonymize every part a reader can see, then remove what a reader cannot see. */
export async function anonymizeDocx(data: ArrayBuffer | Uint8Array, mapping: Record<string, string>, opts: { stripMetadata?: boolean } = {}): Promise<AnonymizeResult> {
  const d = await Docx.open(data);
  const pat = buildPattern(mapping), repl = lookup(mapping);
  let n = 0;
  for (const part of d.parts) for (const p of paragraphs(part.doc.documentElement)) n += replaceInParagraph(p, pat, repl);
  if (opts.stripMetadata !== false) await stripHidden(d);
  for (const part of d.parts) d.zip.file(part.name, serialize(part.doc));
  for (const name of Object.keys(d.zip.files)) if (d.zip.files[name].dir) delete d.zip.files[name]; // folder entries add nothing to a Word file
  const out = await d.zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
  return { data: out, replacements: n };
}
