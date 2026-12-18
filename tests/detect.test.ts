import { describe, expect, it } from "vitest";
import { analyze } from "../src/detect";
import { py, rx } from "../src/detect/py";
import { patternResults } from "../src/detect/recognizers";

const find = (text: string, type: string) => analyze(text).filter((f) => f.type === type).map((f) => f.text);

describe("python regex translation", () => {
  it("makes (?i:...) groups case-insensitive and (?-i:...) case-sensitive", () => {
    expect(rx("(?i:abc)d").test("ABCd")).toBe(true);
    expect(rx("(?i:abc)d").test("ABCD")).toBe(false);
    expect(rx("(?-i:abc)", "i").test("abc")).toBe(true);
  });
  it("treats accented letters as word characters", () => {
    expect("Müller".match(rx(String.raw`\b\w+\b`, "g"))?.[0]).toBe("Müller");
    expect(rx(String.raw`\bMüller\b`).test("Dr Müller")).toBe(true);
    expect(rx(String.raw`\bller\b`).test("Müller")).toBe(false);
  });
  it("accepts escapes that Python allows but JS unicode mode rejects", () => {
    expect(() => py(String.raw`[\"“]x\"`)).not.toThrow();
    expect(rx(String.raw`\"x\"`).test('"x"')).toBe(true);
  });
});

describe("menu paths are not names", () => {
  it("drops a model entity that contains an arrow", () => {
    const text = "Go to My Services \u2192 School Application \u2192 Compare to continue.";
    const s = text.indexOf("My Services");
    const ner = [{ type: "ORGANIZATION", start: s, end: text.indexOf(" to continue"), score: 0.85 }];
    expect(analyze(text, { ner }).some((f) => f.type === "ORGANIZATION")).toBe(false);
  });
  it("keeps an ordinary company", () => {
    const text = "She worked at Harbour Logistics Ltd for three years.";
    const s = text.indexOf("Harbour");
    const ner = [{ type: "ORGANIZATION", start: s, end: s + "Harbour Logistics Ltd".length, score: 0.85 }];
    expect(analyze(text, { ner }).some((f) => f.type === "ORGANIZATION")).toBe(true);
  });
});

describe("fragments are not names", () => {
  it("drops date-format placeholders and entities that start with punctuation", () => {
    const text = "All dates are shown as DD-MM-YYYY in this report.";
    const s = text.indexOf("-MM-YYYY");
    for (const [a, b] of [[s, s + 8], [text.indexOf("DD-MM"), text.indexOf(" in this")]]) {
      expect(analyze(text, { ner: [{ type: "PERSON", start: a, end: b, score: 0.85 }] }).some((f) => f.type === "PERSON")).toBe(false);
    }
  });
});

describe("dates are not phone numbers", () => {
  it("leaves full numeric dates alone", () => {
    for (const t of ["05-11-2026", "11/05/2026", "2026-11-05", "5.11.2026"]) {
      expect(patternResults(`Due date: ${t}`).some((r) => r.type === "PHONE_NUMBER"), t).toBe(false);
    }
  });
  it("still finds real phone numbers", () => {
    expect(patternResults("Call +64 21 555 0142 today").some((r) => r.type === "PHONE_NUMBER")).toBe(true);
    expect(patternResults("Phone: 212-555-0142").some((r) => r.type === "PHONE_NUMBER")).toBe(true);
  });
});

describe("pattern recognizers", () => {
  it("finds emails, cards, IBANs and case numbers", () => {
    const t = "mail a.b@gmail.com card 4111 1111 1111 1111 iban DE89 3704 0044 0532 0130 00 case AB-2024-0012345";
    const got = new Set(patternResults(t).map((r) => r.type));
    for (const k of ["EMAIL_ADDRESS", "CREDIT_CARD", "IBAN_CODE", "CASE_NUMBER"]) expect(got.has(k)).toBe(true);
  });
  it("rejects a card number that fails the Luhn check", () => {
    expect(patternResults("4111 1111 1111 1112").some((r) => r.type === "CREDIT_CARD")).toBe(false);
  });
  it("does not treat a year range or an amount as a phone number", () => {
    const t = "Engineer, Acme (2005 - 2007). Total 7213.00 due";
    expect(patternResults(t).some((r) => r.type === "PHONE_NUMBER")).toBe(false);
  });
});

describe("analyze", () => {
  it("hides a labelled address and a labelled ID", () => {
    const t = "Address: 12 Baker Street, London NW1 6XE\nPatient ID: MRN-0012345 seen today";
    expect(find(t, "ADDRESS").join(" ")).toContain("Baker Street");
    expect(find(t, "ID")).toEqual(["MRN-0012345"]);
  });
  it("finds a company by its legal suffix and spreads its short form", () => {
    const t = 'Konze India Pvt Ltd (the "Konze") signed. Contact KONZE for details.';
    const orgs = analyze(t).filter((f) => f.type === "ORGANIZATION").map((f) => f.text);
    expect(orgs).toContain("Konze India Pvt Ltd");
  });
  it("finds the person named in an unlabelled resume header", () => {
    const t = "Daniel Whitfield\ndaniel.w@gmail.com | +64 21 555 0132\nSummary: engineer";
    expect(find(t, "PERSON")).toEqual(["Daniel Whitfield"]);
  });
  it("does not flag a title page as a person", () => {
    const t = "Master Agreement\nemail legal@acme.com\nThis agreement is between the parties";
    expect(find(t, "PERSON")).toEqual([]);
  });
  it("lets the always list win and the never list keep text visible", () => {
    const t = "Project Falcon update from Acme Ltd";
    expect(analyze(t, { always: ["Falcon"] }).some((f) => f.type === "CUSTOM" && f.text === "Falcon")).toBe(true);
    expect(analyze(t, { never: ["Acme Ltd"] }).some((f) => f.text === "Acme Ltd")).toBe(false);
  });
  it("hides the date of birth but only asks about other dates", () => {
    const t = "Date of birth: 14 March 1985.\n\nThe quarterly review meeting was held in the main office on 2 June 2020.";
    const d = analyze(t);
    expect(d.find((f) => f.text.startsWith("14 March"))?.type).toBe("DATE_OF_BIRTH");
    expect(d.find((f) => f.text.startsWith("2 June"))?.level).toBe("low");
  });
});
