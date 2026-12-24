/*
 * JuAcc in JuBrowse einhaengen.
 * =============================
 *
 * Alles, was JuAcc an der App braucht, steckt hier – damit src/main.js,
 * src/renderer.js und das Design der Beta 2 unveraendert bleiben.
 *
 * main.js ruft davon genau drei Dinge auf:
 *   setup({ openWeb, getActiveTab })  einmal beim Start
 *   attachWindow(home)                wenn das Hauptfenster steht
 *   noteVisit(tab)                    bei jedem Seitenwechsel
 */

const { app, BrowserWindow, ipcMain, shell } = require("electron");
const path = require("node:path");

const juacc = require("./juacc");
const sync = require("./sync");

let home = null;
let panel = null;          // das kleine schwebende Fenster
let devices = [];
let busy = false;
let busyTimer = null;
let pendingUrl = null;     // Rueckweg kam, bevor das Fenster stand
let pendingWeb = [];       // Adressen vom System, bevor das Fenster stand
let message = { text: "", type: "" };

let hooks = {
  openWeb: () => {},
  getActiveTab: () => null
};

const HEADER_HEIGHT = 114;  // Header + Tableiste, siehe styles.css

function setMessage(text, type = "") {
  message = { text: text || "", type };
}

/* ------------------------------------------------- jubrowse:// beim System */

// Muss beim Laden passieren, nicht erst in whenReady: sonst startet eine
// zweite Instanz schon ein Fenster, bevor der Lock greift.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.setAsDefaultProtocolClient("jubrowse");

  // Windows/Linux: die URL kommt als Argument der zweiten Instanz.
  app.on("second-instance", (event, argv) => {
    fromSystem(argv.find(a => a.startsWith("jubrowse://juacc") || /^https?:/i.test(a)));

    if (home && !home.isDestroyed()) {
      if (home.isMinimized()) home.restore();
      home.focus();
    }
  });

  // macOS: kommt als open-url, moeglicherweise schon vor dem ready.
  app.on("open-url", (event, url) => {
    event.preventDefault();
    fromSystem(url);
  });

  // Der Rueckweg kann auch INNERHALB eines Tabs landen – naemlich dann, wenn
  // JuBrowse selbst der Standardbrowser ist und das Portal in einem Tab lief.
  app.on("web-contents-created", (event, contents) => {
    contents.on("will-navigate", (navigation, url) => {
      if (url.startsWith("jubrowse://juacc")) {
        navigation.preventDefault();
        handleCallback(url);
      }
    });
  });
}

/** Eine URL, die vom Betriebssystem kommt: Rueckweg oder Website. */
function fromSystem(url) {
  if (!url) return;

  if (url.startsWith("jubrowse://juacc")) {
    handleCallback(url);
    return;
  }

  if (!/^https?:/i.test(url)) return;

  // Als Standardbrowser bekommen wir hier jeden Link des Systems.
  if (!home || home.isDestroyed()) {
    pendingWeb.push(url);
    return;
  }

  try {
    hooks.openWeb(url);
    if (home.isMinimized()) home.restore();
    home.focus();
  } catch (error) {
    console.error("[JuBrowse] Adresse vom System:", error.message);
  }
}

/* ------------------------------------------------------ Das kleine Fenster */

function panelState() {
  const tab = hooks.getActiveTab();

  return {
    account: juacc.state(),
    devices,
    sync: sync.status(),
    tab: tab ? { url: tab.url || "", title: tab.title || "" } : {},
    busy,
    message: message.text,
    messageType: message.type
  };
}

function pushState() {
  if (panel && !panel.isDestroyed()) {
    panel.webContents.send("juacc:panel", panelState());
  }

  // Der Knopf im Header zeigt an, ob jemand angemeldet ist.
  if (home && !home.isDestroyed()) {
    const account = juacc.state();

    home.webContents.send("juacc:update", {
      signedIn: account.signedIn,
      displayName: account.displayName || account.email,
      devices: devices.filter(device => !device.isSelf).length
    });
  }
}

