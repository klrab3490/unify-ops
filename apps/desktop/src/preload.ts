import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("unifySetup", {
  save: (input: {
    mode: "local" | "server";
    serverUrl?: string;
    serverToken?: string;
    odooBackendUrl?: string;
    odooBackendKey?: string;
  }) =>
    ipcRenderer.invoke("setup:save", input),
});
