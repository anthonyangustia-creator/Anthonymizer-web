// Drive the built page in real Chrome through the three review modes. usage: node tools/browser_test.mjs
import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import { execFileSync } from "node:child_process";

const PDF = "/home/claude/anthonymizer/tests/fixtures/resume_libreoffice.pdf";
const DOCX = "/home/claude/work/docx/leaky.docx";
const server = spawn("npx", ["vite", "preview", "--port", "4173", "--strictPort"], { stdio: "ignore" });
await new Promise((r) => setTimeout(r, 4000));
const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });
const page = await browser.newPage({ acceptDownloads: true, viewport: { width: 1280, height: 900 } });
const outside = [], errors = [];
let failed = 0;
page.on("request", (r) => { if (!/^(http:\/\/localhost:4173|blob:|data:)/.test(r.url())) outside.push(r.url()); });
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 200)); });
page.on("pageerror", (e) => errors.push("pageerror: " + String(e).slice(0, 200)));
const check = (name, ok, detail = "") => { console.log(ok ? "PASS" : "FAIL", name, detail); if (!ok) failed++; };

await page.goto("http://localhost:4173/");
await page.waitForFunction(() => document.getElementById("model-status").textContent.startsWith("Ready"), null, { timeout: 120000 });

async function fresh(mode, opts = {}) {
  await page.goto("http://localhost:4173/");
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.waitForFunction(() => document.getElementById("model-status").textContent.startsWith("Ready"), null, { timeout: 120000 });
  await page.check(`#mode-${mode}`, { force: true });
  if (opts.caution) await page.selectOption("#caution", opts.caution);
  if (opts.preview === false) await page.uncheck("#preview");
  if (opts.words) { await page.click("summary:has-text('My word lists')"); await page.fill("#wl-never", opts.words); }
}
async function download() {
  const dl = await page.waitForSelector("a.btn[download]");
  const [d] = await Promise.all([page.waitForEvent("download"), dl.click()]);
  const p = `/home/claude/work/dl_${d.suggestedFilename()}`; await d.saveAs(p); return p;
}
const pdfText = (p) => execFileSync("pdftotext", [p, "-"]).toString();

// 1. fully automatic, with preview
await fresh("auto");
await page.setInputFiles("input[type=file]", PDF);
await page.waitForSelector("#go");
check("auto: preview shown", true, await page.textContent("#count"));
const resultPane = await page.$$eval(".pane", (p) => p[1].textContent);
check("auto: result pane shows tags", resultPane.includes("[NAME_1]") && !resultPane.includes("Daniel Whitfield"));
check("auto: ordinary dates stay visible, date of birth hidden", resultPane.includes("March 3, 2021") && resultPane.includes("[DOB_1]"));
await page.screenshot({ path: "/home/claude/work/shot_preview.png", fullPage: true });
// mark missed text: Chicago
await page.fill("input[aria-label='Text to hide']", "Chicago");
await page.selectOption("select[aria-label='What is it?']", "ADDRESS");
await page.click("text=Hide this text everywhere");
check("auto: marking text works", (await page.$$eval(".pane", (p) => p[1].textContent)).includes("[ADDRESS_"));
// untick one item: Apple Inc stays visible
await page.uncheck("label:has-text('Apple Inc') >> xpath=preceding-sibling::input");
check("auto: unticking keeps text visible", (await page.$$eval(".pane", (p) => p[1].textContent)).includes("Apple Inc"));
await page.click("#go");
await page.waitForSelector(".banner.ok");
let out = pdfText(await download());
check("auto: saved PDF hides name, keeps unticked company, hides marked city", !out.includes("Whitfield") && out.includes("Apple") && !out.includes("Chicago"));

