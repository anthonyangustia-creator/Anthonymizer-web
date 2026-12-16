import { defineConfig, loadEnv, type Plugin } from "vite";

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
        "img-src 'self' data: blob:", `connect-src 'self' ${model}`.trim(), "font-src 'self'", "base-uri 'none'", "form-action 'none'", "object-src 'none'",
      ].join("; ");
      return html.replace("<!--csp-->", `<meta http-equiv="Content-Security-Policy" content="${policy}">`);
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "VITE_");
  return {
    plugins: [csp(env.VITE_MODEL_BASE ?? "/models/")],
    build: { target: "esnext", outDir: "dist", sourcemap: false },
    worker: { format: "es" },
    optimizeDeps: { exclude: ["mupdf"], rolldownOptions: { transform: { target: "esnext" } } },
    server: { port: 5173 },
  };
});
