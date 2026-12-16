// Pretends to be a phone browser with the share sheet, and checks the Share or save button hands over the real file.
import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
const server = spawn("npx", ["vite", "preview", "--port", "4173", "--strictPort"], { stdio: "ignore" });
await new Promise((r) => setTimeout(r, 3500));
const b = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });
const p = await b.newPage({ viewport: { width: 390, height: 800 } });
await p.addInitScript(() => {
  navigator.canShare = (d) => !!(d && d.files && d.files.length);
  navigator.share = async (d) => { window.__shared = { name: d.files[0].name, size: d.files[0].size, type: d.files[0].type }; };
});
await p.goto("http://localhost:4173/");
await p.waitForFunction(() => document.getElementById("model-status").textContent.startsWith("Ready"), null, { timeout: 120000 });
await p.uncheck("#preview");
await p.setInputFiles("input[type=file]", "/home/claude/work/pics/pics.pdf");
await p.waitForSelector(".banner.ok", { timeout: 60000 });
await p.click("#share");
const shared = await p.evaluate(() => window.__shared);
console.log(JSON.stringify(shared));
const ok = shared && shared.size > 1000 && shared.type === "application/pdf" && shared.name.endsWith(".pdf");
console.log(ok ? "PASS" : "FAIL");
await b.close(); server.kill(); process.exit(ok ? 0 : 1);
