// Bundles the server into one file, dist/server.mjs.
import { createRequire } from "node:module";
import path from "node:path";
import { build } from "esbuild";

const require = createRequire(import.meta.url);
const { version } = require("../package.json");
// pdfkit's regular builds read font files from disk at runtime; its self-contained build embeds them.
const pdfkitStandalone = path.join(path.dirname(require.resolve("pdfkit")), "pdfkit.standalone.js");

await build({
  entryPoints: ["src/main.ts"],
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  outfile: "dist/server.mjs",
  alias: { pdfkit: pdfkitStandalone },
  // /api/health reports the release this server was built from.
  define: { __UNIFY_VERSION__: JSON.stringify(version) },
  // CommonJS globals some bundled packages expect (pdfkit's self-contained build reads __filename).
  banner: {
    js: "import{createRequire}from'module';import{fileURLToPath as __unifyPath}from'url';const require=createRequire(import.meta.url);const __filename=__unifyPath(import.meta.url);const __dirname=__unifyPath(new URL('.',import.meta.url));",
  },
  logLevel: "info",
});
