import { app, dialog, shell, type BrowserWindow } from "electron";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

/** Where installers are published: a GitHub Release per vX.Y.Z tag. */
const LATEST_RELEASE_API = "https://api.github.com/repos/klrab3490/unify-ops/releases/latest";

interface Release {
  version: string;
  url: string;
}

const skippedPath = () => path.join(app.getPath("userData"), "update.json");

function skippedVersion(): string | null {
  try {
    return existsSync(skippedPath()) ? (JSON.parse(readFileSync(skippedPath(), "utf8")).skipped ?? null) : null;
  } catch {
    return null;
  }
}

/** Compares X.Y.Z versions; pre-release suffixes are ignored. */
export function isNewer(candidate: string, current: string): boolean {
  const parts = (v: string) => v.replace(/^v/, "").split(/[-+]/)[0].split(".").map((n) => Number(n) || 0);
  const a = parts(candidate);
  const b = parts(current);
  for (let i = 0; i < 3; i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return false;
}

async function latestRelease(): Promise<Release | null> {
  const res = await fetch(LATEST_RELEASE_API, {
    headers: { Accept: "application/vnd.github+json", "User-Agent": "Unify-Ops-Desktop" },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) return null;
  const body = (await res.json()) as { tag_name?: string; html_url?: string; draft?: boolean; prerelease?: boolean };
  if (!body.tag_name || !body.html_url || body.draft || body.prerelease) return null;
  return { version: body.tag_name.replace(/^v/, ""), url: body.html_url };
}

/**
 * Asks GitHub once per launch whether a newer release is out and, if so, offers to open
 * its download page. Never blocks startup; any failure (offline, rate limit) is silent.
 */
export async function checkForUpdates(win: BrowserWindow): Promise<void> {
  if (process.env.UNIFY_SMOKE_TEST || process.env.UNIFY_DISABLE_UPDATE_CHECK) return;
  let release: Release | null;
  try {
    release = await latestRelease();
  } catch {
    return;
  }
  const current = app.getVersion();
  if (!release || !isNewer(release.version, current) || skippedVersion() === release.version) return;
  if (win.isDestroyed()) return;

  const { response } = await dialog.showMessageBox(win, {
    type: "info",
    title: "Update available",
    message: `Unify Ops ${release.version} is available`,
    detail: `You have ${current}. Download the new installer from the release page and run it to update. Your settings and data are kept.`,
    buttons: ["Download", "Later", "Skip this version"],
    defaultId: 0,
    cancelId: 1,
  });
  if (response === 0) void shell.openExternal(release.url);
  if (response === 2) writeFileSync(skippedPath(), JSON.stringify({ skipped: release.version }, null, 2));
}
