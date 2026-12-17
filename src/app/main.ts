/// <reference types="vite/client" />
import { initPwa } from "./pwa";
import type { Finding } from "../detect/types";
import type { AnalyzeResult, AnonymizeResult, Body, Request, Response } from "./protocol";
import { chosenFindings, editGroup, groupScore, groupText, inverseMapping, makeGroups, markText, planReview, previewText, segments, tagOf } from "./review";
import type { Caution, Group, Mode } from "./review";
import { clearSettings, loadSettings, saveSettings } from "./settings";
import type { Settings } from "./settings";
import type { Style } from "../redact/mapping";

const MODEL_BASE = (import.meta.env.VITE_MODEL_BASE as string | undefined) ?? "/models/";
const MAX_BYTES = 40 * 1024 * 1024;

const TYPE_LABEL: Record<string, string> = {
  PERSON: "Name", EMAIL_ADDRESS: "Email", PHONE_NUMBER: "Phone", URL: "Link", US_SSN: "SSN", CREDIT_CARD: "Card number", IBAN_CODE: "IBAN",
  CASE_NUMBER: "Case number", ADDRESS: "Address", LOCATION: "Place", DATE_TIME: "Date", DATE_OF_BIRTH: "Date of birth", ORGANIZATION: "Company",
  NRP: "Group", CUSTOM: "Your text", ID: "ID number",
};
// the tag names a person can reword (tag key -> what the person sees)
const TAG_NAMES: Array<[string, string]> = [["PERSON", "Name"], ["ORG", "Company"], ["EMAIL", "Email"], ["PHONE", "Phone"], ["ADDRESS", "Address"], ["PLACE", "Place"], ["DATE", "Date"], ["DOB", "Date of birth"], ["URL", "Link"], ["IMAGE", "Picture"]];
const MODE_TEXT: Record<Mode, [string, string]> = {
  guided: ["Guided", "Shows each detected item one at a time, with the text around it. Best for sensitive documents. Takes longer."],
  semi: ["Semi-automatic", "Hides the confident items itself and asks only about uncertain ones."],
  auto: ["Fully automatic", "Asks nothing while it works. Hides everything it finds, including uncertain items, except ordinary dates (dates of birth are always hidden)."],
};
const CAUTION_TEXT: Record<Caution, string> = { cautious: "Cautious: asks about almost everything", balanced: "Balanced (recommended): asks about uncertain items", fast: "Fast: asks only about the least certain items" };

// ---- talking to the worker
const worker = new Worker(new URL("./engine.worker.ts", import.meta.url), { type: "module" });
let nextId = 1;
const pending = new Map<number, { ok: (v: any) => void; fail: (e: Error & { leaks?: Array<[string, string]> }) => void }>();
let onProgress: (stage: string, loaded: number, total: number) => void = () => {};
const status = document.getElementById("model-status")!;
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

// ---- state
const app = document.getElementById("app")!;
const settings: Settings = loadSettings();
const save = () => saveSettings(settings);
let modelReady: Promise<boolean>;
let modelOk = false;
let file: { name: string; data: ArrayBuffer } | null = null;
let text = "";
let groups: Group[] = [];
let ask: Group[] = [];
let askIndex = 0;
let lastUrl: string | null = null;
let pictureCount = 0;
let notice: Node | null = null;
const replacingPictures = () => settings.pictures && pictureCount > 0;

type Child = Node | string;
function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...kids: Child[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  for (const k of kids) e.append(k);
  return e;
}
const btn = (label: string, fn: () => void, cls = "secondary", extra: Record<string, string> = {}): HTMLButtonElement => {
  const b = el("button", { type: "button", class: cls, ...extra }, label);
  b.addEventListener("click", fn);
  return b;
};
const fmtMB = (n: number) => (n / 1e6).toFixed(0) + " MB";
const banner = (kind: "ok" | "warn" | "bad", msg: string, ...extra: Node[]) => el("div", { class: `banner ${kind}`, role: kind === "bad" ? "alert" : "status" }, msg, ...extra);
const style = (): Style => ({ numbered: settings.numbered, brackets: settings.brackets, labels: settings.labels });
const flat = (s: string) => s.replace(/\s+/g, " ");
const lines = (s: string) => s.split("\n").map((x) => x.trim()).filter(Boolean);
function revokeUrl(): void { if (lastUrl) { URL.revokeObjectURL(lastUrl); lastUrl = null; } }

