import { app, BrowserWindow, dialog, shell, type MessageBoxOptions } from "electron";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { notesToPlainText } from "./notes";

export const REPO_URL = "https://github.com/klrab3490/unify-ops";
export const RELEASES_PAGE = `${REPO_URL}/releases`;
/** Where installers are published: a GitHub Release per vX.Y.Z tag. */
const LATEST_RELEASE_API = "https://api.github.com/repos/klrab3490/unify-ops/releases/latest";

interface Release {
  version: string;
  url: string;
  /** Plain-text release notes for a dialog; "" when the release has none. */
  notes: string;
}

export type UpdateStatus =
  | ({ status: "available"; currentVersion: string } & Release)
  | { status: "current"; currentVersion: string }
  | { status: "error"; currentVersion: string; message: string };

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
  if (res.status === 404) return null; // no published release yet
  if (res.status === 403 || res.status === 429) throw new Error("GitHub is limiting requests right now. Try again in a while.");
  if (!res.ok) throw new Error(`GitHub answered ${res.status}.`);
  const body = (await res.json()) as { tag_name?: string; html_url?: string; body?: string; draft?: boolean; prerelease?: boolean };
  if (!body.tag_name || body.draft || body.prerelease) return null;
  // Only ever open this repo's release pages.
  const url = body.html_url?.startsWith(`${RELEASES_PAGE}/`) ? body.html_url : `${RELEASES_PAGE}/latest`;
  return { version: body.tag_name.replace(/^v/, ""), url, notes: notesToPlainText(body.body) };
}

/** Asks GitHub for the latest release and compares it with the running version. */
export async function fetchUpdateStatus(): Promise<UpdateStatus> {
  const currentVersion = app.getVersion();
  try {
    const release = await latestRelease();
    if (release && isNewer(release.version, currentVersion)) return { status: "available", currentVersion, ...release };
    return { status: "current", currentVersion };
  } catch (err) {
    const message =
      err instanceof Error && err.name !== "TimeoutError" && !(err instanceof TypeError)
        ? err.message
        : "Couldn't reach GitHub. Check your internet connection.";
    return { status: "error", currentVersion, message };
  }
}

function availableDetail(u: Extract<UpdateStatus, { status: "available" }>): string {
  return (
    (u.notes ? `What's new:\n\n${u.notes}\n\n` : "") +
    `You have ${u.currentVersion}. Download the new installer from the release page and run it to update. Your settings and data are kept.`
  );
}

let checking = false;

/** Menu item: checks now and always says what it found, including "up to date" and errors. */
export async function checkForUpdatesInteractive(): Promise<void> {
  if (checking) return;
  checking = true;
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  const show = (options: MessageBoxOptions) => (win ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options));
  try {
    const u = await fetchUpdateStatus();
    if (u.status === "available") {
      const { response } = await show({
        type: "info",
        title: "Update available",
        message: `Unify Ops ${u.version} is available`,
        detail: availableDetail(u),
        buttons: ["Download", "Later"],
        defaultId: 0,
        cancelId: 1,
      });
      if (response === 0) void shell.openExternal(u.url);
    } else if (u.status === "current") {
      await show({ type: "info", title: "No updates", message: "Unify Ops is up to date", detail: `You have the latest version, ${u.currentVersion}.`, buttons: ["OK"] });
    } else {
      const { response } = await show({
        type: "warning",
        title: "Update check failed",
        message: "Couldn't check for updates",
        detail: `${u.message}\n\nYou have version ${u.currentVersion}.`,
        buttons: ["Open Releases Page", "OK"],
        defaultId: 1,
        cancelId: 1,
      });
      if (response === 0) void shell.openExternal(RELEASES_PAGE);
    }
  } finally {
    checking = false;
  }
}

/**
 * Asks GitHub once per launch whether a newer release is out and, if so, offers to open
 * its download page. Never blocks startup; any failure (offline, rate limit) is silent: the
 * Info menu's Check for Updates… reports those.
 */
export async function checkForUpdates(win: BrowserWindow): Promise<void> {
  if (process.env.UNIFY_SMOKE_TEST || process.env.UNIFY_DISABLE_UPDATE_CHECK) return;
  const u = await fetchUpdateStatus();
  if (u.status !== "available" || skippedVersion() === u.version) return;
  if (win.isDestroyed()) return;

  const { response } = await dialog.showMessageBox(win, {
    type: "info",
    title: "Update available",
    message: `Unify Ops ${u.version} is available`,
    detail: availableDetail(u),
    buttons: ["Download", "Later", "Skip this version"],
    defaultId: 0,
    cancelId: 1,
  });
  if (response === 0) void shell.openExternal(u.url);
  if (response === 2) writeFileSync(skippedPath(), JSON.stringify({ skipped: u.version }, null, 2));
}
