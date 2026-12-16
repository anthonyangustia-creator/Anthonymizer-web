import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { anonymizeDocxFile, readDocxText, verifyOrThrow, findLeaks } from "../src/files";
import { LeakError } from "../src/redact/verify";
import type { Finding } from "../src/detect/types";

const file = process.env.LEAKY_DOCX ?? "/home/claude/work/docx/leaky.docx";
const NAME = "Daniel Whitfield", EMAIL = "daniel.whitfield@examplemail.com", PRIYA = "Priya Natarajan", PEMAIL = "priya.natarajan@examplemail.com";
const f = (text: string, type: string, start = 0): Finding => ({ text, type, start, end: start + text.length, score: 0.9, level: "high" });

describe.skipIf(!existsSync(file))("Word files (desktop leaky_docx fixture)", () => {
  const data = () => new Uint8Array(readFileSync(file));
  const findings = [f(NAME, "PERSON", 1), f(EMAIL, "EMAIL_ADDRESS", 2), f(PRIYA, "PERSON", 3), f(PEMAIL, "EMAIL_ADDRESS", 4)];

  it("reads headers first, then body, footnotes and endnotes, with each text box once", async () => {
    const t = await readDocxText(data());
    expect(t.startsWith("First-page header: " + NAME)).toBe(true);
    expect(t.split("Textbox: " + NAME).length - 1).toBe(1);
    expect(t).toContain("Footnote: " + NAME);
    expect(t).toContain("Endnote: " + NAME);
    expect(t).toContain("Content control: " + PRIYA);
    expect(t).not.toContain("Deleted"); // tracked deletions are not visible text
  });

  it("the check finds every place the original is hidden when nothing is removed", async () => {
    const leaks = await findLeaks(data(), [NAME, EMAIL]);
    const where = leaks.map(([, w]) => w).join("|");
    for (const w of ["the main text", "a page header", "the footnotes", "the endnotes", "the comments", "the document properties", "the custom document properties", "the links"]) expect(where).toContain(w);
    await expect(verifyOrThrow(data(), { [NAME]: "[NAME_1]" })).rejects.toBeInstanceOf(LeakError);
  });

  it("anonymizes everywhere, strips hidden data, and passes the read-back check", async () => {
    const r = await anonymizeDocxFile("Whitfield_CV.docx", data(), findings);
    expect(r.verified).toBe(true);
    expect(r.name).toBe("NAME_1_CV_anonymized.docx");
    const text = await readDocxText(r.data);
    expect(text).toContain("[NAME_1]");
    expect(text).not.toMatch(/Whitfield|Natarajan|examplemail/);
    expect(await findLeaks(r.data, [NAME, EMAIL, PRIYA, PEMAIL, "Whitfield Ltd"])).toEqual([]);
    // what must survive: the footer's page-number fields
    expect(text).toMatch(/Page 1 of 1/);
  });

  it("fails closed: a saved file that still holds a name is refused", async () => {
    await expect(verifyOrThrow(data(), { [PRIYA]: "[NAME_2]" })).rejects.toThrow(/was not saved/);
  });
});
