/*
 * Verlauf-Sync und Tab-Sharing – im JuAcc-Projekt (jugroup-kundenportal).
 *
 *   users/{uid}/browseHistory/{id}                 Verlauf, geraeteuebergreifend
 *   users/{uid}/browseDevices/{deviceId}           angemeldete Geraete
 *   users/{uid}/browseDevices/{deviceId}/inbox/{id} Tabs fuer dieses Geraet
 *
 * Firestore kostet pro gelesenem Dokument, deshalb:
 *   - der Verlauf wird nur inkrementell geholt (nur Neues seit dem letzten Mal)
 *   - der Posteingang wird langsamer abgefragt, wenn das Fenster nicht vorne ist
 */

const firestore = require("./firestore");
const juacc = require("./juacc");

/*
 * Grenzen aus ~/juacc/firestore.rules. Die Regeln pruefen mit hasOnly() die
 * Feldnamen und die Laengen – ein zu langer Titel wuerde abgelehnt. Deshalb
 * wird hier gekuerzt, statt den Schreibvorgang scheitern zu lassen.
 */
const LIMITS = { url: 2048, title: 300, deviceId: 64, deviceName: 80, platform: 40 };

function clamp(value, max) {
  return String(value === undefined || value === null ? "" : value).slice(0, max);
}

/** Verlaufseintrag genau in der Form, die gueltigerVerlauf() erlaubt. */
function buildHistory(entry, device) {
  return {
    title: clamp(entry.title, LIMITS.title),
    url: String(entry.url),
    time: entry.time || Date.now(),
    deviceId: clamp(device.id, LIMITS.deviceId),
    deviceName: clamp(device.name, LIMITS.deviceName)
  };
}

/** Geraete-Eintrag genau in der Form, die gueltigesGeraet() erlaubt. */
function buildDevice(device) {
  return {
    name: clamp(device.name, LIMITS.deviceName),
    platform: clamp(device.platform, LIMITS.platform),
    lastSeen: Date.now()
  };
}

/** Posteingangs-Eintrag genau in der Form, die gueltigerTab() erlaubt. */
function buildTab(tab, device) {
  return {
    url: String(tab.url),
    title: clamp(tab.title || tab.url, LIMITS.title),
    fromId: clamp(device.id, LIMITS.deviceId),
    fromName: clamp(device.name, LIMITS.deviceName),
    time: Date.now()
  };
}

const POLL_ACTIVE = 6000;    // Fenster im Vordergrund
const POLL_IDLE = 30000;     // Fenster im Hintergrund
const HISTORY_PULL = 120000;
const HISTORY_LIMIT = 300;

let timers = { inbox: null, history: null, heartbeat: null };
let handlers = {};
let pendingHistory = [];
let lastHistoryTime = 0;
let lastError = "";
let rulesMissing = false;
let running = false;
let active = true;

function base() {
  return "users/" + juacc.uid();
}

/**
 * Firestore schickt bei fehlenden Regeln UND bei einem abgelehnten Dokument
 * dasselbe 403. Unterscheiden laesst es sich am Zugriff: Lesen kann die
 * Feldpruefung gar nicht treffen – ein 403 beim Lesen heisst also wirklich,
 * dass die Regeln die Sammlung nicht kennen. Nur dann wird der Sync gestoppt.
 */
function report(error, kind = "read") {
  if (error && error.code === "PERMISSION_DENIED" && kind === "read") {
    rulesMissing = true;
    lastError = error.message;
    stop();
  } else if (error && error.code === "PERMISSION_DENIED") {
    lastError = "Firestore hat einen Eintrag abgelehnt – er passt nicht zu den Regeln.";
    console.error("[JuAcc] abgelehnt:", error.message);
  } else {
    lastError = error ? String(error.message || error) : "";
  }

  if (handlers.onStatus) handlers.onStatus(status());
}

/* ------------------------------------------------------------- Geraete */

