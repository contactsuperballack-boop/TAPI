// Bundles the UI to web/dist (served by TAPI at /app). Run: npm run build
// - code-split: views load on demand, so the sign-in and landing pages ship a small first bundle
// - hashed file names: assets can be cached for a year; index.html is never cached (see src/app.js)
// - public/* (logo, icons) is copied into dist, so it is served from /app/
import { build } from "esbuild";
import { mkdirSync, rmSync, readFileSync, writeFileSync, readdirSync, copyFileSync } from "node:fs";
rmSync("dist", { recursive: true, force: true });
mkdirSync("dist", { recursive: true });
const js = await build({
  entryPoints: { app: "src/main.jsx" }, bundle: true, minify: true, sourcemap: false, splitting: true, format: "esm",
  outdir: "dist", entryNames: "[name]-[hash]", chunkNames: "chunks/[name]-[hash]", metafile: true,
  jsx: "automatic", target: ["es2020"], define: { "process.env.NODE_ENV": '"production"' }, loader: { ".css": "css" },
});
const css = await build({ entryPoints: { app: "src/styles.css" }, bundle: true, minify: true, outdir: "dist", entryNames: "[name]-[hash]", metafile: true });
const entry = (meta, ext) => Object.keys(meta.outputs).map((p) => p.replace(/^dist\//, "")).find((p) => p.startsWith("app-") && p.endsWith(ext));
let html = readFileSync("public/index.html", "utf8");
html = html.replace(/<link rel="stylesheet" href="app\.css"\s*\/?>/, `<link rel="stylesheet" href="${entry(css.metafile, ".css")}" />`)
           .replace(/<script src="app\.js"><\/script>/, `<script type="module" src="${entry(js.metafile, ".js")}"></script>`);
writeFileSync("dist/index.html", html);
for (const f of readdirSync("public")) if (f !== "index.html") copyFileSync(`public/${f}`, `dist/${f}`);
console.log("built web/dist");
