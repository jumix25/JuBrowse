const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("juacc", {
  login: () => ipcRenderer.send("juacc:login"),
  redeem: code => ipcRenderer.send("juacc:redeem", code),
  logout: () => ipcRenderer.send("juacc:logout"),
  send: deviceId => ipcRenderer.send("juacc:send", deviceId),
  portal: () => ipcRenderer.send("juacc:portal"),
  close: () => ipcRenderer.send("juacc:panel-close"),
  height: value => ipcRenderer.send("juacc:panel-height", value),
  onState: fn => ipcRenderer.on("juacc:panel", (event, state) => fn(state))
});
