import { app } from "electron";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";

export type ConnectionMode = "local" | "server";

export interface DesktopSettings {
  mode: ConnectionMode;
  /** Base URL of a dedicated Unify Ops server (mode "server"). */
  serverUrl?: string;
  /** API token for that server, encrypted with the OS keychain (safeStorage). */
  serverTokenEncrypted?: string;
  /** Local mode: Odoo Ops Suite backend that serves the dashboard's Odoo data for now. */
  odooBackendUrl?: string;
  /** Its API_KEY, if set, encrypted with the OS keychain. */
  odooBackendKeyEncrypted?: string;
}

const settingsPath = () => path.join(app.getPath("userData"), "settings.json");

export function loadSettings(): DesktopSettings | null {
  try {
    if (!existsSync(settingsPath())) return null;
    const s = JSON.parse(readFileSync(settingsPath(), "utf8"));
    if (s.mode !== "local" && s.mode !== "server") return null;
    if (s.mode === "server" && !s.serverUrl) return null;
    return s;
  } catch {
    return null;
  }
}

export function saveSettings(s: DesktopSettings): void {
  mkdirSync(path.dirname(settingsPath()), { recursive: true });
  writeFileSync(settingsPath(), JSON.stringify(s, null, 2));
}
