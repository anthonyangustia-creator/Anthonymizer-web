import type { Finding, LocationLevel } from "../detect/types";
import type { Style } from "../redact/mapping";

export type Request =
  | { id: number; type: "load"; base: string }
  | { id: number; type: "analyze"; name: string; data: ArrayBuffer; location: LocationLevel; always: string[]; never: string[] }
  | { id: number; type: "anonymize"; name: string; data: ArrayBuffer; findings: Finding[]; style: Style };

export type Response =
  | { id: number; ok: true; result: any }
  | { id: number; ok: false; error: string; leaks?: Array<[string, string]> }
  | { type: "progress"; stage: string; loaded: number; total: number };

export interface AnalyzeResult { text: string; findings: Finding[]; ms: number }
export interface AnonymizeResult { name: string; data: Uint8Array; replacements: number; placeholders: number; renamed: boolean }

export type Body<T> = T extends unknown ? Omit<T, "id"> : never;