function startModel(): void {
  status.replaceChildren(el("span", { class: "spinner", "aria-hidden": "true" }), "Loading the name-finding model (downloaded once, then kept on this device)…");
  onProgress = (stage, loaded, total) => { if (stage === "model") status.textContent = `Loading the name-finding model… ${fmtMB(loaded)} of about ${fmtMB(total)}`; };
  modelReady = call<boolean>({ type: "load", base: MODEL_BASE }).then(
    () => { modelOk = true; status.textContent = "Ready. Everything runs on this device."; return true; },
    (e) => { modelOk = false; status.textContent = `The name-finding model could not be loaded (${e.message}). Emails, phone numbers and other fixed formats are still found, but names and companies are not.`; return false; },
  );
}

// ---- start screen
function showStart(message?: Node): void {
  revokeUrl(); file = null; text = ""; groups = []; ask = []; askIndex = 0;
  const input = el("input", { type: "file", accept: ".docx,.pdf,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document", hidden: "" });
  const drop = el("div", { class: "drop", tabindex: "0", role: "button", "aria-label": "Choose a Word or PDF file" },
    el("strong", {}, "Drop a Word (.docx) or PDF file here"), "or click to choose one", el("p", { class: "hint" }, "One file at a time. English text. Scanned PDFs (pictures of text) are not supported yet."));
  drop.addEventListener("click", () => input.click());
  drop.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); input.click(); } });
  drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
  drop.addEventListener("dragleave", () => drop.classList.remove("over"));
  drop.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("over"); const f = e.dataTransfer?.files?.[0]; if (f) void openFile(f); });
  input.addEventListener("change", () => { const f = input.files?.[0]; if (f) void openFile(f); });
  app.replaceChildren(...(message ? [message] : []), el("p", { class: "notice", role: "note" }, el("strong", {}, "Check the result before you share it. "), "This tool finds most names and details, but it can miss some. Use the final preview, and read the saved file once."), drop, input, settingsCard(),
    el("div", { class: "card" }, el("h2", { class: "flush" }, "How it works"),
      el("p", {}, "Anthonymizer is a redaction tool. It finds names, companies, addresses, emails, phone numbers, dates and ID numbers, and you choose what to anonymize. It saves a copy of the same type (Word stays Word, PDF stays PDF) with each item replaced by a tag like [NAME_1], and removes comments, tracked changes and hidden file details. Then it re-reads the saved copy and refuses to give it to you if any text that should be anonymized is still in it.")));
}

