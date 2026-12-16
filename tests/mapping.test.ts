import { describe, expect, it } from "vitest";
import { buildMapping, buildPattern, lookup, outputStem, replaceText } from "../src/redact/mapping";

const f = (text: string, type: string, start: number) => ({ text, type, start });

describe("mapping", () => {
  it("handles hyphens, slashes, dots, brackets and apostrophes in the text to hide", () => {
    const m = { "Rice-Cooper": "[NAME_1]", "H.No. 425, Gole Street, Suryapet-743589": "[ADDRESS_1]", "https://www.linkedin.com/in/x-y-62": "[URL_1]", "O'Neil (Jr)": "[NAME_2]", "a+b@mail.example.org": "[EMAIL_1]" };
    const t = replaceText("Rice-Cooper lives at H.No. 425, Gole Street, Suryapet-743589; see https://www.linkedin.com/in/x-y-62, O'Neil (Jr) and a+b@mail.example.org.", m);
    expect(t).toBe("[NAME_1] lives at [ADDRESS_1]; see [URL_1], [NAME_2] and [EMAIL_1].");
  });
  it("matches whole words only, ignoring case and runs of spaces", () => {
    const m = { Ann: "[NAME_1]" };
    expect(replaceText("Annual report by ann  and Ann's team, Joanne", m)).toBe("Annual report by [NAME_1]  and [NAME_1]'s team, Joanne");
    expect(lookup({ "Daniel  Whitfield": "[NAME_1]" })("daniel whitfield")).toBe("[NAME_1]");
  });
  it("links short and long forms of one name, numbers per type", () => {
    const m = buildMapping([f("Daniel Whitfield", "PERSON", 1), f("Whitfield", "PERSON", 5), f("Mr. Whitfield", "PERSON", 9), f("Priya Raman", "PERSON", 12), f("a@b.co", "EMAIL_ADDRESS", 13)]);
    expect(m["Whitfield"]).toBe(m["Daniel Whitfield"]);
    expect(m["Mr. Whitfield"]).toBe(m["Daniel Whitfield"]);
    expect(m["Priya Raman"]).toBe("[NAME_2]");
    expect(m["a@b.co"]).toBe("[EMAIL_1]");
  });
  it("hides names in the output file name without brackets", () => {
    const m = buildMapping([f("Daniel Whitfield", "PERSON", 1)]);
    expect(outputStem("Whitfield_CV.pdf", m, [f("Daniel Whitfield", "PERSON", 1)])).toEqual({ stem: "NAME_1_CV_anonymized", renamed: true });
    expect(outputStem("notes.docx", m).renamed).toBe(false);
  });
  it("an empty mapping matches nothing", () => {
    expect("x".match(buildPattern({}))).toBeNull();
  });
});
