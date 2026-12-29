import { app, BrowserWindow, dialog, ipcMain, safeStorage, shell, type UtilityProcess } from "electron";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { freePort, resourcesDir, startNodeService, waitForHttp } from "./processes";
import { loadSettings, saveSettings, type DesktopSettings } from "./settings";
import { checkForUpdates } from "./updates";

// Lets tests and portable setups keep settings and data in a chosen folder.
if (process.env.UNIFY_USER_DATA_DIR) app.setPath("userData", process.env.UNIFY_USER_DATA_DIR);
app.setName("Unify Ops");

const services: UtilityProcess[] = [];
let uiUrl: string | null = null;

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // One backend, many windows: a second launch opens another window on this instance.
  app.on("second-instance", () => {
    if (uiUrl) createAppWindow(uiUrl);
    else BrowserWindow.getAllWindows()[0]?.focus();
  });
  app.whenReady().then(boot).catch(fail);
}

const APP_ICON_PATH = path.join(__dirname, "..", "static", "icon.png");

function createAppWindow(url: string): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1024,
    minHeight: 640,
    title: "Unify Ops",
    icon: APP_ICON_PATH,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  // External links open in the default browser, not inside the app.
  win.webContents.setWindowOpenHandler(({ url: target }) => {
    if (!target.startsWith(url)) void shell.openExternal(target);
    return { action: "deny" };
  });
  void win.loadURL(url);
  return win;
}

interface SetupInput {
  mode: string;
  serverUrl?: string;
  serverToken?: string;
  odooBackendUrl?: string;
  odooBackendKey?: string;
}

function parseUrl(raw: string, what: string): URL {
  try {
    return new URL(raw);
  } catch {
    throw new Error(`The ${what} isn't a valid URL.`);
  }
}

/** First launch: ask how to run (self-hosted, a remote server, or no hosted server). */
function runSetup(): Promise<DesktopSettings> {
  return new Promise((resolve) => {
    const win = new BrowserWindow({
      width: 640,
      height: 760,
      resizable: false,
      title: "Set up Unify Ops",
      webPreferences: {
        preload: path.join(__dirname, "preload.cjs"),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
      },
    });
    ipcMain.handle("setup:save", async (_e, input: SetupInput) => {
      const mode = input.mode;
      if (mode !== "self_hosted" && mode !== "remote" && mode !== "standalone") throw new Error("Choose how to run Unify Ops.");
      const settings: DesktopSettings = { mode };
      if (mode === "self_hosted") {
        const raw = String(input.odooBackendUrl ?? "").trim();
        if (!raw) throw new Error("Enter your Odoo Ops backend URL.");
        const odoo = parseUrl(raw, "Odoo Ops backend URL");
        if (odoo.protocol !== "http:" && odoo.protocol !== "https:") throw new Error("Use an http(s):// Odoo backend URL.");
        settings.odooBackendUrl = odoo.origin;
        if (input.odooBackendKey) {
          settings.odooBackendKeyEncrypted = safeStorage.encryptString(input.odooBackendKey).toString("base64");
        }
      }
      if (mode === "remote") {
        const raw = String(input.serverUrl ?? "").trim();
        if (!raw) throw new Error("Enter the server URL.");
        const url = parseUrl(raw, "server URL");
        if (url.protocol !== "https:" && url.hostname !== "localhost" && url.hostname !== "127.0.0.1") {
          throw new Error("Use an https:// server URL.");
        }
        settings.serverUrl = url.origin;
        if (input.serverToken) {
          settings.serverTokenEncrypted = safeStorage.encryptString(input.serverToken).toString("base64");
        }
      }
      saveSettings(settings);
      ipcMain.removeHandler("setup:save");
      resolve(settings);
      win.close();
    });
    void win.loadFile(path.join(__dirname, "..", "static", "setup.html"));
  });
}

function decrypt(value: string | undefined): string {
  return value ? safeStorage.decryptString(Buffer.from(value, "base64")) : "";
}

async function boot(): Promise<void> {
  const settings = loadSettings() ?? (await runSetup());
  const res = resourcesDir();
  let backendUrl: string;
  let apiToken: string;

  if (settings.mode !== "remote") {
    // Start the dedicated backend on this machine, reachable only from loopback with a fresh token.
    // Self-hosted also points it at your Odoo Ops backend; standalone runs it on its own.
    const apiPort = await freePort();
    apiToken = randomBytes(24).toString("base64url");
    backendUrl = `http://127.0.0.1:${apiPort}`;
    services.push(
      startNodeService("unify-server", path.join(res, "server", "server.mjs"), {
        HOST: "127.0.0.1",
        PORT: String(apiPort),
        UNIFY_API_TOKEN: apiToken,
        UNIFY_DATA_DIR: path.join(app.getPath("userData"), "data"),
        UNIFY_LEGACY_ODOO_URL: settings.mode === "self_hosted" ? (settings.odooBackendUrl ?? "") : "",
        UNIFY_LEGACY_ODOO_API_KEY: settings.mode === "self_hosted" ? decrypt(settings.odooBackendKeyEncrypted) : "",
      }),
    );
    await waitForHttp(`${backendUrl}/api/health`);
  } else {
    backendUrl = settings.serverUrl!;
    apiToken = decrypt(settings.serverTokenEncrypted);
  }

  // The UI server runs locally in every mode and forwards /api calls to the backend,
  // adding the token server-side so it never reaches the page.
  const uiPort = await freePort();
  services.push(
    startNodeService("unify-ui", path.join(res, "ui", "apps", "ui", "server.js"), {
      HOSTNAME: "127.0.0.1",
      PORT: String(uiPort),
      BACKEND_URL: backendUrl,
      UNIFY_API_TOKEN: apiToken,
    }),
  );
  uiUrl = `http://127.0.0.1:${uiPort}`;
  await waitForHttp(uiUrl);

  for (const svc of services) {
    svc.on("exit", (code) => {
      if (!app.isReady() || quitting) return;
      dialog.showErrorBox("Unify Ops", `A background service stopped unexpectedly (code ${code}). The app will close.`);
      app.quit();
    });
  }

  const mainWindow = createAppWindow(uiUrl);
  void checkForUpdates(mainWindow);
  if (process.env.UNIFY_SMOKE_TEST) {
    console.log(`SMOKE_OK ${uiUrl} backend=${backendUrl}`);
    setTimeout(() => app.quit(), 1500);
  }
}

let quitting = false;
app.on("window-all-closed", () => app.quit());
app.on("before-quit", () => {
  quitting = true;
  for (const svc of services) svc.kill();
});

function fail(err: unknown): void {
  dialog.showErrorBox("Unify Ops failed to start", err instanceof Error ? err.message : String(err));
  app.exit(1);
}
