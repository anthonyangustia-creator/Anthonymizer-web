import { describe, expect, it } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import JSZip from "jszip";
import { anonymizeDocxFile, anonymizePdfFile, countPdfPictures, countPictures, readDocxText } from "../src/files";
import { findDocxPictures } from "../src/redact/verifypics";
import * as mupdf from "mupdf";
import { LeakError } from "../src/redact/verify";
import type { Finding } from "../src/detect/types";

const DIR = "/home/claude/work/pics/";
const have = existsSync(DIR + "pics.docx") && existsSync(DIR + "pics.pdf");
const f = (text: string, type: string, start: number): Finding => ({ text, type, start, end: start + text.length, score: 1, level: "high" } as Finding);
const findings = [f("Daniel Whitfield", "PERSON", 0), f("daniel.whitfield@examplemail.com", "EMAIL_ADDRESS", 60)];

describe.skipIf(!have)("pictures", () => {
  it("Word: every picture becomes a numbered grey label and no image is left", async () => {
    const data = readFileSync(DIR + "pics.docx");
    expect(await countPictures(data)).toBe(3);
    const r = await anonymizeDocxFile("pics.docx", data, findings);
    expect(r.pictures).toBe(3);
    expect(await findDocxPictures(r.data)).toEqual([]);
    const text = await readDocxText(r.data);
    expect(text).toContain("[IMAGE_1]"); expect(text).toContain("[IMAGE_3]");
    expect(text).not.toContain("Daniel");
    const zip = await JSZip.loadAsync(r.data);
    expect(Object.keys(zip.files).filter((n) => /media\//.test(n))).toEqual([]); // nothing refers to a picture any more, so not even the grey one is kept
  });
  it("Word: switched off, pictures stay", async () => {
    const r = await anonymizeDocxFile("pics.docx", readFileSync(DIR + "pics.docx"), findings, { pictures: false });
    expect(r.pictures).toBe(0);
    expect((await findDocxPictures(r.data)).length).toBeGreaterThan(0);
  });
  it("Word: own tag wording", async () => {
    const r = await anonymizeDocxFile("pics.docx", readFileSync(DIR + "pics.docx"), findings, { style: { labels: { IMAGE: "PICTURE" }, brackets: false } });
    expect(await readDocxText(r.data)).toContain("PICTURE_1");
  });
  it("PDF: pictures are removed from the file and labelled", async () => {
    const data = readFileSync(DIR + "pics.pdf");
    expect((await countPdfPictures(data)).pictures).toBe(2);
    const r = await anonymizePdfFile("pics.pdf", data, findings);
    expect(r.pictures).toBe(2);
    const again = await countPdfPictures(r.data);
    expect(again.pictures).toBe(0);
  });
  it("PDF: switched off, the check is skipped and pictures stay", async () => {
    const r = await anonymizePdfFile("pics.pdf", readFileSync(DIR + "pics.pdf"), findings, { pictures: false });
    expect(r.pictures).toBe(0);
    expect((await countPdfPictures(r.data)).pictures).toBe(2);
  });
  it("pictures only: no text findings still works", async () => {
    const w = await anonymizeDocxFile("pics.docx", readFileSync(DIR + "pics.docx"), []);
    expect(w.pictures).toBe(3);
    const p = await anonymizePdfFile("pics.pdf", readFileSync(DIR + "pics.pdf"), []);
    expect(p.pictures).toBe(2);
  });
  const grey = (data: Uint8Array) => { // average brightness of page 1 (white 255, the grey boxes about 217)
    const pm = mupdf.Document.openDocument(data, "application/pdf").loadPage(0).toPixmap(mupdf.Matrix.identity, mupdf.ColorSpace.DeviceGray, false, true);
    const px = pm.getPixels(); let sum = 0; for (const v of px) sum += v; return sum / px.length;
  };
  it("PDF: a page-sized background picture is removed without greying out the page", async () => {
    const r = await anonymizePdfFile("bg.pdf", readFileSync(DIR + "bg.pdf"), findings);
    expect(r.pictures).toBe(2); // the background and the photo
    expect((await countPdfPictures(r.data)).pictures).toBe(0);
    expect(grey(r.data)).toBeGreaterThan(240); // page stays readable: white with a few small grey tags
  });
  it("PDF: a page that is only a picture (a scan) still becomes a grey box", async () => {
    const r = await anonymizePdfFile("scan.pdf", readFileSync(DIR + "scan.pdf"), findings);
    expect(r.pictures).toBe(1);
    expect(grey(r.data)).toBeLessThan(230);
  });
  it("PDF: a card panel behind text, shadow strips and icons: text stays readable, only real pictures get boxes", async () => {
    const r = await anonymizePdfFile("card.pdf", readFileSync(DIR + "card.pdf"), findings);
    expect(r.pictures).toBe(2); // the panel (a tag in its corner) and the logo (a box); strips, corner and icon are removed silently
    expect((await countPdfPictures(r.data)).pictures).toBe(0);
    expect(grey(r.data)).toBeGreaterThan(248); // a box over the whole panel would bring this under 245
  });
  it("is a LeakError type when the check fails", () => { expect(new LeakError([["a", "b"]]).leaks.length).toBe(1); });
});
