import { anonymizeDocx, countPictures, readDocxText } from "./docx";
import { findDocxPictures } from "../redact/verifypics";
import { findLeaks, verifyOrThrow, LeakError } from "../redact/verify";
import { buildMapping, outputStem } from "../redact/mapping";
import type { Finding } from "../detect/types";
import type { Style } from "../redact/mapping";

export { readPdfText } from "./pdf";
export async function countPdfPictures(data: ArrayBuffer | Uint8Array) { return (await import("./pdfwrite")).countPdfPictures(data); }
export { readDocxText, countPictures, anonymizeDocx, findLeaks, verifyOrThrow, buildMapping };

export interface FileReport { name: string; data: Uint8Array; replacements: number; pictures: number; placeholders: number; renamed: boolean; verified: true }

/** Anonymize a .docx and return a .docx. Nothing is returned unless the saved bytes pass the read-back check. */
export async function anonymizeDocxFile(fileName: string, data: ArrayBuffer | Uint8Array, findings: Finding[], opts: { stripMetadata?: boolean; style?: Style; pictures?: boolean } = {}): Promise<FileReport> {
  const mapping = buildMapping(findings, opts.style);
  const { stem, renamed } = outputStem(fileName, mapping, findings);
  const { data: out, replacements, pictures } = await anonymizeDocx(data, mapping, opts);
  await verifyOrThrow(out, mapping); // fail closed: a leak throws and the bytes never leave this function
  if (opts.pictures !== false) { const left = await findDocxPictures(out); if (left.length) throw new LeakError(left); }
  return { name: stem + ".docx", data: out, replacements, pictures, placeholders: new Set(Object.values(mapping)).size, renamed, verified: true };
}

/** Anonymize a text PDF and return a PDF. The saved bytes are re-read, and nothing is returned if any original text can still be found. */
export async function anonymizePdfFile(fileName: string, data: ArrayBuffer | Uint8Array, findings: Finding[], opts: { stripMetadata?: boolean; style?: Style; pictures?: boolean } = {}): Promise<FileReport> {
  const mapping = buildMapping(findings, opts.style);
  const { stem, renamed } = outputStem(fileName, mapping, findings);
  // MuPDF is a 10 MB WebAssembly module: loaded only when a PDF is actually saved
  const [{ anonymizePdf }, { findPdfLeaks, findPdfPictures }] = await Promise.all([import("./pdfwrite"), import("../redact/verifypdf")]);
  const { data: out, replacements, pictures } = anonymizePdf(data, mapping, opts);
  let leaks;
  try { leaks = findPdfLeaks(out, Object.keys(mapping)); if (opts.pictures !== false) leaks = leaks.concat(findPdfPictures(out)); }
  catch (e) { leaks = [["(the check could not finish)", `${(e as Error).name}: ${(e as Error).message}`] as [string, string]]; }
  if (leaks.length) throw new LeakError(leaks); // fail closed: the bytes never leave this function
  return { name: stem + ".pdf", data: out, replacements, pictures, placeholders: new Set(Object.values(mapping)).size, renamed, verified: true };
}

/** Pick the writer by the incoming format: Word in, Word out; PDF in, PDF out. */
export function anonymizeFile(fileName: string, data: ArrayBuffer | Uint8Array, findings: Finding[], opts: { stripMetadata?: boolean; style?: Style; pictures?: boolean } = {}): Promise<FileReport> {
  const ext = fileName.toLowerCase().split(".").pop();
  if (ext === "docx") return anonymizeDocxFile(fileName, data, findings, opts);
  if (ext === "pdf") return anonymizePdfFile(fileName, data, findings, opts);
  return Promise.reject(new Error("Unsupported file type: only .docx and .pdf are supported."));
}