// 2. guided: ask about every item; keep one visible, hide the rest
await fresh("guided", { preview: false });
await page.setInputFiles("input[type=file]", PDF);
await page.waitForSelector("#hide");
check("guided: first item shown", (await page.textContent("h2.quote")).includes("Daniel Whitfield"), await page.textContent("h2.quote"));
await page.screenshot({ path: "/home/claude/work/shot_guided.png" });
let n = 0, kept = "";
while (await page.$("#hide")) {
  const q = await page.textContent("h2.quote");
  if (q.includes("Jordan Lee")) { kept = q; await page.click("#keep"); } else await page.click("#hide");
  n++; if (n > 40) break;
}
await page.waitForSelector(".banner.ok", { timeout: 60000 });
out = pdfText(await download());
check("guided: walked through every item", n >= 13, `${n} items`);
check("guided: kept item stays, others hidden", out.includes("Jordan Lee") && !out.includes("Whitfield") && !out.includes("536-90-4421"));

// 3. semi-automatic balanced: only uncertain items asked
await fresh("semi", { caution: "balanced", preview: false });
await page.setInputFiles("input[type=file]", PDF);
await page.waitForSelector("#hide, .banner.ok");
const asked = [];
while (await page.$("#hide")) { asked.push((await page.textContent("h2.quote")).slice(0, 40)); await page.click("#hide"); }
await page.waitForSelector(".banner.ok", { timeout: 60000 });
check("semi balanced: asks a few, not everything", asked.length > 0 && asked.length < 13, JSON.stringify(asked));
out = pdfText(await download());
check("semi: confident items hidden without asking", !out.includes("Whitfield") && !out.includes("536-90-4421"));
await fresh("semi", { caution: "cautious", preview: false });
await page.setInputFiles("input[type=file]", PDF);
await page.waitForSelector("#hide, .banner.ok");
let askedCautious = 0; while (await page.$("#hide")) { askedCautious++; await page.click("#hide"); }
check("semi cautious asks more than balanced", askedCautious > asked.length, `${askedCautious} vs ${asked.length}`);

// 4. fully automatic without preview, on the Word file, with a never-list word and custom tag wording
await fresh("auto", { preview: false, words: "Priya Natarajan" });
await page.click("summary:has-text('Tag wording')");
await page.fill("#lab-PERSON", "Candidate");
await page.setInputFiles("input[type=file]", DOCX);
await page.waitForSelector(".banner.ok", { timeout: 60000 });
const docxPath = await download();
const xml = execFileSync("unzip", ["-p", docxPath, "word/document.xml"]).toString();
check("word, no preview: custom tag wording used", xml.includes("[Candidate_1]"), "");
check("word: never-list word left visible", xml.includes("Priya Natarajan"));

// 5. pictures: replaced by default, kept when the setting is off, scan warning
await fresh("auto", { preview: false });
await page.setInputFiles("input[type=file]", "/home/claude/work/pics/pics.pdf");
await page.waitForSelector(".banner.ok", { timeout: 60000 });
check("pictures: done banner mentions pictures", (await page.textContent(".banner.ok")).includes("2 pictures replaced"));
const picPdf = await download();
check("pictures: no image left in saved PDF", execFileSync("pdfimages", ["-list", picPdf]).toString().trim().split("\n").length <= 2);
await fresh("auto", { preview: false });
await page.setInputFiles("input[type=file]", "/home/claude/work/pics/pics.docx");
await page.waitForSelector(".banner.ok", { timeout: 60000 });
check("pictures: Word done banner", (await page.textContent(".banner.ok")).includes("3 pictures replaced"));
await fresh("auto", { preview: false });
await page.uncheck("#pics");
await page.setInputFiles("input[type=file]", "/home/claude/work/pics/pics.pdf");
await page.waitForSelector(".banner.ok", { timeout: 60000 });
check("pictures off: nothing replaced", !(await page.textContent(".banner.ok")).includes("picture"));

console.log("requests outside this server:", outside, "\nconsole errors:", errors);
console.log(failed ? `${failed} FAILED` : "all passed");
await browser.close(); server.kill();
process.exit(failed || outside.length || errors.length ? 1 : 0);