function openPanel() {
  if (panel && !panel.isDestroyed()) {
    panel.show();
    panel.focus();
    pushState();
    return;
  }

  if (!home || home.isDestroyed()) return;

  const bounds = home.getBounds();

  panel = new BrowserWindow({
    width: 400,
    height: 340,
    x: Math.round(bounds.x + bounds.width - 418),
    y: Math.round(bounds.y + HEADER_HEIGHT),
    parent: home,
    frame: false,
    transparent: process.platform === "darwin",
    backgroundColor: process.platform === "darwin" ? "#00000000" : "#1a1b23",
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "window-preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  panel.loadFile(path.join(__dirname, "window.html"));

  panel.once("ready-to-show", () => {
    panel.show();
    pushState();
    refreshDevices().then(pushState);
  });

  panel.on("closed", () => {
    panel = null;
  });
}

function closePanel() {
  if (panel && !panel.isDestroyed()) panel.close();
}

function togglePanel() {
  if (panel && !panel.isDestroyed()) {
    closePanel();
    return;
  }

  setMessage("");
  openPanel();
}

/* --------------------------------------------------------------- Anmelden */

async function refreshDevices() {
  if (!juacc.isSignedIn()) {
    devices = [];
    return;
  }

  try {
    devices = await sync.listDevices();
  } catch (error) {
    devices = [];
    if (error.code !== "PERMISSION_DENIED") setMessage(error.message, "error");
  }
}

async function finishLogin(task) {
  clearTimeout(busyTimer);
  busy = true;
  openPanel();
  pushState();

  try {
    await task();
    await startSync();

    const account = juacc.state();
    setMessage("Angemeldet als " + (account.displayName || account.email) + ".", "ok");
  } catch (error) {
    console.error("[JuAcc] Login fehlgeschlagen:", error.message);
    setMessage(error.message, "error");
  }

  busy = false;
  pushState();
}

/** Rueckweg aus dem System-Browser. Bewusst keine jubrowse://-Seite. */
function handleCallback(url) {
  console.log("[JuAcc] Rueckweg vom Portal empfangen.");

  if (!home || home.isDestroyed()) {
    pendingUrl = url;
    return;
  }

  finishLogin(() => juacc.completeCallback(url));
}

/* ------------------------------------------------------ Verlauf und Tabs */

function noteVisit(tab) {
  if (!tab || !tab.url) return;

  // Sandbox-Tabs bleiben aussen vor – sie sollen keine Spur hinterlassen.
  if (tab.sandboxed) return;

  sync.pushHistory({ title: tab.title, url: tab.url, time: Date.now() }).catch(() => {});
}

function handleSharedTab(item) {
  try {
    hooks.openWeb(item.url);
  } catch (error) {
    console.error("[JuAcc] Geteilter Tab:", error.message);
  }

  setMessage("Tab von " + (item.fromName || "einem Geraet") + " empfangen.", "ok");
  pushState();
}

async function startSync() {
  await sync.start({
    onSharedTab: handleSharedTab,
    onHistory: () => {},
    onStatus: () => pushState()
  });

  await refreshDevices();
  pushState();
}

/* ------------------------------------------------------------------ Start */

async function restore() {
  try {
    await juacc.restore();
  } catch (error) {
    console.error("[JuAcc]", error.message);
  }

  if (juacc.isSignedIn()) {
    try {
      await startSync();
    } catch (error) {
      setMessage(error.message, "error");
    }
  }

  pushState();

  if (pendingUrl) {
    const url = pendingUrl;
    pendingUrl = null;
    handleCallback(url);
  }

  // Kaltstart: beim Klick auf einen Link startet das System die App mit der
  // Adresse als Argument (Windows/Linux) bzw. legt sie in die Warteschlange.
  const queued = pendingWeb.splice(0);
  const fromArgv = process.argv.filter(a => /^https?:/i.test(a));

  for (const url of [...queued, ...fromArgv]) fromSystem(url);
}

function attachWindow(window) {
  home = window;

  // Im Hintergrund seltener nach geteilten Tabs fragen – spart Firestore-Reads.
  home.on("focus", () => sync.setActive(true));
  home.on("blur", () => sync.setActive(false));

  home.on("closed", () => {
    home = null;
    closePanel();
  });

  home.webContents.once("did-finish-load", () => {
    restore().catch(error => console.error("[JuAcc] Start:", error.message));
  });
}

function setup(options = {}) {
  hooks = { ...hooks, ...options };
  juacc.init(app.getPath("userData"));


  // Sich beim System als Browser anbieten. macOS laesst das nur zu, wenn die
  // App selbst fragt – dann erscheint einmal der Bestaetigungsdialog. Ist
  // JuBrowse schon Standard, passiert nichts.
  if (!app.isDefaultProtocolClient("https")) {
    app.setAsDefaultProtocolClient("http");
    app.setAsDefaultProtocolClient("https");
  }

  ipcMain.handle("juacc:toggle", () => togglePanel());
  ipcMain.handle("juacc:state", () => panelState());

  ipcMain.handle("juacc:share", () => {
    if (!juacc.isSignedIn()) {
      setMessage("Zum Senden von Tabs musst du bei JuAcc angemeldet sein.", "error");
    } else if (!hooks.getActiveTab()) {
      setMessage("Oeffne zuerst einen Tab, den du senden willst.", "error");
    } else {
      setMessage("");
    }

    openPanel();
  });

  ipcMain.on("juacc:panel-close", () => closePanel());
  ipcMain.on("juacc:panel-height", (event, height) => {
    if (!panel || panel.isDestroyed()) return;

    panel.setContentSize(400, Math.min(Math.max(Math.round(height), 190), 660));
  });

  ipcMain.on("juacc:portal", () => shell.openExternal(juacc.JUACC.portalUrl));

  ipcMain.on("juacc:login", async () => {
    try {
      const url = juacc.buildAuthorizeUrl();

      setMessage("");
      busy = true;
      pushState();

      // Ist JuBrowse selbst der Standardbrowser, waere shell.openExternal ein
      // Rundweg: das System schickte die Adresse an uns zurueck. Dann lieber
      // gleich einen eigenen Tab aufmachen.
      if (app.isDefaultProtocolClient("https")) hooks.openWeb(url);
      else await shell.openExternal(url);

      // Bleibt der Rueckweg aus, nicht ewig "Warte auf JuAcc" anzeigen.
      clearTimeout(busyTimer);
      busyTimer = setTimeout(() => {
        busy = false;
        pushState();
      }, 180000);
    } catch (error) {
      busy = false;
      setMessage(error.message, "error");
      pushState();
    }
  });

  ipcMain.on("juacc:redeem", (event, code) => finishLogin(() => juacc.redeemCode(code)));

  ipcMain.on("juacc:logout", () => {
    sync.reset();
    juacc.logout();
    devices = [];
    setMessage("Abgemeldet.", "ok");
    pushState();
  });

  ipcMain.on("juacc:send", async (event, deviceId) => {
    const tab = hooks.getActiveTab();

    try {
      await sync.sendTab(deviceId, { url: tab && tab.url, title: tab && tab.title });

      const target = devices.find(device => device.id === deviceId);
      setMessage("Tab an " + ((target && target.name) || "das Geraet") + " gesendet.", "ok");
    } catch (error) {
      setMessage(error.message, "error");
    }

    pushState();
  });

  app.on("before-quit", () => sync.stop());
}

module.exports = { setup, attachWindow, noteVisit };
