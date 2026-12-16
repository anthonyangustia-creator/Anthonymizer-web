import type { Raw } from "../../detect/types";
import type { Entity } from "./model";

/** spaCy label -> Presidio entity type, as the desktop app's SpacyRecognizer maps them. Other labels are ignored. */
const LABELS: Record<string, string> = {
  PERSON: "PERSON",
  GPE: "LOCATION",
  LOC: "LOCATION",
  FAC: "LOCATION",
  ORG: "ORGANIZATION",
  DATE: "DATE_TIME",
  NORP: "NRP",
};

export function toRaw(ents: Entity[], score = 0.85): Raw[] {
  const out: Raw[] = [];
  for (const e of ents) {
    const type = LABELS[e.label];
    if (type) out.push({ type, start: e.start, end: e.end, score });
  }
  return out;
}
