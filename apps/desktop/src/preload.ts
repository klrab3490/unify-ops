import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("unifySetup", {
  save: (input: {
    mode: "self_hosted" | "remote" | "standalone";
    serverUrl?: string;
    serverToken?: string;
    odooBackendUrl?: string;
    odooBackendKey?: string;
  }) =>
    ipcRenderer.invoke("setup:save", input),
});
