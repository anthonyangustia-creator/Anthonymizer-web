import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
const server = spawn("npx", ["vite", "preview", "--port", "4173", "--strictPort"], { stdio: "ignore" });
await new Promise((r) => setTimeout(r, 3500));
const b = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });
let bad = 0;
for (const w of [320, 360, 390, 430]) {
  const p = await b.newPage({ viewport: { width: w, height: 800 }, deviceScaleFactor: 2 });
  await p.goto("http://localhost:4173/");
  await p.check("#mode-semi", { force: true });
  await p.click("summary:has-text('Tag wording')"); await p.click("summary:has-text('My word lists')");
  const r = await p.evaluate(() => ({ doc: document.documentElement.scrollWidth, win: innerWidth,
    wide: [...document.querySelectorAll("#app *")].filter((e) => e.getBoundingClientRect().right > innerWidth + 1).map((e) => e.tagName + "#" + e.id).slice(0, 6) }));
  console.log(w, JSON.stringify(r)); if (r.doc > r.win || r.wide.length) bad++;
  if (w === 360) await p.screenshot({ path: "/home/claude/work/shot_mobile.png", fullPage: false });
  await p.close();
}
await b.close(); server.kill(); process.exit(bad ? 1 : 0);
