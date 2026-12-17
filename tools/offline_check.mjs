// Offline mode check in real Chrome: first visit online, then the network is switched off and the app must still open and anonymize a PDF.
import { chromium } from "playwright-core";
import { spawn, execFileSync } from "node:child_process";

const PDF = "/home/claude/anthonymizer/tests/fixtures/resume_libreoffice.pdf";
const server = spawn("node", ["tools/static_server.mjs", "4174"], { stdio: "ignore" });
await new Promise((r) => setTimeout(r, 1500));
const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });
const ctx = await browser.newContext({ acceptDownloads: true, viewport: { width: 1000, height: 800 } });
const page = await ctx.newPage();
const errors = [], outside = [];
page.on("request", (r) => { if (!/^(http:\/\/localhost:4174|blob:|data:)/.test(r.url())) outside.push(r.url()); });
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 200)); });
page.on("requestfailed", (r) => console.log("REQFAIL", r.url(), r.failure()?.errorText));
let failed = 0;
const check = (n, ok, d = "") => { console.log(ok ? "PASS" : "FAIL", n, d); if (!ok) failed++; };

await page.goto("http://localhost:4174/");
await page.waitForFunction(() => document.getElementById("model-status").textContent.startsWith("Ready"), null, { timeout: 120000 });
await page.waitForFunction(() => !document.getElementById("offline").hidden, null, { timeout: 60000 });
check("online: 'Ready to work offline' shown", (await page.textContent("#offline")).includes("Ready to work offline"));
const links = await page.$$eval("link[rel=manifest],link[rel=apple-touch-icon]", (l) => l.length);
check("manifest and icon linked", links === 2);
const man = await page.evaluate(() => fetch("/manifest.webmanifest").then((r) => r.json()));
check("manifest valid", man.display === "standalone" && man.icons.length === 3);
// reload once so the page is controlled by the worker, then go offline
await page.reload();
await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
await ctx.setOffline(true);
await page.reload();
await page.waitForFunction(() => document.getElementById("model-status").textContent.startsWith("Ready"), null, { timeout: 120000 });
check("offline: app opens and the model loads from the device", true);
await page.waitForFunction(() => document.getElementById("offline").textContent.includes("offline. The app still works"));
check("offline: status line says so", true);
await page.check("#mode-auto", { force: true });
await page.setInputFiles("input[type=file]", PDF);
await page.waitForSelector("#go");
await page.click("#go");
await page.waitForSelector(".banner.ok");
const dl = await page.waitForSelector("a.btn[download]");
const [d] = await Promise.all([page.waitForEvent("download"), dl.click()]);
const p = "/home/claude/work/offline_out.pdf"; await d.saveAs(p);
const out = execFileSync("pdftotext", [p, "-"]).toString();
check("offline: anonymized PDF saved, name hidden", !out.includes("Whitfield") && out.length > 200);
check("no requests outside this server", outside.length === 0, JSON.stringify(outside));
check("no console errors", errors.length === 0, JSON.stringify(errors));
await browser.close(); server.kill();
console.log(failed ? "FAILED" : "all passed");
process.exit(failed ? 1 : 0);
