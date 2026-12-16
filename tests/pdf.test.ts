import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readPdfText } from "../src/files/pdf";

const pdf = process.env.PDF_FIXTURE ?? "/home/claude/anthonymizer/tests/fixtures/resume_libreoffice.pdf";
const ref = process.env.PDF_REF ?? "/home/claude/work/resume_lo_pymupdf.txt";

describe.skipIf(!existsSync(pdf) || !existsSync(ref))("text PDF reader (desktop fixture)", () => {
  it("gives the same lines as PyMuPDF on the desktop's LibreOffice resume", async () => {
    const mine = await readPdfText(new Uint8Array(readFileSync(pdf)));
    expect(mine).toBe(readFileSync(ref, "utf-8"));
  });
  it("refuses a PDF with no text", async () => {
    await expect(readPdfText(new Uint8Array(readFileSync(pdf)).slice(0, 10))).rejects.toThrow();
  });
});

import { anonymizePdfFile } from "../src/files";
import { findPdfLeaks } from "../src/redact/verifypdf";
import { LeakError } from "../src/redact/verify";
import type { Finding } from "../src/detect/types";

const leaky = process.env.LEAKY_PDF ?? "/home/claude/work/leaky.pdf";
const f = (text: string, type: string, start: number): Finding => ({ text, type, start, end: start + text.length, score: 0.9, level: "high" });

describe.skipIf(!existsSync(leaky))("PDF writer and read-back check", () => {
  const data = () => new Uint8Array(readFileSync(leaky));
  const NAME = "Daniel Whitfield", EMAIL = "daniel.whitfield@examplemail.com";

  it("the check finds the name in every hiding place of the untouched file", async () => {
    const where = findPdfLeaks(data(), [NAME, EMAIL]).map(([, w]) => w).join("|");
    expect(where).toContain("the text of page 1");
    expect(where).toContain("the document properties");
    expect(where).toContain("the attached files");
    expect(where).toContain("links on page 1");
  });

  it("redacts text, hidden text, text outside the page, comments, links, properties and attachments, and passes the check", async () => {
    const r = await anonymizePdfFile("Whitfield_CV.pdf", data(), [f(NAME, "PERSON", 1), f(EMAIL, "EMAIL_ADDRESS", 2)]);
    expect(r.name).toBe("NAME_1_CV_anonymized.pdf");
    expect(findPdfLeaks(r.data, [NAME, EMAIL, "Whitfield"])).toEqual([]);
    const text = await readPdfText(r.data);
    expect(text).toContain("Priya Natarajan"); // not approved, so it stays
    expect(text).not.toMatch(/Whitfield/);
    expect(text).toContain("[NAME_1]");
  });

  it("fails closed: a name hidden inside an address that was not approved is reported, never silently kept", async () => {
    // "Daniel Whitfield" also sits inside the e-mail address. Approving only the name leaves the address, and the check says so.
    await expect(anonymizePdfFile("x.pdf", data(), [f(NAME, "PERSON", 1)])).rejects.toBeInstanceOf(LeakError);
  });
});
