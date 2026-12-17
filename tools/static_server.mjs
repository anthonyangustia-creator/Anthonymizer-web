// Tiny static server for tests that behaves like the real host: /index.html redirects to / (as Cloudflare does).
import { createServer } from "node:http";
import { readFileSync, existsSync, statSync } from "node:fs";
import { join, extname } from "node:path";
const port = Number(process.argv[2] || 4176), root = "dist";
const types = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".wasm": "application/wasm", ".png": "image/png", ".webmanifest": "application/manifest+json", ".bin": "application/octet-stream" };
createServer((req, res) => {
  let path = decodeURIComponent(new URL(req.url, "http://x").pathname);
  if (path === "/index.html") { res.writeHead(307, { location: "/" }); return res.end(); }
  if (path === "/") path = "/index.html";
  const f = join(root, path);
  if (!f.startsWith(root) || !existsSync(f) || statSync(f).isDirectory()) { res.writeHead(404); return res.end("not found"); }
  res.writeHead(200, { "content-type": types[extname(f)] || "application/octet-stream", "cache-control": "no-cache" });
  res.end(readFileSync(f));
}).listen(port);
