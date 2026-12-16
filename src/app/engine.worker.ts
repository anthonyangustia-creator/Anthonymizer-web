/// <reference lib="webworker" />
/** Everything that touches a document runs here, off the main thread: the model, detection, and the file readers and writers. */
import { analyze } from "../detect";
import { SpacyNer } from "../ner/spacy/model";
import { loadSpacyFromUrl } from "../ner/spacy/load-web";
import { toRaw } from "../ner/spacy/map";
import { anonymizeFile, countPdfPictures, countPictures, readDocxText, readPdfText } from "../files";
import { LeakError } from "../redact/verify";
import type { Request, Response, AnalyzeResult } from "./protocol";

declare const self: DedicatedWorkerGlobalScope;
let ner: SpacyNer | null = null;
const post = (m: Response, transfer: Transferable[] = []) => self.postMessage(m, transfer);

async function setupPdfJs(): Promise<void> {
  const pdfjs: any = await import("pdfjs-dist/legacy/build/pdf.mjs");
  if (!pdfjs.GlobalWorkerOptions.workerSrc) pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/legacy/build/pdf.worker.mjs", import.meta.url).href;
}

async function readText(name: string, data: ArrayBuffer): Promise<string> {
  const ext = name.toLowerCase().split(".").pop();
  if (ext === "docx") return readDocxText(new Uint8Array(data));
  if (ext === "pdf") { await setupPdfJs(); return readPdfText(new Uint8Array(data)); }
  throw new Error("Only .docx and .pdf files are supported.");
}

self.onmessage = async (ev: MessageEvent<Request>) => {
  const req = ev.data;
  try {
    if (req.type === "load") {
      ner = new SpacyNer(await loadSpacyFromUrl(req.base, (loaded, total) => post({ type: "progress", stage: "model", loaded, total })));
      post({ id: req.id, ok: true, result: true });
    } else if (req.type === "analyze") {
      const t = performance.now();
      const text = await readText(req.name, req.data);
      const findings = analyze(text, { locationLevel: req.location, always: req.always, never: req.never, ner: ner ? toRaw(ner.recognize(text)) : [] });
      let pictures = 0, scanned = false;
      try {
        if (req.name.toLowerCase().endsWith(".pdf")) {
          const c = await countPdfPictures(new Uint8Array(req.data));
          pictures = c.pictures;
          scanned = c.pages > 0 && pictures > 0 && text.replace(/\s/g, "").length < 25 * c.pages; // pictures but hardly any text: a scan
        } else pictures = await countPictures(new Uint8Array(req.data));
      } catch { /* counting is a convenience: the save step does its own checks */ }
      const result: AnalyzeResult = { text, findings, ms: performance.now() - t, pictures, scanned };
      post({ id: req.id, ok: true, result });
    } else if (req.type === "anonymize") {
      if (req.name.toLowerCase().endsWith(".pdf")) await setupPdfJs();
      const r = await anonymizeFile(req.name, new Uint8Array(req.data), req.findings, { style: req.style, pictures: req.pictures });
      post({ id: req.id, ok: true, result: { name: r.name, data: r.data, replacements: r.replacements, pictures: r.pictures, placeholders: r.placeholders, renamed: r.renamed } }, [r.data.buffer as ArrayBuffer]);
    }
  } catch (e) {
    const id = (req as any).id as number;
    post({ id, ok: false, error: (e as Error).message, leaks: e instanceof LeakError ? e.leaks : undefined });
  }
};
