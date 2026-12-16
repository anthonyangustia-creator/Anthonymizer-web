/**
 * Fail closed: re-read the saved file and look for any original text. If one is still there, the file is not given out.
 * Port of find_leaks / LeakError for .docx (the PDF half comes with the PDF writer).
 */
import JSZip from "jszip";
import { children, descendants, isEl, isW, parseXml, textOf } from "../files/xml";

export type Leak = [original: string, where: string];

export class LeakError extends Error {
  constructor(public leaks: Leak[]) {
    const places = new Map<string, string[]>();
    for (const [t, where] of leaks) places.set(t, [...(places.get(t) ?? []), where]);
    const items = [...places];
    const shown = items.slice(0, 8).map(([t, ws]) => `  • “${t}” in ${ws.slice(0, 4).join(", ")}${ws.length > 4 ? ` and ${ws.length - 4} more place${ws.length > 5 ? "s" : ""}` : ""}`).join("\n");
    const more = items.length > 8 ? `\n  ...and ${items.length - 8} more items` : "";
    super("The anonymized file was not saved: text that should be hidden could still be found in it.\n\n" + shown + more +
      "\n\nThis app cannot yet clean those parts of the document. Remove that content from the original (or save it as a new PDF first) and try again.");
    this.name = "LeakError";
  }
}

const IMAGE_EXT = [".png", ".jpg", ".jpeg", ".jpe", ".gif", ".bmp", ".tif", ".tiff", ".emf", ".wmf", ".svg", ".webp", ".ico", ".jfif"];
const SEP = " \x00 "; // sits between separate strings, so a match can never run from one string into the next

export const tokenLine = (s: string): string => (s.match(/[\p{L}\p{N}_]+/gu) ?? []).map((w) => w.toLowerCase()).join(" ");
const haystack = (strings: string[]): string => " " + strings.filter(Boolean).map(tokenLine).join(SEP) + " ";

function partLabel(name: string): string {
  const n = name.toLowerCase();
  const labels: Array<[string, string]> = [["word/document.xml", "the main text"], ["footnotes", "the footnotes"], ["endnotes", "the endnotes"], ["comments", "the comments"],
    ["header", "a page header"], ["footer", "a page footer"], ["docprops/custom", "the custom document properties"], ["docprops/", "the document properties"],
    [".rels", "the links"], ["glossary", "the building blocks"], ["customxml", "the stored form data"]];
  for (const [key, label] of labels) if (n.includes(key)) return `${label} (${name})`;
  return name;
}

const safeDecode = (v: string): string => { try { return decodeURIComponent(v); } catch { return v; } };
const stripTags = (s: string) => s.replace(/<[^>]+>/g, " ");
const latin1 = (b: Uint8Array) => { let s = ""; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192)); return s; };

type Source = [where: string, strings: string[]];

async function* embedded(name: string, data: Uint8Array, depth = 0): AsyncGenerator<Source> {
  const where = `a file stored inside the document (${name})`;
  if (depth < 3 && data.length > 3 && data[0] === 0x50 && data[1] === 0x4b) {
    try {
      const inner = await JSZip.loadAsync(data);
      for (const n of Object.keys(inner.files)) {
        if (inner.files[n].dir) continue;
        const bytes = await inner.files[n].async("uint8array");
        if (/\.(xml|rels|vml)$/i.test(n)) yield [where, [stripTags(new TextDecoder("utf-8").decode(bytes))]];
        else if (!IMAGE_EXT.some((e) => n.toLowerCase().endsWith(e))) yield* embedded(`${name} > ${n}`, bytes, depth + 1);
      }
      return;
    } catch { /* not a readable zip: search it as raw text below */ }
  }
  yield [where, [latin1(data), new TextDecoder("utf-16le").decode(data.subarray(0, data.length - (data.length % 2)))]];
}

async function* docxSources(zip: JSZip): AsyncGenerator<Source> {
  for (const name of Object.keys(zip.files)) {
    if (zip.files[name].dir) continue;
    const lower = name.toLowerCase();
    const bytes = await zip.files[name].async("uint8array");
    if (!/\.(xml|rels|vml)$/.test(lower)) {
      if (!IMAGE_EXT.some((e) => lower.endsWith(e))) yield* embedded(name, bytes);
      continue;
    }
    const text = new TextDecoder("utf-8").decode(bytes);
    let doc;
    try { doc = parseXml(text); } catch { yield [partLabel(name), [stripTags(text)]]; continue; }
    const strings: string[] = [];
    for (const el of descendants(doc.documentElement)) if (isW(el, "p")) strings.push(textOf(el)); // a name split across runs is still one string
    const walk = (el: any) => {
      strings.push(...[...Array(el.attributes.length)].map((_, i) => safeDecode(el.attributes[i].value)));
      for (let c = el.firstChild; c; c = c.nextSibling) {
        if (isEl(c)) walk(c); else if (c.data) strings.push(c.data);
      }
    };
    walk(doc.documentElement);
    yield [partLabel(name), strings];
  }
}

/** Re-read a saved .docx and return [original, where] for every place an original string can still be found,
 *  as whole words, ignoring case, spacing and punctuation. An empty list means the file is clean. */
export async function findLeaks(data: ArrayBuffer | Uint8Array, originals: Iterable<string>): Promise<Leak[]> {
  const needles = new Map<string, string>();
  for (const o of originals) { const line = tokenLine(o); if (line) needles.set(` ${line} `, needles.get(` ${line} `) ?? o); }
  const zip = await JSZip.loadAsync(data);
  const found = new Map<string, string[]>();
  for await (const [where, strings] of docxSources(zip)) {
    const hay = haystack(strings);
    for (const [needle, original] of needles) {
      if (hay.includes(needle)) { const w = found.get(original) ?? []; if (!w.includes(where)) { w.push(where); found.set(original, w); } }
    }
  }
  const out: Leak[] = [];
  for (const [original, wheres] of [...found].sort((a, b) => a[0].toLowerCase().localeCompare(b[0].toLowerCase()))) for (const w of wheres) out.push([original, w]);
  return out;
}

/** Throws LeakError unless the saved file is clean. A failed check counts as a leak. */
export async function verifyOrThrow(data: Uint8Array, mapping: Record<string, string>): Promise<void> {
  let leaks: Leak[];
  try { leaks = await findLeaks(data, Object.keys(mapping)); }
  catch (e) { leaks = [["(the check could not finish)", `${(e as Error).name}: ${(e as Error).message}`]]; }
  if (leaks.length) throw new LeakError(leaks);
}
