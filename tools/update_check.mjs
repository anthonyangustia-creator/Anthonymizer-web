// Update flow check: open version A, build a changed version B, reload: the notice must appear, and clicking it must switch to B.
import { chromium } from "playwright-core";
import { spawn, execSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const html = readFileSync("index.html", "utf8");
const server = spawn("npx", ["vite", "preview", "--port", "4175", "--strictPort"], { stdio: "ignore" });
await new Promise((r) => setTimeout(r, 9000));
const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });
const page = await (await browser.newContext()).newPage();
let failed = 0;
const check = (n, ok, d = "") => { console.log(ok ? "PASS" : "FAIL", n, d); if (!ok) failed++; };
try {
  await page.goto("http://localhost:4175/");
  await page.waitForFunction(() => document.getElementById("offline") && !document.getElementById("offline").hidden, null, { timeout: 120000 });
  await page.reload();
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  check("version A open, banner hidden", await page.$eval("#update", (e) => e.hidden));
  writeFileSync("index.html", html.replace("<title>Anthonymizer:", "<title>Anthonymizer VERSION B:"));
  execSync("npx vite build", { stdio: "ignore" });
  await page.reload();
  await page.waitForFunction(() => !document.getElementById("update").hidden, null, { timeout: 30000 });
  check("new version: notice shown, still on A", !(await page.title()).includes("VERSION B"));
  await page.click("#update-btn");
  await page.waitForFunction(() => document.title.includes("VERSION B"), null, { timeout: 30000 });
  check("after click: page reloaded into version B", true);
} finally {
  writeFileSync("index.html", html);
  execSync("npx vite build", { stdio: "ignore" });
  await browser.close(); server.kill();
}
console.log(failed ? "FAILED" : "all passed");
process.exit(failed ? 1 : 0);
