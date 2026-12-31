// Starts the app electron-builder just packaged (release/*-unpacked or release/mac*/…app) in smoke
// mode: it boots its data server and UI server like an installed copy would, reports, and quits.
// Fails when either service doesn't start, e.g. files missing from the package.
// Usage: node scripts/smoke-packaged.mjs   (on Linux, run it under xvfb-run)
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const release = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "release");
const dirs = existsSync(release) ? readdirSync(release) : [];

function packaged() {
  if (process.platform === "win32") {
    const d = dirs.find((x) => /^win.*unpacked$/.test(x));
    return d && { exe: path.join(release, d, "unify-ops.exe"), resources: path.join(release, d, "resources") };
  }
  if (process.platform === "darwin") {
    // Prefer the build for this machine's architecture.
    const arch = process.arch === "arm64" ? "mac-arm64" : "mac";
    for (const d of [arch, ...dirs.filter((x) => x.startsWith("mac"))]) {
      const app = path.join(release, d, "unify-ops.app");
      if (existsSync(app)) return { exe: path.join(app, "Contents", "MacOS", "unify-ops"), resources: path.join(app, "Contents", "Resources") };
    }
    return null;
  }
  const d = dirs.find((x) => /^linux.*unpacked$/.test(x));
  return d && { exe: path.join(release, d, "unify-ops"), resources: path.join(release, d, "resources") };
}

const found = packaged();
if (!found || !existsSync(found.exe)) {
  console.error(`No packaged app in ${release} (found: ${dirs.join(", ") || "nothing"}).`);
  process.exit(1);
}

// The files the bundled services need, checked first for a clearer message than a crash.
const required = ["server/server.mjs", "ui/apps/ui/server.js", "ui/node_modules/next/package.json"];
const missing = required.filter((f) => !existsSync(path.join(found.resources, f)));
if (missing.length) {
  console.error(`The package is missing: ${missing.join(", ")}`);
  process.exit(1);
}

const home = mkdtempSync(path.join(tmpdir(), "unify-smoke-"));
writeFileSync(path.join(home, "settings.json"), JSON.stringify({ mode: "standalone" }));
const resultFile = path.join(home, "smoke.txt");
const args = process.platform === "linux" ? ["--no-sandbox"] : [];
console.log(`Starting ${found.exe}`);
const child = spawn(found.exe, args, {
  env: { ...process.env, UNIFY_SMOKE_TEST: "1", UNIFY_SMOKE_FILE: resultFile, UNIFY_USER_DATA_DIR: home, UNIFY_DISABLE_UPDATE_CHECK: "1" },
  stdio: "inherit",
});

const deadline = Date.now() + 120_000;
const result = await new Promise((resolve) => {
  const timer = setInterval(() => {
    const text = existsSync(resultFile) ? readFileSync(resultFile, "utf8").trim() : "";
    if (text) {
      clearInterval(timer);
      resolve(text);
    } else if (Date.now() > deadline) {
      clearInterval(timer);
      resolve("SMOKE_FAIL timed out after 120 s");
    }
  }, 500);
  child.on("exit", (code) => {
    setTimeout(() => {
      clearInterval(timer);
      resolve(existsSync(resultFile) ? readFileSync(resultFile, "utf8").trim() : `SMOKE_FAIL the app exited (code ${code}) without a result`);
    }, 1000);
  });
});
child.kill();

console.log(result);
if (!result.startsWith("SMOKE_OK")) {
  const log = path.join(home, "logs", "services.log");
  if (existsSync(log)) console.log(`--- services.log ---\n${readFileSync(log, "utf8").split("\n").slice(-60).join("\n")}`);
  process.exit(1);
}
process.exit(0);
