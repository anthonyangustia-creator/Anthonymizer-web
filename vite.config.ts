import { defineConfig, loadEnv, type Plugin } from "vite";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** A strict Content-Security-Policy for the built page: it can only talk to its own address (and the model host, if that is elsewhere),
 *  so a document cannot be sent anywhere even by a bug. Added at build time only, because the dev server injects inline scripts. */
function csp(modelBase: string): Plugin {
  return {
    name: "anonymizer-csp",
    apply: "build",
    transformIndexHtml(html) {
      let model = "";
      try { model = new URL(modelBase).origin; } catch { /* relative path: same origin */ }
      const policy = [
        "default-src 'none'", "script-src 'self' 'wasm-unsafe-eval'", "worker-src 'self' blob:", "style-src 'self'",
        "img-src 'self' data: blob:", "manifest-src 'self'", `connect-src 'self' ${model}`.trim(), "font-src 'self'", "base-uri 'none'", "form-action 'none'", "object-src 'none'",
      ].join("; ");
      return html.replace("<!--csp-->", `<meta http-equiv="Content-Security-Policy" content="${policy}">`);
    },
  };
}

/** Writes dist/sw.js: the list of built files and a version made from their contents, so a changed build is a new cache. */
function serviceWorker(): Plugin {
  const walk = (dir: string, base = ""): string[] => readdirSync(dir).flatMap((n) => {
    const rel = base + "/" + n;
    return statSync(join(dir, n)).isDirectory() ? walk(join(dir, n), rel) : [rel];
  });
  return {
    name: "anonymizer-sw",
    apply: "build",
    closeBundle() {
      const out = "dist";
      const files = walk(out).filter((f) => !f.startsWith("/models/") && f !== "/sw.js" && f !== "/_headers" && f !== "/index.html").sort();
      const h = createHash("sha256");
      for (const f of files) h.update(f).update(readFileSync(join(out, f)));
      const list = ["/", ...files];
      const src = readFileSync("src/sw.template.js", "utf8").replace("__VERSION__", h.digest("hex").slice(0, 12)).replace("__FILES__", JSON.stringify(list));
      writeFileSync(join(out, "sw.js"), src);
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "VITE_");
  return {
    plugins: [csp(env.VITE_MODEL_BASE ?? "/models/"), serviceWorker()],
    build: { target: "esnext", outDir: "dist", sourcemap: false },
    worker: { format: "es" },
    optimizeDeps: { exclude: ["mupdf"], rolldownOptions: { transform: { target: "esnext" } } },
    server: { port: 5173 },
  };
});
