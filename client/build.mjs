// Ishlatish:  node client/build.mjs          (bir marta yig'ish)
//             node client/build.mjs --watch  (o'zgarishda avtomatik)
import { build, context } from "esbuild";
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "public");
mkdirSync(out, { recursive: true });
const opts = {
  entryPoints: [join(root, "client/src/main.jsx")], outfile: join(out, "app.js"), bundle: true, minify: true,
  format: "iife", target: "es2019", jsx: "automatic", sourcemap: false, legalComments: "none",
  define: { "process.env.NODE_ENV": '"production"' }, loader: { ".js": "jsx" }, logLevel: "info",
};
copyFileSync(join(root, "client/index.html"), join(out, "index.html"));
if (process.argv.includes("--watch")) { const c = await context(opts); await c.watch(); console.log("kuzatilmoqda..."); }
else await build(opts);