async function registerDevice() {
  if (!juacc.isSignedIn() || rulesMissing) return;

  const device = juacc.getDevice();
  const idToken = await juacc.getIdToken();
  const data = buildDevice(device);

  const created = await firestore.create(base() + "/browseDevices", device.id, data, idToken);

  if (!created) {
    await firestore.patch(base() + "/browseDevices/" + device.id, data, idToken);
  }
}

async function listDevices() {
  if (!juacc.isSignedIn() || rulesMissing) return [];

  const idToken = await juacc.getIdToken();
  const own = juacc.getDevice().id;

  const docs = await firestore.list(base() + "/browseDevices", idToken, { pageSize: 50 });

  return docs
    .map(doc => ({
      id: doc.id,
      name: doc.name || "Unbekannt",
      platform: doc.platform || "",
      lastSeen: doc.lastSeen || 0,
      isSelf: doc.id === own
    }))
    .sort((a, b) => b.lastSeen - a.lastSeen);
}

async function removeDevice(deviceId) {
  const idToken = await juacc.getIdToken();

  await firestore.remove(base() + "/browseDevices/" + deviceId, idToken);
}

/* ------------------------------------------------------------- Verlauf */

async function pushHistory(entry) {
  if (!juacc.isSignedIn() || rulesMissing || !entry || !entry.url) return;

  // Eine URL laenger als 2048 Zeichen wuerden die Regeln ablehnen. Kuerzen
  // waere falsch – eine halbe URL ist keine Adresse –, also ueberspringen.
  if (String(entry.url).length > LIMITS.url) return;

  pendingHistory.push(buildHistory(entry, juacc.getDevice()));

  await flushHistory();
}

/** Warteschlange hochladen – ohne Netz bleibt sie liegen und geht spaeter raus. */
async function flushHistory() {
  if (!juacc.isSignedIn() || rulesMissing || !pendingHistory.length) return;

  const queue = pendingHistory;
  pendingHistory = [];

  try {
    const idToken = await juacc.getIdToken();

    for (const entry of queue) {
      await firestore.create(base() + "/browseHistory", null, entry, idToken);
      if (entry.time > lastHistoryTime) lastHistoryTime = entry.time;
    }

    report(null);
  } catch (error) {
    // Abgelehnte Eintraege nicht endlos neu versuchen – sonst blockieren sie
    // die Warteschlange fuer alle folgenden.
    if (error.code !== "PERMISSION_DENIED") {
      pendingHistory = queue.concat(pendingHistory);
    }

    report(error, "write");
  }
}

/** Nur das, was seit dem letzten Abgleich dazugekommen ist. */
async function pullHistory() {
  if (!juacc.isSignedIn() || rulesMissing) return [];

  const idToken = await juacc.getIdToken();

  const docs = await firestore.queryNewer(
    base(), "browseHistory", "time", lastHistoryTime, idToken, HISTORY_LIMIT
  );

  for (const doc of docs) {
    if (doc.time > lastHistoryTime) lastHistoryTime = doc.time;
  }

  report(null);

  return docs.map(doc => ({
    title: doc.title || "",
    url: doc.url,
    time: doc.time || 0,
    device: doc.deviceName || ""
  }));
}

/** Lokalen und Cloud-Verlauf zusammenfuehren, ohne Duplikate. */
function mergeHistory(local, remote, limit = HISTORY_LIMIT) {
  const seen = new Set();
  const merged = [];

  for (const entry of [...(local || []), ...(remote || [])]) {
    if (!entry || !entry.url) continue;

    // gleiche URL innerhalb derselben Minute = derselbe Besuch
    const id = entry.url + "|" + Math.floor((entry.time || 0) / 60000);
    if (seen.has(id)) continue;

    seen.add(id);
    merged.push({
      title: entry.title || "",
      url: entry.url,
      time: entry.time || 0,
      device: entry.device || ""
    });
  }

  return merged.sort((a, b) => b.time - a.time).slice(0, limit);
}

