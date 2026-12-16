/// <reference types="vite/client" />
import type { Finding } from "../detect/types";
import type { AnalyzeResult, AnonymizeResult, Body, Request, Response } from "./protocol";

const MODEL_BASE = (import.meta.env.VITE_MODEL_BASE as string | undefined) ?? "/models/";
const MAX_BYTES = 40 * 1024 * 1024;

const TYPE_LABEL: Record<string, string> = {
  PERSON: "Name", EMAIL_ADDRESS: "Email", PHONE_NUMBER: "Phone", URL: "Link", US_SSN: "SSN", CREDIT_CARD: "Card number", IBAN_CODE: "IBAN",
  CASE_NUMBER: "Case number", ADDRESS: "Address", LOCATION: "Place", DATE_TIME: "Date", DATE_OF_BIRTH: "Date of birth", ORGANIZATION: "Company",
  NRP: "Group", CUSTOM: "Your text", ID: "ID number",
};

// ---- talking to the worker
const worker = new Worker(new URL("./engine.worker.ts", import.meta.url), { type: "module" });
let nextId = 1;
const pending = new Map<number, { ok: (v: any) => void; fail: (e: Error & { leaks?: Array<[string, string]> }) => void }>();
let onProgress: (stage: string, loaded: number, total: number) => void = () => {};
worker.onerror = (e) => { status.textContent = `The program could not start (${e.message || "worker error"}). Try reloading the page, or use a current version of Chrome, Edge, Firefox or Safari.`; };
worker.onmessage = (ev: MessageEvent<Response>) => {
  const m = ev.data;
  if ("type" in m) { onProgress(m.stage, m.loaded, m.total); return; }
  const p = pending.get(m.id); pending.delete(m.id);
  if (!p) return;
  if (m.ok) p.ok(m.result); else p.fail(Object.assign(new Error(m.error), { leaks: m.leaks }));
};
function call<T>(req: Body<Request>, transfer: Transferable[] = []): Promise<T> {
  const id = nextId++;
  return new Promise<T>((ok, fail) => { pending.set(id, { ok, fail }); worker.postMessage({ ...req, id }, transfer); });
}

// ---- page state
const app = document.getElementById("app")!;
const status = document.getElementById("model-status")!;
let modelReady: Promise<boolean>;
let modelOk = false;
let file: { name: string; data: ArrayBuffer } | null = null;
let analysis: AnalyzeResult | null = null;
let checked = new Map<string, boolean>(); // group key -> hide it
let groups: Group[] = [];

interface Group { key: string; type: string; text: string; level: "high" | "low"; items: Finding[] }

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...kids: Array<Node | string>) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  for (const k of kids) e.append(k);
  return e;
};
const fmtMB = (n: number) => (n / 1e6).toFixed(0) + " MB";

function startModel(): void {
  status.replaceChildren(el("span", { class: "spinner", "aria-hidden": "true" }), "Loading the name-finding model (downloaded once, then kept on this device)…");
  onProgress = (stage, loaded, total) => { if (stage === "model") status.textContent = `Loading the name-finding model… ${fmtMB(loaded)} of about ${fmtMB(total)}`; };
  modelReady = call<boolean>({ type: "load", base: MODEL_BASE }).then(
    () => { modelOk = true; status.textContent = "Ready. Everything runs on this device."; return true; },
    (e) => { modelOk = false; status.textContent = `The name-finding model could not be loaded (${e.message}). Emails, phone numbers and other fixed formats are still found, but names and companies are not.`; return false; },
  );
}

// ---- screens
function showStart(message?: Node): void {
  file = null; analysis = null; groups = []; checked = new Map();
  const input = el("input", { type: "file", accept: ".docx,.pdf,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document", hidden: "" }) as HTMLInputElement;
  const drop = el("div", { class: "drop", tabindex: "0", role: "button", "aria-label": "Choose a Word or PDF file" },
    el("strong", {}, "Drop a Word (.docx) or PDF file here"), "or click to choose one", el("p", { class: "hint" }, "One file at a time. English text. Scanned PDFs (pictures of text) are not supported yet."));
  const pick = () => input.click();
  drop.addEventListener("click", pick);
  drop.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(); } });
  drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
  drop.addEventListener("dragleave", () => drop.classList.remove("over"));
  drop.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("over"); const f = e.dataTransfer?.files?.[0]; if (f) void openFile(f); });
  input.addEventListener("change", () => { const f = input.files?.[0]; if (f) void openFile(f); });
  app.replaceChildren(...(message ? [message] : []), drop, input,
    el("div", { class: "card" }, el("h2", { class: "flush" }, "How it works"),
      el("p", {}, "The app finds names, companies, addresses, emails, phone numbers, dates and ID numbers. You choose what to hide. It saves a copy of the same type (Word stays Word, PDF stays PDF) with each item replaced by a tag like [NAME_1], and removes comments, tracked changes and hidden file details. Then it re-reads the saved copy and refuses to give it to you if any hidden text is still in it.")));
}

