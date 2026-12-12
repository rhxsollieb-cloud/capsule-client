import { build } from "esbuild";
import { createHash } from "node:crypto";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
await mkdir(new URL("../web/vendor/", import.meta.url), { recursive: true });
await build({
  absWorkingDir: root,
  entryPoints: ["browser/markdown.mjs", "browser/grid.mjs"],
  outdir: "web/vendor",
  outExtension: { ".js": ".mjs" },
  bundle: true,
  format: "esm",
  platform: "browser",
  target: ["es2022"],
  minify: true,
  legalComments: "eof",
});
await copyFile(
  new URL("../node_modules/tabulator-tables/dist/css/tabulator.min.css", import.meta.url),
  new URL("../web/vendor/grid.css", import.meta.url),
);
const diagramBundle = await build({
  absWorkingDir: root,
  entryPoints: ["browser/mermaid-frame.mjs"],
  write: false,
  bundle: true,
  format: "iife",
  platform: "browser",
  target: ["es2022"],
  minify: true,
  legalComments: "eof",
});
const script = diagramBundle.outputFiles[0].text;
const hash = createHash("sha256").update(script).digest("base64");
const policy = `default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'`;
await writeFile(new URL("../web/vendor/mermaid-frame.html", import.meta.url), `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}">
<title>Mermaid 图表</title><style>body { margin: 0; font: 16px sans-serif; }</style>
<body><main></main><script>${script}</script></body></html>`);
