// Copy the built server and Next.js standalone UI into .resources/ for electron-builder.
import { cpSync, rmSync, mkdirSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const desktop = path.resolve(here, "..");
const apps = path.resolve(desktop, "..");
const out = path.join(desktop, ".resources");

const serverDist = path.join(apps, "server", "dist");
const uiStandalone = path.join(apps, "ui", ".next", "standalone");
for (const p of [serverDist, uiStandalone]) {
  if (!existsSync(p)) throw new Error(`Missing build output: ${p}. Run \`pnpm build\` at the repo root first.`);
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(serverDist, path.join(out, "server"), { recursive: true });
cpSync(uiStandalone, path.join(out, "ui"), { recursive: true, dereference: true });
cpSync(path.join(apps, "ui", ".next", "static"), path.join(out, "ui", "apps", "ui", ".next", "static"), { recursive: true });
if (existsSync(path.join(apps, "ui", "public"))) {
  cpSync(path.join(apps, "ui", "public"), path.join(out, "ui", "apps", "ui", "public"), { recursive: true });
}
console.log(`Resources ready in ${out}`);