function showBusy(text: string): void {
  app.replaceChildren(el("div", { class: "card" }, el("span", { class: "spinner", "aria-hidden": "true" }), text));
}

async function openFile(f: File): Promise<void> {
  const ext = f.name.toLowerCase().split(".").pop();
  if (ext !== "docx" && ext !== "pdf") { showStart(banner("bad", "That file type is not supported. Please choose a .docx or .pdf file.")); return; }
  if (f.size > MAX_BYTES) { showStart(banner("bad", `That file is too large (${fmtMB(f.size)}). The limit for now is ${fmtMB(MAX_BYTES)}.`)); return; }
  showBusy(`Reading ${f.name}…`);
  const data = await f.arrayBuffer();
  file = { name: f.name, data: data.slice(0) };
  await modelReady;
  showBusy(`Looking for names and details in ${f.name}…`);
  try {
    analysis = await call<AnalyzeResult>({ type: "analyze", name: f.name, data }, [data]);
  } catch (e) { showStart(banner("bad", `Could not read ${f.name}: ${(e as Error).message}`)); return; }
  buildGroups();
  showReview();
}

function banner(kind: "ok" | "warn" | "bad", text: string, ...extra: Node[]): HTMLElement {
  return el("div", { class: `banner ${kind}`, role: kind === "bad" ? "alert" : "status" }, text, ...extra);
}

function buildGroups(): void {
  const m = new Map<string, Group>();
  for (const f of analysis!.findings) {
    const key = `${f.type}\u0000${f.text}`;
    const g = m.get(key) ?? { key, type: f.type, text: f.text, level: f.level, items: [] };
    if (f.level === "high") g.level = "high";
    g.items.push(f);
    m.set(key, g);
  }
  groups = [...m.values()].sort((a, b) => a.items[0].start - b.items[0].start);
  checked = new Map(groups.map((g) => [g.key, g.level === "high"]));
}

function context(g: Group): HTMLElement {
  const text = analysis!.text, f = g.items[0];
  const a = Math.max(0, f.start - 28), b = Math.min(text.length, f.end + 28);
  const flat = (s: string) => s.replace(/\s+/g, " ");
  return el("span", { class: "ctx" }, (a > 0 ? "…" : "") + flat(text.slice(a, f.start)), el("mark", {}, flat(text.slice(f.start, f.end))), flat(text.slice(f.end, b)) + (b < text.length ? "…" : ""));
}

function showReview(): void {
  const high = groups.filter((g) => g.level === "high"), low = groups.filter((g) => g.level === "low");
  const out: Node[] = [];
  if (!modelOk) out.push(banner("warn", "Names and companies are not being found, because the name-finding model did not load. Only fixed formats (emails, phones, IDs and similar) are covered. Reload the page to try again."));
  out.push(el("h2", {}, file!.name));
  out.push(el("p", { class: "hint" }, `${groups.length} different item${groups.length === 1 ? "" : "s"} found (${analysis!.findings.length} places in the text). Tick what should be hidden.`));

  const section = (title: string, note: string, list: Group[]) => {
    const box = el("div", { class: "card" }, el("h2", { class: "flush" }, title), el("p", { class: "hint" }, note));
    if (!list.length) { box.append(el("p", {}, "Nothing here.")); return box; }
    const bar = el("div", { class: "bar" });
    const all = el("button", { class: "secondary", type: "button" }, "Tick all"), none = el("button", { class: "secondary", type: "button" }, "Untick all");
    bar.append(all, none); box.append(bar);
    const boxes: HTMLInputElement[] = [];
    for (const g of list) {
      const id = "g" + boxes.length + title.length;
      const cb = el("input", { type: "checkbox", id }) as HTMLInputElement;
      cb.checked = checked.get(g.key) ?? false;
      cb.addEventListener("change", () => { checked.set(g.key, cb.checked); refreshCount(); });
      boxes.push(cb);
      box.append(el("div", { class: "row" }, cb, el("span", { class: "tag" }, TYPE_LABEL[g.type] ?? g.type),
        el("label", { for: id }, el("span", { class: "txt" }, g.text), context(g)), el("span", { class: "count" }, g.items.length > 1 ? `${g.items.length} places` : "1 place")));
    }
    all.addEventListener("click", () => { boxes.forEach((b, i) => { b.checked = true; checked.set(list[i].key, true); }); refreshCount(); });
    none.addEventListener("click", () => { boxes.forEach((b, i) => { b.checked = false; checked.set(list[i].key, false); }); refreshCount(); });
    return box;
  };
  out.push(section("Will be hidden", "These look certain. Untick anything that should stay.", high));
  out.push(section("Please check these", "These might be names, places or dates, but the app is not sure. Tick the ones that should be hidden.", low));

  const input = el("input", { type: "text", "aria-label": "Text to hide that was not found", placeholder: "Something missed? Type it here (any capitals)" }) as HTMLInputElement;
  const addBtn = el("button", { class: "secondary", type: "button" }, "Hide this too");
  const addNote = el("p", { class: "hint", role: "status" });
  addBtn.addEventListener("click", () => addCustom(input.value, addNote));
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") addCustom(input.value, addNote); });
  out.push(el("div", { class: "card" }, el("h2", { class: "flush" }, "Add your own"), el("div", { class: "add" }, input, addBtn), addNote));

  const go = el("button", { type: "button", id: "go" }, "Anonymize");
  const back = el("button", { class: "secondary", type: "button" }, "Choose another file");
  const count = el("span", { class: "hint", id: "count" });
  go.addEventListener("click", () => void runAnonymize());
  back.addEventListener("click", () => showStart());
  out.push(el("div", { class: "bar" }, go, back, el("span", { class: "spacer" }), count));
  app.replaceChildren(...out);
  refreshCount();
}

