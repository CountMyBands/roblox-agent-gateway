// The Permissions window's only way into the app (app/macAccess.js).
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("ragPermissions", {
  status: () => ipcRenderer.invoke("rag-permissions:status"),
  request: (kind) => ipcRenderer.invoke("rag-permissions:request", kind),
  relaunch: () => ipcRenderer.invoke("rag-permissions:relaunch"),
  close: () => ipcRenderer.invoke("rag-permissions:close"),
  icon: () => ipcRenderer.invoke("rag-permissions:icon"),
  onChanged: (callback) => ipcRenderer.on("rag-permissions:changed", () => callback()),
});
