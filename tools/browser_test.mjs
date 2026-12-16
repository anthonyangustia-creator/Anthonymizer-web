// Drive the built page in real Chrome: upload a file, anonymize, download, and report any request that is not to our own server.
import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const files = process.argv.slice(2);
const server = spawn("npx", ["vite", "preview", "--port", "4173", "--strictPort"], { stdio: "ignore" });
await new Promise((r) => setTimeout(r, 4000));
const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });
const page = await browser.newPage({ acceptDownloads: true });
const outside = [], errors = [];
page.on("request", (r) => { if (!r.url().startsWith("http://localhost:4173") && !r.url().startsWith("blob:") && !r.url().startsWith("data:")) outside.push(r.url()); });
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 200)); });
page.on("pageerror", (e) => errors.push("pageerror: " + String(e).slice(0, 200)));
await page.goto("http://localhost:4173/");
await page.waitForFunction(() => document.getElementById("model-status").textContent.startsWith("Ready") || document.getElementById("model-status").textContent.includes("could not"), null, { timeout: 120000 });
console.log("status:", await page.textContent("#model-status"));
for (const f of files) {
  await page.setInputFiles('input[type=file]', f);
  await page.waitForSelector("#go", { timeout: 120000 });
  const n = await page.textContent("#count");
  console.log(f.split("/").pop(), "->", n, "|", (await page.$$eval(".row", (r) => r.length)), "rows");
  await page.screenshot({ path: `/home/claude/work/shot_review_${f.split("/").pop()}.png`, fullPage: true });
  await page.click("#go");
  await page.waitForSelector(".banner", { timeout: 120000 });
  console.log("  result:", (await page.textContent(".banner")).slice(0, 160));
  const dl = await page.$("a.btn[download]");
  if (dl) { const [d] = await Promise.all([page.waitForEvent("download"), dl.click()]); const p = `/home/claude/work/dl_${d.suggestedFilename()}`; await d.saveAs(p); console.log("  saved", p); }
  await page.screenshot({ path: `/home/claude/work/shot_done_${f.split("/").pop()}.png` });
  await page.goto("http://localhost:4173/");
  await page.waitForSelector(".drop");
}
console.log("requests outside this server:", outside, "\nconsole errors:", errors);
await browser.close(); server.kill();