/* ---------------------------------------------------------- Tab senden */

async function sendTab(targetDeviceId, tab) {
  if (!juacc.isSignedIn()) throw new Error("Dafuer musst du bei JuAcc angemeldet sein.");
  if (rulesMissing) throw new Error(lastError);
  if (!targetDeviceId) throw new Error("Kein Zielgeraet ausgewaehlt.");
  if (!tab || !tab.url) throw new Error("Dieser Tab hat keine Adresse zum Senden.");

  if (String(tab.url).length > LIMITS.url) {
    throw new Error("Diese Adresse ist zu lang zum Senden.");
  }

  const device = juacc.getDevice();
  if (targetDeviceId === device.id) throw new Error("Das ist schon dieses Geraet.");

  const idToken = await juacc.getIdToken();

  await firestore.create(
    base() + "/browseDevices/" + targetDeviceId + "/inbox",
    null,
    buildTab(tab, device),
    idToken
  );
}

/** Eigenen Posteingang leeren und jeden Tab melden. */
async function checkInbox() {
  if (!juacc.isSignedIn() || rulesMissing) return;

  const device = juacc.getDevice();
  const inbox = base() + "/browseDevices/" + device.id + "/inbox";

  try {
    const idToken = await juacc.getIdToken();
    const docs = await firestore.list(inbox, idToken, { pageSize: 20 });

    for (const doc of docs.sort((a, b) => (a.time || 0) - (b.time || 0))) {
      try {
        await firestore.remove(inbox + "/" + doc.id, idToken);
      } catch {}

      if (doc.url && handlers.onSharedTab) handlers.onSharedTab(doc);
    }

    report(null);
  } catch (error) {
    report(error);
  }
}

/* --------------------------------------------------------------- Start */

function schedule() {
  if (timers.inbox) clearInterval(timers.inbox);

  timers.inbox = setInterval(checkInbox, active ? POLL_ACTIVE : POLL_IDLE);
}

/** Vom Hauptfenster: vorne = schnell abfragen, hinten = sparsam. */
function setActive(value) {
  if (active === Boolean(value)) return;

  active = Boolean(value);
  if (running) schedule();
}

async function start(options = {}) {
  stop();

  if (!juacc.isSignedIn()) return;

  handlers = { ...handlers, ...options };
  running = true;
  rulesMissing = false;

  try {
    await registerDevice();
  } catch (error) {
    report(error, "write");
  }

  try {
    await flushHistory();

    // Der erste Lesezugriff entscheidet, ob die Regeln die Sammlungen kennen.
    if (handlers.onHistory) handlers.onHistory(await pullHistory());
  } catch (error) {
    report(error);
    if (rulesMissing) return;
  }

  schedule();

  timers.history = setInterval(async () => {
    await flushHistory();

    try {
      if (handlers.onHistory) handlers.onHistory(await pullHistory());
    } catch (error) {
      report(error);
    }
  }, HISTORY_PULL);

  timers.heartbeat = setInterval(() => {
    registerDevice().catch(error => report(error, "write"));
  }, 300000);

  checkInbox();
}

function stop() {
  for (const key of Object.keys(timers)) {
    if (timers[key]) clearInterval(timers[key]);
    timers[key] = null;
  }

  running = false;
}

function reset() {
  stop();
  pendingHistory = [];
  lastHistoryTime = 0;
  lastError = "";
  rulesMissing = false;
}

function status() {
  return { running, lastError, rulesMissing, pending: pendingHistory.length };
}

module.exports = {
  LIMITS,
  buildHistory,
  buildDevice,
  buildTab,
  start,
  stop,
  reset,
  status,
  setActive,
  registerDevice,
  listDevices,
  removeDevice,
  pushHistory,
  pullHistory,
  mergeHistory,
  sendTab,
  checkInbox
};
