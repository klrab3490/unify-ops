import { app } from "electron";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";

/**
 * - "self_hosted": runs Unify Ops on this computer, backed by your own Odoo Ops backend.
 * - "remote": connects to a shared Unify Ops server.
 * - "standalone": runs Unify Ops on this computer with no hosted server at all.
 */
export type ConnectionMode = "self_hosted" | "remote" | "standalone";

export interface DesktopSettings {
  mode: ConnectionMode;
  /** Base URL of a dedicated Unify Ops server (mode "remote"). */
  serverUrl?: string;
  /** API token for that server, encrypted with the OS keychain (safeStorage). */
  serverTokenEncrypted?: string;
  /** Self-hosted mode: your Odoo Ops backend (used for sign-in and setup). */
  odooBackendUrl?: string;
  /** Its API_KEY, if set, encrypted with the OS keychain. */
  odooBackendKeyEncrypted?: string;
}

const settingsPath = () => path.join(app.getPath("userData"), "settings.json");

export function loadSettings(): DesktopSettings | null {
  try {
    if (!existsSync(settingsPath())) return null;
    const s = JSON.parse(readFileSync(settingsPath(), "utf8"));
    // Settings saved before there were three modes.
    if (s.mode === "server") s.mode = "remote";
    if (s.mode === "local") s.mode = s.odooBackendUrl ? "self_hosted" : "standalone";
    if (s.mode !== "self_hosted" && s.mode !== "remote" && s.mode !== "standalone") return null;
    if (s.mode === "remote" && !s.serverUrl) return null;
    if (s.mode === "self_hosted" && !s.odooBackendUrl) return null;
    return s;
  } catch {
    return null;
  }
}

export function saveSettings(s: DesktopSettings): void {
  mkdirSync(path.dirname(settingsPath()), { recursive: true });
  writeFileSync(settingsPath(), JSON.stringify(s, null, 2));
}
