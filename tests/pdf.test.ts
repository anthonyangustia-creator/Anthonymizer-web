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