function refreshCount(): void {
  const n = groups.filter((g) => checked.get(g.key)).length;
  const c = document.getElementById("count"), go = document.getElementById("go") as HTMLButtonElement | null;
  if (c) c.textContent = `${n} item${n === 1 ? "" : "s"} will be hidden`;
  if (go) go.disabled = n === 0;
}

function addCustom(raw: string, note: HTMLElement): void {
  const q = raw.trim();
  if (!q) return;
  const text = analysis!.text, lower = text.toLowerCase(), needle = q.toLowerCase();
  const items: Finding[] = [];
  for (let i = lower.indexOf(needle); i >= 0; i = lower.indexOf(needle, i + needle.length)) {
    const before = text[i - 1] ?? " ", after = text[i + q.length] ?? " ";
    if (/[\p{L}\p{N}]/u.test(before) && /[\p{L}\p{N}]/u.test(q[0])) continue; // whole words only
    if (/[\p{L}\p{N}]/u.test(after) && /[\p{L}\p{N}]/u.test(q[q.length - 1])) continue;
    items.push({ text: text.slice(i, i + q.length), type: "CUSTOM", start: i, end: i + q.length, score: 1, level: "high" });
  }
  if (!items.length) { note.textContent = `“${q}” was not found in the text of this file.`; return; }
  const key = `CUSTOM\u0000${items[0].text}`;
  if (!groups.some((g) => g.key === key)) groups.push({ key, type: "CUSTOM", text: items[0].text, level: "high", items });
  checked.set(key, true);
  analysis!.findings.push(...items.filter(() => !analysis!.findings.some((f) => f.type === "CUSTOM" && f.text === items[0].text)));
  showReview();
  document.getElementById("count")?.focus();
}

async function runAnonymize(): Promise<void> {
  const chosen = groups.filter((g) => checked.get(g.key));
  const findings = chosen.flatMap((g) => g.items.map((f) => ({ ...f, type: g.type, text: g.text === f.text ? f.text : f.text })));
  showBusy("Hiding the selected items and checking the saved file…");
  try {
    const r = await call<AnonymizeResult>({ type: "anonymize", name: file!.name, data: file!.data.slice(0), findings }, []);
    showDone(r);
  } catch (e) {
    const leaks = (e as any).leaks as Array<[string, string]> | undefined;
    const list = leaks ? el("ul", {}, ...leaks.slice(0, 8).map(([t, w]) => el("li", {}, `“${t}” in ${w}`))) : undefined;
    app.replaceChildren(banner("bad", leaks ? "The file was not saved: text that should be hidden could still be found in it. No file is offered, so nothing risky can be shared." : `Something went wrong: ${(e as Error).message}`, ...(list ? [list] : [])),
      el("div", { class: "bar" }, backButton("Back to the list", () => showReview()), backButton("Choose another file", () => showStart())));
  }
}

function backButton(label: string, fn: () => void): HTMLButtonElement {
  const b = el("button", { class: "secondary", type: "button" }, label) as HTMLButtonElement;
  b.addEventListener("click", fn);
  return b;
}

function showDone(r: AnonymizeResult): void {
  const type = r.name.endsWith(".pdf") ? "application/pdf" : "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  const url = URL.createObjectURL(new Blob([r.data as BlobPart], { type }));
  const a = el("a", { class: "btn", href: url, download: r.name }, `Download ${r.name}`);
  app.replaceChildren(
    banner("ok", `Done. ${r.replacements} place${r.replacements === 1 ? "" : "s"} hidden, ${r.placeholders} different tag${r.placeholders === 1 ? "" : "s"}. The saved file was re-read and no hidden text was found in it.`),
    ...(r.renamed ? [banner("warn", "The original file name contained hidden text, so the name of the copy was changed too.")] : []),
    el("div", { class: "bar" }, a, backButton("Back to the list", () => showReview()), backButton("Choose another file", () => { URL.revokeObjectURL(url); showStart(); })),
    el("p", { class: "hint" }, "Nothing left this device. Close this page to forget the file."));
}

startModel();
showStart();