function settingsCard(): HTMLElement {
  const card = el("div", { class: "card" }, el("h2", { class: "flush" }, "Settings"));
  // review mode
  const modeBox = el("fieldset", { class: "seg" }, el("legend", {}, "Review mode"));
  const modeHint = el("p", { class: "hint", id: "mode-hint" }, MODE_TEXT[settings.mode][1]);
  const cautionRow = el("div", { class: "field" });
  const caution = el("select", { id: "caution", "aria-label": "Caution" });
  for (const [k, label] of Object.entries(CAUTION_TEXT)) { const o = el("option", { value: k }, label); if (k === settings.caution) o.selected = true; caution.append(o); }
  caution.addEventListener("change", () => { settings.caution = caution.value as Caution; save(); });
  cautionRow.append(el("label", { for: "caution" }, "Caution"), caution);
  const syncCaution = () => { cautionRow.hidden = settings.mode !== "semi"; };
  for (const m of ["guided", "semi", "auto"] as Mode[]) {
    const id = "mode-" + m;
    const r = el("input", { type: "radio", name: "mode", id, value: m }); r.checked = settings.mode === m;
    r.addEventListener("change", () => { settings.mode = m; save(); modeHint.textContent = MODE_TEXT[m][1]; syncCaution(); syncWarn(); });
    modeBox.append(el("label", { for: id, class: "pill" }, r, MODE_TEXT[m][0]));
  }
  // final preview
  const prev = el("input", { type: "checkbox", id: "preview" }); prev.checked = settings.preview;
  const warn = el("p", { class: "hint warn" }, "With the final preview off you will not see what was found until you open the saved file.");
  const syncWarn = () => { warn.hidden = settings.preview || settings.mode === "guided"; };
  prev.addEventListener("change", () => { settings.preview = prev.checked; save(); syncWarn(); });
  // place detail
  const loc = el("select", { id: "loc", "aria-label": "Places" });
  for (const [k, label] of [["addresses", "Street addresses only (recommended)"], ["none", "No places or addresses"], ["full", "Addresses, cities and countries"]]) { const o = el("option", { value: k }, label); if (k === settings.location) o.selected = true; loc.append(o); }
  loc.addEventListener("change", () => { settings.location = loc.value as Settings["location"]; save(); });
  const mapChk = el("input", { type: "checkbox", id: "map" }); mapChk.checked = settings.saveMapping;
  mapChk.addEventListener("change", () => { settings.saveMapping = mapChk.checked; save(); });
  const picChk = el("input", { type: "checkbox", id: "pics" }); picChk.checked = settings.pictures;
  picChk.addEventListener("change", () => { settings.pictures = picChk.checked; save(); });
  card.append(modeBox, modeHint, cautionRow,
    el("div", { class: "field" }, picChk, el("label", { for: "pics" }, "Replace pictures with grey [IMAGE_n] labels (recommended)")),
    el("p", { class: "hint" }, "Covers photos, signatures and text inside pictures. Charts and SmartArt in Word files are removed the same way."),
    el("div", { class: "field" }, prev, el("label", { for: "preview" }, "Show a final preview before saving (recommended)")), warn,
    el("div", { class: "field" }, el("label", { for: "loc" }, "Places"), loc),
    el("div", { class: "field" }, mapChk, el("label", { for: "map" }, "Also offer a mapping file, to reverse the tags later")),
    el("p", { class: "hint" }, "The mapping file contains the hidden text. Keep it apart from the anonymized file."));
  syncCaution(); syncWarn();

  // tag wording
  const num = el("input", { type: "checkbox", id: "num" }); num.checked = settings.numbered;
  num.addEventListener("change", () => { settings.numbered = num.checked; save(); });
  const brk = el("input", { type: "checkbox", id: "brk" }); brk.checked = settings.brackets;
  brk.addEventListener("change", () => { settings.brackets = brk.checked; save(); });
  const labels = el("div", { class: "labels" });
  for (const [tag, name] of TAG_NAMES) {
    const id = "lab-" + tag;
    const i = el("input", { type: "text", id, placeholder: tag === "PERSON" ? "NAME" : tag === "ORG" ? "COMPANY" : tag, value: settings.labels[tag] ?? "" });
    i.addEventListener("input", () => { if (i.value.trim()) settings.labels[tag] = i.value.trim(); else delete settings.labels[tag]; save(); });
    labels.append(el("label", { for: id }, name), i);
  }
  card.append(el("details", {}, el("summary", {}, "Tag wording"),
    el("div", { class: "field" }, num, el("label", { for: "num" }, "Number the tags ([NAME_1], [NAME_2])")),
    el("div", { class: "field" }, brk, el("label", { for: "brk" }, "Put tags in square brackets")),
    el("p", { class: "hint" }, "Your own word for each kind of tag (leave empty for the default):"), labels));

  // word lists
  const list = (key: "always" | "never", title: string, note: string) => {
    const id = "wl-" + key;
    const t = el("textarea", { id, rows: "4", "aria-describedby": id + "-n" }); t.value = settings[key].join("\n");
    t.addEventListener("input", () => { settings[key] = lines(t.value); save(); });
    return el("div", {}, el("label", { for: id }, el("strong", {}, title)), el("p", { class: "hint", id: id + "-n" }, note), t);
  };
  card.append(el("details", {}, el("summary", {}, "My word lists"),
    list("always", "Always hide", "One per line. These are hidden wherever they appear."),
    list("never", "Never hide", "One per line. These are never flagged (a product name, your own company).")));
  card.append(el("div", { class: "bar" }, btn("Clear my saved settings", () => { clearSettings(); Object.assign(settings, loadSettings()); showStart(banner("ok", "Saved settings and word lists were cleared from this browser.")); }),
    el("span", { class: "hint" }, "Settings and word lists stay in this browser only. Documents are never stored.")));
  return card;
}

