import { describe, expect, it } from "vitest";
import { chosenFindings, defaultSelected, editGroup, inverseMapping, makeGroups, markText, occurrences, planReview, previewText, segments } from "../src/app/review";
import type { Finding } from "../src/detect/types";

const text = "Daniel Whitfield met Acme Ltd on 3 March 2021. daniel whitfield signed. Annual report. Born 3 March 1988. Call 415 555 0142.";
const f = (t: string, type: string, score: number): Finding[] => {
  const out: Finding[] = [];
  for (let i = text.toLowerCase().indexOf(t.toLowerCase()); i >= 0; i = text.toLowerCase().indexOf(t.toLowerCase(), i + 1)) out.push({ text: text.slice(i, i + t.length), type, start: i, end: i + t.length, score, level: score >= 0.8 ? "high" : "low" });
  return out;
};
const make = () => makeGroups([...f("Daniel Whitfield", "PERSON", 0.9), ...f("Acme Ltd", "ORGANIZATION", 0.4), ...f("3 March 2021", "DATE_TIME", 0.7), ...f("3 March 1988", "DATE_OF_BIRTH", 0.95), ...f("415 555 0142", "PHONE_NUMBER", 0.99)]);

describe("review modes", () => {
  it("groups the same text, whatever its capitals, into one decision", () => {
    const g = make();
    expect(g.length).toBe(5);
    expect(g.find((x) => x.type === "PERSON")!.findings.length).toBe(2);
  });
  it("fully automatic asks nothing and leaves ordinary dates visible but always hides dates of birth", () => {
    const g = make();
    expect(planReview(g, "auto", "balanced")).toEqual([]);
    expect(g.find((x) => x.type === "DATE_TIME")!.decision).toBe(false);
    expect(g.find((x) => x.type === "DATE_OF_BIRTH")!.decision).toBe(true);
    expect(g.find((x) => x.type === "ORGANIZATION")!.decision).toBe(true); // uncertain items are hidden too
  });
  it("guided asks about every item", () => {
    const g = make();
    expect(planReview(g, "guided", "balanced").length).toBe(5);
    expect(g.every((x) => x.decision === null)).toBe(true);
  });
  it("semi-automatic asks by caution level: cautious almost everything, balanced the uncertain, fast only the least certain", () => {
    const names = (c: "cautious" | "balanced" | "fast") => planReview(make(), "semi", c).map((x) => x.type).sort();
    expect(names("cautious")).toEqual(["DATE_OF_BIRTH", "DATE_TIME", "ORGANIZATION", "PERSON"]); // 0.99 is not below 0.99
    expect(names("balanced")).toEqual(["DATE_TIME", "ORGANIZATION"]);
    expect(names("fast")).toEqual(["ORGANIZATION"]);
    const g = make(); planReview(g, "semi", "balanced");
    expect(g.find((x) => x.type === "PERSON")!.decision).toBe(true); // confident: hidden without asking
  });
});

describe("marking and editing", () => {
  it("hides missed text everywhere, whole words only", () => {
    expect(occurrences(text, "ann", "CUSTOM").length).toBe(0); // "Annual" does not count
    const g = make();
    const added = markText(g, text, "daniel", "PERSON")!;
    expect(added.findings.length).toBe(2);
    expect(markText(g, text, "nobody", "PERSON")).toBeNull();
  });
  it("edit changes what a group hides", () => {
    const g = make(), p = g.find((x) => x.type === "ORGANIZATION")!;
    expect(editGroup(g, p, text, "Acme")).toBe(true);
    expect(p.findings[0].text).toBe("Acme");
    expect(editGroup(g, p, text, "Zzz")).toBe(false);
  });
});

describe("preview", () => {
  it("shows the result with the same replacement rules as the writers, and the original with its highlights", () => {
    const g = make(); planReview(g, "auto", "balanced");
    const out = previewText(text, g);
    expect(out).toContain("[NAME_1] met [COMPANY_1] on 3 March 2021. [NAME_1] signed.");
    expect(out).toContain("Born [DOB_1].");
    expect(out).toContain("Annual report");
    expect(segments(text, g).map((s) => s.text).join("")).toBe(text); // the highlighted view loses nothing
    expect(chosenFindings(g).length).toBeGreaterThan(0);
  });
  it("custom tag wording", () => {
    const g = make(); planReview(g, "auto", "balanced");
    expect(previewText(text, g, { numbered: false, brackets: false, labels: { PERSON: "Candidate" } })).toContain("Candidate met");
    expect(defaultSelected("DATE_TIME")).toBe(false);
  });
  it("the mapping file maps each tag back to the fullest original text", () => {
    const g = make(); planReview(g, "auto", "balanced");
    expect(inverseMapping(chosenFindings(g))["[NAME_1]"]).toBe("Daniel Whitfield");
  });
});
