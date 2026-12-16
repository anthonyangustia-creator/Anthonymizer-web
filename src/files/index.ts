import { anonymizeDocx, readDocxText } from "./docx";
import { findLeaks, verifyOrThrow } from "../redact/verify";
import { buildMapping, outputStem } from "../redact/mapping";
import type { Finding } from "../detect/types";
import type { Style } from "../redact/mapping";

export { readPdfText } from "./pdf";
export { readDocxText, anonymizeDocx, findLeaks, verifyOrThrow, buildMapping };

export interface FileReport { name: string; data: Uint8Array; replacements: number; placeholders: number; renamed: boolean; verified: true }

/** Anonymize a .docx and return a .docx. Nothing is returned unless the saved bytes pass the read-back check. */
export async function anonymizeDocxFile(fileName: string, data: ArrayBuffer | Uint8Array, findings: Finding[], opts: { stripMetadata?: boolean; style?: Style } = {}): Promise<FileReport> {
  const mapping = buildMapping(findings, opts.style);
  const { stem, renamed } = outputStem(fileName, mapping, findings);
  const { data: out, replacements } = await anonymizeDocx(data, mapping, opts);
  await verifyOrThrow(out, mapping); // fail closed: a leak throws and the bytes never leave this function
  return { name: stem + ".docx", data: out, replacements, placeholders: new Set(Object.values(mapping)).size, renamed, verified: true };
}