// ---- opening a file
function showBusy(msg: string): void { app.replaceChildren(el("div", { class: "card" }, el("span", { class: "spinner", "aria-hidden": "true" }), msg)); }

async function openFile(f: File): Promise<void> {
  const ext = f.name.toLowerCase().split(".").pop();
  if (ext !== "docx" && ext !== "pdf") { showStart(banner("bad", "That file type is not supported. Please choose a .docx or .pdf file.")); return; }
  if (f.size > MAX_BYTES) { showStart(banner("bad", `That file is too large (${fmtMB(f.size)}). The limit for now is ${fmtMB(MAX_BYTES)}.`)); return; }
  showBusy(`Reading ${f.name}…`);
  const data = await f.arrayBuffer();
  file = { name: f.name, data: data.slice(0) };
  await modelReady;
  showBusy(`Looking for names and details in ${f.name}…`);
  let result: AnalyzeResult;
  try { result = await call<AnalyzeResult>({ type: "analyze", name: f.name, data, location: settings.location, always: settings.always, never: settings.never }, [data]); }
  catch (e) { showStart(banner("bad", `Could not read ${f.name}: ${(e as Error).message}`)); return; }
  text = result.text; pictureCount = result.pictures;
  const scanNote = result.scanned ? banner("warn", "This PDF looks like a scan (pictures of pages with almost no readable text). The names in it cannot be read, so they cannot be found. Run it through OCR first, or expect the pictures to be replaced and nothing else.") : null;
  if (!result.findings.length && !replacingPictures()) { showStart(scanNote ?? banner("warn", `Nothing was found in ${f.name}, so there is nothing to anonymize. If you expected something, check the Places setting and your word lists, or choose a different file.`)); return; }
  groups = makeGroups(result.findings);
  ask = planReview(groups, settings.mode, settings.caution);
  askIndex = 0;
  notice = scanNote;
  if (ask.length) showGuided(); else afterReview();
}

function afterReview(): void {
  if (settings.preview) showPreview(); else void runAnonymize();
}

// ---- Guided / semi-automatic: one item at a time
function context(g: Group, wide: number): HTMLElement {
  const f = g.findings[0], a = Math.max(0, f.start - wide), b = Math.min(text.length, f.end + wide);
  const others = groups.flatMap((x) => (x === g ? [] : x.findings)).filter((o) => o.start >= a && o.end <= b);
  const mine = g.findings.filter((o) => o.start >= a && o.end <= b);
  const marks = [...others.map((o) => ({ o, cur: false })), ...mine.map((o) => ({ o, cur: true }))].sort((x, y) => x.o.start - y.o.start);
  const box = el("div", { class: "snippet", tabindex: "0", "aria-label": "Text around this item" });
  let at = a;
  if (a > 0) box.append("…");
  for (const { o, cur } of marks) {
    if (o.start < at) continue;
    box.append(text.slice(at, o.start), el("mark", { class: cur ? "cur" : "dim" }, text.slice(o.start, o.end)));
    at = o.end;
  }
  box.append(text.slice(at, b));
  if (b < text.length) box.append("…");
  return box;
}

