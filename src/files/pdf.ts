/**
 * Text PDFs: read the text with pdf.js and rebuild lines and short paragraphs the way the desktop app does with PyMuPDF
 * (wrapped lines are joined, short lines such as a name or an address line stay apart).
 */
export interface PdfItem { str: string; x: number; y: number; w: number; h: number }

const SOFT_HYPHEN = /­/g;

/** Group text items into lines (same baseline), left to right, top to bottom. */
function toLines(items: PdfItem[]): Array<{ text: string; x0: number; x1: number; y: number; h: number }> {
  const its = items.filter((i) => i.str !== "" ).sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: Array<{ items: PdfItem[]; y: number; h: number }> = [];
  for (const it of its) {
    const h = it.h || 10;
    const line = lines.find((l) => Math.abs(l.y - it.y) <= Math.max(2, 0.35 * Math.min(l.h, h)));
    if (line) line.items.push(it); else lines.push({ items: [it], y: it.y, h });
  }
  lines.sort((a, b) => b.y - a.y);
  return lines.map((l) => {
    const row = l.items.sort((a, b) => a.x - b.x);
    let text = "", prevEnd = -Infinity;
    for (const it of row) {
      const gap = it.x - prevEnd;
      if (text && !text.endsWith(" ") && !it.str.startsWith(" ") && gap > 0.15 * (l.h || 10)) text += " ";
      text += it.str;
      prevEnd = it.x + it.w;
    }
    return { text: text.trim(), x0: row[0].x, x1: Math.max(...row.map((r) => r.x + r.w)), y: l.y, h: l.h };
  }).filter((l) => l.text);
}

/** Lines -> text. A line joins the previous one (with a space) when they sit close together and the previous one runs to the right edge of its block. */
export function pageText(items: PdfItem[]): string {
  const lines = toLines(items);
  const out: string[] = [];
  let block: typeof lines = [];
  const flush = () => {
    if (!block.length) return;
    const x0 = Math.min(...block.map((l) => l.x0)), x1 = Math.max(...block.map((l) => l.x1));
    let buf = block[0].text;
    for (let i = 1; i < block.length; i++) {
      buf += (block[i - 1].x1 >= x1 - 0.12 * (x1 - x0) ? " " : "\n") + block[i].text;
    }
    out.push(buf);
    block = [];
  };
  for (const l of lines) {
    const prev = block[block.length - 1];
    if (prev && (prev.y - l.y > 1.6 * Math.max(prev.h, l.h) || Math.abs(l.x0 - prev.x0) > 3 * Math.max(prev.h, l.h) && l.x0 > prev.x1)) flush();
    block.push(l);
  }
  flush();
  return out.join("\n");
}

export async function readPdfText(data: ArrayBuffer | Uint8Array): Promise<string> {
  const pdfjs: any = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const bytes = data instanceof Uint8Array ? new Uint8Array(data) : new Uint8Array(data.slice(0));
  const task = pdfjs.getDocument({ data: bytes, useSystemFonts: true, isEvalSupported: false, disableFontFace: true, verbosity: 0 });
  const doc = await task.promise;
  const pages: string[] = [];
  try {
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      const items: PdfItem[] = content.items.filter((i: any) => typeof i.str === "string").map((i: any) => ({
        str: i.str, x: i.transform[4], y: i.transform[5], w: i.width, h: Math.abs(i.transform[3]) || i.height,
      }));
      pages.push(pageText(items));
    }
  } finally { await task.destroy(); }
  const text = pages.filter(Boolean).join("\n").replace(SOFT_HYPHEN, "");
  if (text.trim().length < 20) throw new Error("No extractable text: this looks like a scanned PDF (OCR is phase 2).");
  return text;
}
