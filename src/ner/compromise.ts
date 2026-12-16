/**
 * Tiny name finder with no model download: the `compromise` library (a word list plus grammar rules, ~300 KB).
 * Used as a fallback and as a size/accuracy reference point for the real in-browser NER model.
 */
import nlp from "compromise";
import type { Raw } from "../detect/types";

export function compromiseSpans(text: string): Raw[] {
  const doc = nlp(text);
  const out: Raw[] = [];
  const add = (type: string, matches: ReturnType<typeof doc.people>) => {
    const json = matches.json({ offset: true }) as Array<{ offset: { start: number; length: number }; text: string }>;
    for (const j of json) {
      const start = j.offset.start;
      const t = text.slice(start, start + j.offset.length).replace(/[\s,.;:]+$/g, "");
      if (t) out.push({ type, start, end: start + t.length, score: 0.85 });
    }
  };
  add("PERSON", doc.people());
  add("ORGANIZATION", doc.organizations());
  add("LOCATION", doc.places());
  return out;
}
