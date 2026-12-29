import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("unifySetup", {
  /** The saved settings without secrets, or null on first-run setup. */
  current: () => ipcRenderer.invoke("setup:current"),
  save: (input: {
    mode: "self_hosted" | "remote" | "standalone";
    serverUrl?: string;
    serverToken?: string;
    odooBackendUrl?: string;
    odooBackendKey?: string;
  }) =>
    ipcRenderer.invoke("setup:save", input),
});
