import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, safeStorage, shell, type MenuItemConstructorOptions } from "electron";
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { freePort, logsDir, resourcesDir, serviceLogPath, startNodeService, waitForService } from "./processes";
import { loadSettings, saveSettings, type DesktopSettings } from "./settings";
import { checkForUpdates, checkForUpdatesInteractive, RELEASES_PAGE, REPO_URL } from "./updates";

// Lets tests and portable setups keep settings and data in a chosen folder.
if (process.env.UNIFY_USER_DATA_DIR) app.setPath("userData", process.env.UNIFY_USER_DATA_DIR);
app.setName("Unify Ops");

const services: ReturnType<typeof startNodeService>[] = [];
let uiUrl: string | null = null;
let booting = false;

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

/** Window background before a page paints, matching the computer's light or dark setting. */
function windowBackground(): string {
  return nativeTheme.shouldUseDarkColors ? "#0d1220" : "#f6f6f7";
}

function createAppWindow(url: string, show = true): BrowserWindow {
  const win = new BrowserWindow({
    show,
    width: 1440,
    height: 920,
    minWidth: 1024,
    minHeight: 640,
    title: "Unify Ops",
    icon: APP_ICON_PATH,
    backgroundColor: windowBackground(),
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

/** Builds settings from the setup form. A secret left empty is kept when the mode and address are unchanged. */
function settingsFromInput(input: SetupInput, current: DesktopSettings | null): DesktopSettings {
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
    } else if (current?.mode === "self_hosted" && current.odooBackendUrl === settings.odooBackendUrl) {
      settings.odooBackendKeyEncrypted = current.odooBackendKeyEncrypted;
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
    } else if (current?.mode === "remote" && current.serverUrl === settings.serverUrl) {
      settings.serverTokenEncrypted = current.serverTokenEncrypted;
    }
  }
  return settings;
}

let setupWindow: BrowserWindow | null = null;

/**
 * Shows the setup screen. With no current settings it is first-run setup; with them it is
 * "Change Settings", prefilled (secrets never leave this process). Resolves with the saved
 * settings, or null if the window was closed without saving.
 */
function runSetup(current: DesktopSettings | null): Promise<DesktopSettings | null> {
  return new Promise((resolve) => {
    const win = new BrowserWindow({
      width: 640,
      height: 800,
      resizable: false,
      title: current ? "Change Settings" : "Set up Unify Ops",
      icon: APP_ICON_PATH,
      backgroundColor: windowBackground(),
      webPreferences: {
        preload: path.join(__dirname, "preload.cjs"),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
      },
    });
    setupWindow = win;
    let saved: DesktopSettings | null = null;
    ipcMain.handle("setup:current", () =>
      current
        ? {
            mode: current.mode,
            serverUrl: current.serverUrl ?? "",
            odooBackendUrl: current.odooBackendUrl ?? "",
            hasServerToken: Boolean(current.serverTokenEncrypted),
            hasOdooBackendKey: Boolean(current.odooBackendKeyEncrypted),
          }
        : null,
    );
    ipcMain.handle("setup:save", async (_e, input: SetupInput) => {
      saved = settingsFromInput(input, current);
      saveSettings(saved);
      win.close();
    });
    win.on("closed", () => {
      ipcMain.removeHandler("setup:current");
      ipcMain.removeHandler("setup:save");
      setupWindow = null;
      resolve(saved);
    });
    void win.loadFile(path.join(__dirname, "..", "static", "setup.html"));
  });
}

/** Menu item: reopen setup with the current settings; saving restarts the app with the new ones. */
async function changeSettings(): Promise<void> {
  if (setupWindow) {
    setupWindow.focus();
    return;
  }
  const saved = await runSetup(loadSettings());
  if (!saved) return;
  app.relaunch();
  app.quit();
}

/** Info menu: the running version, Check for Updates…, release notes and a way to report a problem. */
function infoMenu(): MenuItemConstructorOptions {
  const version = app.getVersion();
  return {
    label: "Info",
    submenu: [
      { label: `Unify Ops ${version}`, enabled: false },
      { label: `Electron ${process.versions.electron} · Chromium ${process.versions.chrome}`, enabled: false },
      { type: "separator" },
      { label: "Check for Updates…", click: () => void checkForUpdatesInteractive() },
      { label: `What's New in ${version}`, click: () => void shell.openExternal(`${RELEASES_PAGE}/tag/v${version}`) },
      { label: "All Releases", click: () => void shell.openExternal(RELEASES_PAGE) },
      { type: "separator" },
      { label: "Report an Issue…", click: () => void shell.openExternal(reportIssueUrl()) },
      ...(process.platform === "darwin" ? [] : ([{ type: "separator" }, { role: "about" }] as MenuItemConstructorOptions[])),
    ],
  };
}

/** A new GitHub issue with the version and system already filled in. */
function reportIssueUrl(): string {
  const body = [
    "**What happened?**",
    "",
    "",
    "**What did you expect?**",
    "",
    "",
    "**Steps to reproduce**",
    "1. ",
    "",
    "---",
    `Unify Ops ${app.getVersion()} · ${process.platform} ${process.arch} · ${os.release()} · Electron ${process.versions.electron}`,
  ].join("\n");
  return `${REPO_URL}/issues/new?${new URLSearchParams({ body })}`;
}

function installMenu(): void {
  app.setAboutPanelOptions({
    applicationName: "Unify Ops",
    applicationVersion: app.getVersion(),
    version: `Electron ${process.versions.electron}`,
    website: REPO_URL,
    iconPath: APP_ICON_PATH,
  });
  const changeItem: MenuItemConstructorOptions = { label: "Change Settings…", click: () => void changeSettings() };
  const checkItem: MenuItemConstructorOptions = { label: "Check for Updates…", click: () => void checkForUpdatesInteractive() };
  const template: MenuItemConstructorOptions[] =
    process.platform === "darwin"
      ? [
          {
            label: app.name,
            submenu: [
              { role: "about" },
              checkItem,
              { type: "separator" },
              { ...changeItem, accelerator: "Cmd+," },
              { type: "separator" },
              { role: "services" },
              { type: "separator" },
              { role: "hide" },
              { role: "hideOthers" },
              { role: "unhide" },
              { type: "separator" },
              { role: "quit" },
            ],
          },
          { role: "editMenu" },
          { role: "viewMenu" },
          { role: "windowMenu" },
          infoMenu(),
        ]
      : [
          { label: "File", submenu: [{ ...changeItem, accelerator: "Ctrl+," }, { type: "separator" }, { role: "quit" }] },
          { role: "editMenu" },
          { role: "viewMenu" },
          { role: "windowMenu" },
          infoMenu(),
        ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function decrypt(value: string | undefined): string {
  return value ? safeStorage.decryptString(Buffer.from(value, "base64")) : "";
}

let loadingWindow: BrowserWindow | null = null;

/** Small window with a spinner while the background servers start, so the app visibly is starting. */
function showLoading(): void {
  loadingWindow = new BrowserWindow({
    width: 440,
    height: 300,
    resizable: false,
    minimizable: true,
    maximizable: false,
    fullscreenable: false,
    title: "Unify Ops",
    icon: APP_ICON_PATH,
    backgroundColor: windowBackground(),
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  loadingWindow.setMenuBarVisibility(false);
  // Closing it while starting means "never mind": quit instead of opening the app later.
  loadingWindow.on("close", () => {
    if (loadingWindow) app.quit();
  });
  void loadingWindow.loadFile(path.join(__dirname, "..", "static", "loading.html"));
}

function setLoadingStatus(text: string): void {
  const win = loadingWindow;
  if (!win || win.isDestroyed()) return;
  const js = `document.getElementById("status").textContent = ${JSON.stringify(text)};`;
  const run = () => void win.webContents.executeJavaScript(js).catch(() => {});
  if (win.webContents.isLoading()) win.webContents.once("did-finish-load", run);
  else run();
}

function closeLoading(): void {
  const win = loadingWindow;
  loadingWindow = null;
  if (win && !win.isDestroyed()) win.close();
}

async function boot(): Promise<void> {
  // No window is open between saving first-run setup and the app window appearing; don't quit then.
  booting = true;
  const settings = loadSettings() ?? (await runSetup(null));
  if (!settings) {
    // First-run setup closed without saving.
    app.quit();
    return;
  }
  showLoading();
  const res = resourcesDir();
  let backendUrl: string;
  let apiToken: string;

  if (settings.mode !== "remote") {
    // Start the dedicated backend on this machine, reachable only from loopback with a fresh token.
    // Self-hosted also points it at your Odoo Ops backend; standalone runs it on its own.
    const apiPort = await freePort();
    apiToken = randomBytes(24).toString("base64url");
    backendUrl = `http://127.0.0.1:${apiPort}`;
    setLoadingStatus("Starting the data server");
    const server = startNodeService("unify-server", path.join(res, "server", "server.mjs"), {
        HOST: "127.0.0.1",
        PORT: String(apiPort),
        UNIFY_API_TOKEN: apiToken,
        UNIFY_DATA_DIR: path.join(app.getPath("userData"), "data"),
        UNIFY_LEGACY_ODOO_URL: settings.mode === "self_hosted" ? (settings.odooBackendUrl ?? "") : "",
        UNIFY_LEGACY_ODOO_API_KEY: settings.mode === "self_hosted" ? decrypt(settings.odooBackendKeyEncrypted) : "",
    });
    services.push(server);
    await waitForService(server, `${backendUrl}/api/health`);
  } else {
    backendUrl = settings.serverUrl!;
    apiToken = decrypt(settings.serverTokenEncrypted);
  }

  // The UI server runs locally in every mode and forwards /api calls to the backend,
  // adding the token server-side so it never reaches the page.
  setLoadingStatus("Starting the app screen");
  const uiPort = await freePort();
  const ui = startNodeService("unify-ui", path.join(res, "ui", "apps", "ui", "server.js"), {
    HOSTNAME: "127.0.0.1",
    PORT: String(uiPort),
    BACKEND_URL: backendUrl,
    UNIFY_API_TOKEN: apiToken,
  });
  services.push(ui);
  uiUrl = `http://127.0.0.1:${uiPort}`;
  await waitForService(ui, uiUrl);

  for (const svc of services) {
    svc.child.on("exit", (code) => {
      if (!app.isReady() || quitting) return;
      showFailure("Unify Ops stopped", `The ${svc.name} service stopped unexpectedly (exit code ${code}). The app will close.`);
      app.quit();
    });
  }

  installMenu();
  setLoadingStatus("Opening");
  // Keep the spinner up until the app has drawn its first screen, then swap windows.
  const mainWindow = createAppWindow(uiUrl, false);
  const reveal = () => {
    if (mainWindow.isDestroyed() || mainWindow.isVisible()) return;
    mainWindow.show();
    closeLoading();
  };
  mainWindow.once("ready-to-show", reveal);
  setTimeout(reveal, 15_000);
  booting = false;
  void checkForUpdates(mainWindow);
  if (process.env.UNIFY_SMOKE_TEST) {
    smokeResult(`SMOKE_OK ${uiUrl} backend=${backendUrl}`);
    setTimeout(() => app.quit(), 1500);
  }
}

let quitting = false;
app.on("window-all-closed", () => {
  if (!booting) app.quit();
});
app.on("before-quit", () => {
  quitting = true;
  for (const svc of services) svc.child.kill();
});

/** Error box with a way to the service logs, which say why a server didn't start. */
/** Smoke test (UNIFY_SMOKE_TEST): the result goes to UNIFY_SMOKE_FILE as well as stdout, which
 * a Windows GUI app doesn't reliably have. */
function smokeResult(line: string): void {
  console.log(line);
  if (process.env.UNIFY_SMOKE_FILE) writeFileSync(process.env.UNIFY_SMOKE_FILE, `${line}\n`);
}

function showFailure(title: string, message: string): void {
  if (process.env.UNIFY_SMOKE_TEST) {
    // No one is there to close a dialog: report and let fail() exit.
    smokeResult(`SMOKE_FAIL ${title}: ${message}`);
    return;
  }
  const choice = dialog.showMessageBoxSync({
    type: "error",
    title,
    message: title,
    detail: `${message}\n\nDetails are saved in ${serviceLogPath()}`,
    buttons: ["Close", "Open logs folder"],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });
  if (choice === 1) void shell.openPath(logsDir());
}

function fail(err: unknown): void {
  loadingWindow = null;
  // Quitting (e.g. the loading window was closed) stops the services on purpose: not a failure.
  if (quitting) return;
  showFailure("Unify Ops failed to start", err instanceof Error ? err.message : String(err));
  // Give the logs folder a moment to open before the app exits.
  setTimeout(() => app.exit(1), 500);
}