function showGuided(): void {
  const g = ask[askIndex], n = g.findings.length;
  const sure = groupScore(g) >= 0.8 ? "confident" : "not sure";
  const hide = btn("Anonymize", () => decide(true), "primary", { id: "hide" });
  const keep = btn("Keep visible", () => decide(false), "secondary", { id: "keep" });
  const back = btn("Back", () => { if (askIndex > 0) { askIndex--; showGuided(); } });
  back.disabled = askIndex === 0;
  const editRow = el("div", { class: "add", hidden: "" });
  const editIn = el("input", { type: "text", "aria-label": "Text to hide instead" }); editIn.value = groupText(g);
  const editNote = el("p", { class: "hint", role: "status" });
  const apply = btn("Use this text", () => {
    if (editGroup(groups, g, text, editIn.value)) { showGuided(); } else editNote.textContent = "That text does not appear in the document.";
  });
  editRow.append(editIn, apply);
  const edit = btn("Edit…", () => { editRow.hidden = !editRow.hidden; if (!editRow.hidden) editIn.focus(); });
  const decide = (v: boolean) => {
    g.decision = v;
    if (askIndex + 1 >= ask.length) afterReview(); else { askIndex++; showGuided(); }
  };
  const bar = el("div", { class: "progress", role: "progressbar", "aria-valuemin": "0", "aria-valuemax": String(ask.length), "aria-valuenow": String(askIndex) }, el("i"));
  (bar.firstChild as HTMLElement).className = `w${Math.round((askIndex / ask.length) * 10)}`;
  app.replaceChildren(
    el("div", { class: "bar" }, el("strong", {}, `Item ${askIndex + 1} of ${ask.length}`), el("span", { class: "spacer" }), btn("Cancel", () => showStart(banner("warn", "Cancelled. Nothing was saved.")))),
    bar,
    el("div", { class: "card" },
      el("h2", { class: "flush quote" }, `“${groupText(g).slice(0, 120)}”`),
      el("p", {}, `Looks like: ${TYPE_LABEL[g.type] ?? g.type} (${sure}).${n > 1 ? ` It appears ${n} times; your choice applies to all of them.` : ""}`),
      el("h3", {}, "Where it appears"), context(g, 220), editRow, editNote),
    el("div", { class: "bar" }, back, edit, el("span", { class: "spacer" }), keep, hide));
  (g.decision === false ? keep : hide).focus();
}

