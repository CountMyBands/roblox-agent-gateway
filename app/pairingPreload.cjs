// The pairing window's only way into the app (app/shell.js, DEVICES_APP_FIRST_START_PAIRS).
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("ragPairing", {
  info: () => ipcRenderer.invoke("rag-pairing:info"),
  pair: (hub, code) => ipcRenderer.invoke("rag-pairing:pair", { hub: String(hub ?? ""), code: String(code ?? "") }),
  makeHub: () => ipcRenderer.invoke("rag-pairing:make-hub"),
});
