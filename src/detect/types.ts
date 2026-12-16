export type Level = "high" | "low";

export interface Finding {
  text: string;
  type: string;
  start: number;
  end: number;
  score: number;
  /** "high" is handled automatically in semi-automatic mode; "low" asks the user */
  level: Level;
}

/** A raw span from a recognizer or the NER model, before the scoring rules in analyze() */
export interface Raw {
  type: string;
  start: number;
  end: number;
  score: number;
  /** the phrase around it proves it is a company, so the usual score rules do not apply */
  party?: boolean;
}

export type LocationLevel = "none" | "addresses" | "full";

export interface AnalyzeOptions {
  threshold?: number;
  never?: string[];
  always?: string[];
  locationLevel?: LocationLevel;
  /** replaces the built-in "never anonymize" list when given */
  defaultNever?: string[];
  /** spans from an NER model (PERSON, ORGANIZATION, LOCATION, NRP, DATE_TIME); empty means rules only */
  ner?: Raw[];
}