// ---- final preview
function showPreview(): void {
  const itemsBox = el("div", { class: "items", role: "group", "aria-label": "Items found" });
  const orig = el("div", { class: "pane", tabindex: "0", "aria-label": "Original text with items highlighted" });
  const result = el("div", { class: "pane", tabindex: "0", "aria-label": "Result" });
  const count = el("span", { class: "hint", id: "count" });
  const go = btn("Save anonymized file", () => void runAnonymize(), "primary", { id: "go" });
  const sel = el("div", { class: "selbar", hidden: "", role: "group", "aria-label": "Hide selected text" });
  const selNote = el("p", { class: "hint", role: "status" });

  // After a tick, both text panes jump to the item and flash it, so the change is always in view.
  const flash = (pane: HTMLElement, node: Element | null) => {
    if (!(node instanceof HTMLElement)) return;
    pane.scrollTop = Math.max(0, node.offsetTop - pane.clientHeight / 2);
    node.classList.add("flash");
    setTimeout(() => node.classList.remove("flash"), 1400);
  };
  const reveal = (g: Group) => {
    const first = firstMark.get(g.key) ?? null;
    flash(orig, first);
    const tag = tagOf(groups, g, style());
    const hit = tag ? [...result.querySelectorAll("mark.tagged")].find((m) => m.textContent === tag) ?? null : null;
    if (hit) flash(result, hit);
    else if (first instanceof HTMLElement) result.scrollTop = Math.max(0, (first.offsetTop / Math.max(1, orig.scrollHeight)) * result.scrollHeight - result.clientHeight / 2); // kept visible: same place in the text
  };

  const firstMark = new Map<string, HTMLElement>(); // the first highlighted place of each item in the original
  const render = () => {
    firstMark.clear();
    const keepO = orig.scrollTop, keepR = result.scrollTop;
    const chosen = groups.filter((g) => g.decision).length;
    count.textContent = `${chosen} of ${groups.length} items will be hidden` + (replacingPictures() ? `, ${pictureCount} picture${pictureCount === 1 ? "" : "s"} replaced` : pictureCount ? `, ${pictureCount} picture${pictureCount === 1 ? "" : "s"} kept` : "");
    (go as HTMLButtonElement).disabled = chosen === 0 && !replacingPictures();
    orig.replaceChildren(...segments(text, groups).map((s) => {
      if (!s.group) return document.createTextNode(s.text);
      const m = el("mark", { class: s.group.decision ? "on" : "off", title: s.group.decision ? "Will be hidden. Click to keep visible." : "Stays visible. Click to hide." }, s.text);
      if (!firstMark.has(s.group.key)) firstMark.set(s.group.key, m);
      m.addEventListener("click", () => { s.group!.decision = !s.group!.decision; render(); });
      return m;
    }));
    const out = previewText(text, groups, style());
    result.replaceChildren(...out.split(/(\[[^\]\n]{1,40}\])/).map((p) => (/^\[[^\]\n]{1,40}\]$/.test(p) ? el("mark", { class: "tagged" }, p) : document.createTextNode(p))));
    for (const row of itemsBox.querySelectorAll<HTMLInputElement>("input[type=checkbox]")) { const g = groups.find((x) => x.key === row.dataset.k); if (g) row.checked = !!g.decision; }
    orig.scrollTop = keepO; result.scrollTop = keepR; // a redraw must not throw the reader back to the top
  };
  const buildItems = () => {
    itemsBox.replaceChildren(...groups.map((g, i) => {
      const id = "p" + i;
      const cb = el("input", { type: "checkbox", id, "data-k": g.key }); cb.checked = !!g.decision;
      cb.addEventListener("change", () => { g.decision = cb.checked; render(); reveal(g); });
      const never = btn("Always keep visible", () => {
        g.decision = false; const t = groupText(g);
        if (!settings.never.some((w) => w.toLowerCase() === t.toLowerCase())) { settings.never.push(t); save(); }
        selNote.textContent = `“${t}” will stay visible, also in future documents (see My word lists).`; render();
      }, "link");
      return el("div", { class: "row p" }, cb, el("span", { class: "tag" }, TYPE_LABEL[g.type] ?? g.type),
        el("label", { for: id }, el("span", { class: "txt" }, groupText(g)), el("span", { class: "count" }, g.findings.length > 1 ? ` · ${g.findings.length} places` : "")), never);
    }));
  };

  // hide text the program missed: select it in the original, or type it
  const kind = el("select", { "aria-label": "What is it?" });
  for (const [label, t] of [["Person", "PERSON"], ["Company", "ORGANIZATION"], ["Address", "ADDRESS"], ["Other", "CUSTOM"]]) kind.append(el("option", { value: t }, label));
  const always = el("input", { type: "checkbox", id: "alw" });
  const typed = el("input", { type: "text", "aria-label": "Text to hide", placeholder: "Select text in the original, or type it here" });
  const addBtn = btn("Hide this text everywhere", () => {
    const term = flat(typed.value).trim();
    if (!term) return;
    const g = markText(groups, text, term, kind.value);
    if (!g) { selNote.textContent = `“${term}” was not found in the text of this file.`; return; }
    if (always.checked && !settings.always.some((w) => w.toLowerCase() === term.toLowerCase())) { settings.always.push(term); save(); }
    selNote.textContent = `“${term}” will be hidden in ${g.findings.length} place${g.findings.length === 1 ? "" : "s"}.`;
    typed.value = ""; buildItems(); render();
  });
  sel.append(typed, kind, el("span", { class: "field" }, always, el("label", { for: "alw" }, "Also always hide it in future")), addBtn);
  sel.hidden = false;
  orig.addEventListener("mouseup", () => { const s = flat(window.getSelection()?.toString() ?? "").trim(); if (s && s.length <= 200) typed.value = s; });

  buildItems(); render();
  app.replaceChildren(
    ...(notice ? [notice] : []),
    el("h2", { class: "flush" }, file!.name),
    el("p", { class: "hint" }, "Check what will be hidden. Untick anything that should stay, or click a highlight. The saved file looks like the right-hand text."),
    el("div", { class: "bar" }, go, btn("Cancel", () => showStart(banner("warn", "Cancelled. Nothing was saved."))), el("span", { class: "spacer" }), count),
    el("div", { class: "preview" },
      el("div", {}, el("h3", {}, "Items"), itemsBox),
      el("div", {}, el("h3", {}, "Original"), orig),
      el("div", {}, el("h3", {}, "Result"), result)),
    el("div", { class: "card" }, el("h3", { class: "flush" }, "Something missed?"), sel, selNote));
}

// ---- saving
async function runAnonymize(): Promise<void> {
  const chosen = chosenFindings(groups);
  if (!chosen.length && !replacingPictures()) { showStart(banner("warn", "Nothing was selected, so nothing was saved.")); return; }
  showBusy("Hiding the selected items and checking the saved file…");
  try {
    const r = await call<AnonymizeResult>({ type: "anonymize", name: file!.name, data: file!.data.slice(0), findings: chosen, style: style(), pictures: settings.pictures });
    showDone(r, chosen);
  } catch (e) {
    const leaks = (e as any).leaks as Array<[string, string]> | undefined;
    const list = leaks ? el("ul", {}, ...leaks.slice(0, 8).map(([t, w]) => el("li", {}, `“${t}” in ${w}`))) : undefined;
    app.replaceChildren(banner("bad", leaks ? "The file was not saved: text that should be hidden could still be found in it. No file is offered, so nothing risky can be shared." : `Something went wrong: ${(e as Error).message}`, ...(list ? [list] : [])),
      el("div", { class: "bar" }, btn("Back to the list", () => { if (settings.preview) showPreview(); else showStart(); }), btn("Choose another file", () => showStart())));
  }
}

function showDone(r: AnonymizeResult, chosen: Finding[]): void {
  revokeUrl();
  const type = r.name.endsWith(".pdf") ? "application/pdf" : "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  lastUrl = URL.createObjectURL(new Blob([r.data as BlobPart], { type }));
  const kids: Node[] = [el("a", { class: "btn primary", href: lastUrl, download: r.name }, `Download ${r.name}`)];
  if (settings.saveMapping) {
    const mapName = r.name.replace(/\.[^.]+$/, "") + ".mapping.json";
    const mapUrl = URL.createObjectURL(new Blob([JSON.stringify(inverseMapping(chosen, style()), null, 1)], { type: "application/json" }));
    kids.push(el("a", { class: "btn secondary", href: mapUrl, download: mapName }, "Download mapping file (contains the hidden text)"));
  }
  // Phones: some browsers drop in-page downloads silently. The share sheet ("Save to Files", Drive, email) always works where it exists.
  const shareable = new File([r.data as BlobPart], r.name, { type });
  let canShare = false;
  try { canShare = typeof navigator.canShare === "function" && navigator.canShare({ files: [shareable] }); } catch { /* not supported */ }
  if (canShare) {
    const share = btn("", () => { navigator.share({ files: [shareable], title: r.name }).catch(() => { /* cancelled */ }); }, "secondary icon", { id: "share", "aria-label": "Share or save", title: "Share or save" });
    share.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4"/></svg>';
    kids.push(share);
  }
  kids.push(btn("Choose another file", () => showStart()));
  app.replaceChildren(
    banner("ok", `Done. ${r.replacements} place${r.replacements === 1 ? "" : "s"} hidden, ${r.placeholders} different tag${r.placeholders === 1 ? "" : "s"}${r.pictures ? `, ${r.pictures} picture${r.pictures === 1 ? "" : "s"} replaced` : ""}. The saved file was re-read and no hidden text was found in it.`),
    ...(r.renamed ? [banner("warn", "The original file name contained hidden text, so the name of the copy was changed too.")] : []),
    el("div", { class: "bar" }, ...kids),
    el("p", { class: "hint" }, "Nothing left this device. Close this page to forget the file."),
    el("p", { class: "hint" }, canShare ? "On a phone the download goes to your Downloads folder. If you cannot find it, tap the share icon and choose Files or Drive." : "The file goes to your browser's Downloads folder."));
}

startModel();
showStart();
initPwa(modelReady!);
void modelOk;
