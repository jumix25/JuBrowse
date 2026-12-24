/*
 * JuAcc – der zentrale Account der JuGroup.
 * =========================================
 *
 * JuBrowse hat keine eigene Registrierungsmaske. Der Ablauf:
 *
 *   1. shell.openExternal  ->  <portal>/authorize?product_id=…&redirect_uri=jubrowse://juacc&state=…
 *   2. Portal leitet zurueck ->  jubrowse://juacc?juacc_code=…&state=…
 *   3. POST <portal>/api/sso/token   { code, product_id }  ->  customToken
 *   4. accounts:signInWithCustomToken  ->  idToken + refreshToken
 *   5. accounts:lookup  ->  Name, E-Mail, Bild
 *
 * Das Passwort sieht JuBrowse nie. Der Code ist einmalig und 2 Minuten gueltig.
 * Vorlage: ~/juacc/examples/demo-app/index.html
 */

const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");

const firestore = require("./firestore");

const JUACC = {
  portalUrl: "https://juacc.netlify.app",
  productId: "ju-browse",
  productName: "JuBrowse 6.1",
  projectId: "jugroup-kundenportal",
  // Oeffentlicher Firebase-Web-Key – kein Geheimnis, er benennt nur das Projekt.
  apiKey: "AIzaSyCrb99DJuHo5noNQ7AnnUdugjR9YpWEGfU",
  redirect: "jubrowse://juacc"
};

const IDENTITY = "https://identitytoolkit.googleapis.com/v1/accounts";
const SECURE_TOKEN = "https://securetoken.googleapis.com/v1/token";

let sessionPath = null;
let devicePath = null;

let session = null;     // { uid, email, displayName, photoUrl, idToken, refreshToken, expiresAt }
let device = null;
let pending = null;     // { state, started } – laeuft gerade ein Login?

/* ------------------------------------------------------------ Speicher */

function init(userDataPath) {
  sessionPath = path.join(userDataPath, "juacc-session.json");
  devicePath = path.join(userDataPath, "juacc-device.json");

  loadDevice();
}

/** Nur der Refresh-Token wird gespeichert, mit Rechten 0600. */
function persist() {
  if (!sessionPath) return;

  try {
    if (!session) {
      if (fs.existsSync(sessionPath)) fs.unlinkSync(sessionPath);
      return;
    }

    fs.writeFileSync(sessionPath, JSON.stringify({
      uid: session.uid,
      email: session.email,
      displayName: session.displayName,
      photoUrl: session.photoUrl,
      refreshToken: session.refreshToken
    }, null, 2), { mode: 0o600 });

    fs.chmodSync(sessionPath, 0o600);
  } catch (error) {
    console.error("[JuAcc] Sitzung konnte nicht gespeichert werden:", error.message);
  }
}

function saveDevice() {
  if (!devicePath || !device) return;

  try {
    fs.writeFileSync(devicePath, JSON.stringify(device, null, 2));
  } catch (error) {
    console.error("[JuAcc] Geraete-ID konnte nicht gespeichert werden:", error.message);
  }
}

function platformName() {
  if (process.platform === "darwin") return "macOS";
  if (process.platform === "win32") return "Windows";
  if (process.platform === "linux") return "Linux";
  return process.platform;
}

function loadDevice() {
  try {
    if (devicePath && fs.existsSync(devicePath)) {
      const saved = JSON.parse(fs.readFileSync(devicePath, "utf8"));
      if (saved && saved.id) device = saved;
    }
  } catch {}

  if (!device || !device.id) {
    device = {
      id: crypto.randomUUID(),
      name: os.hostname() || "Unbekanntes Geraet",
      platform: platformName()
    };
  }

  saveDevice();

  return device;
}

function getDevice() {
  return device || loadDevice();
}

function renameDevice(name) {
  const clean = String(name || "").trim();
  if (!clean) throw new Error("Bitte einen Geraetenamen eingeben.");

  getDevice().name = clean;
  saveDevice();

  return device;
}

/* --------------------------------------------------------------- HTTP */

async function postJson(url, body, form = false) {
  let response;

  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": form ? "application/x-www-form-urlencoded" : "application/json"
      },
      body: form ? body : JSON.stringify(body)
    });
  } catch (error) {
    throw new Error("JuAcc ist nicht erreichbar (" + error.message + ")");
  }

  const text = await response.text();
  let data = {};

  try {
    data = text ? JSON.parse(text) : {};
  } catch {}

  if (!response.ok || data.error) {
    const message = data.error
      ? (typeof data.error === "string" ? data.error : data.error.message)
      : "Anfrage fehlgeschlagen (" + response.status + ")";

    throw new Error(translate(message));
  }

  return data;
}

/** Firebase-Codes lesbar machen; Portal-Meldungen sind schon deutsch. */
function translate(message) {
  const map = {
    INVALID_CUSTOM_TOKEN: "Der Anmelde-Token von JuAcc ist ungueltig.",
    CREDENTIAL_MISMATCH: "Der Token gehoert zu einem anderen Projekt.",
    TOKEN_EXPIRED: "Die Sitzung ist abgelaufen. Bitte neu anmelden.",
    USER_DISABLED: "Dieser JuAcc ist gesperrt.",
    INVALID_REFRESH_TOKEN: "Die gespeicherte Sitzung ist ungueltig.",
    INVALID_GRANT_TYPE: "Die gespeicherte Sitzung ist ungueltig."
  };

  const code = String(message || "").split(" : ")[0].trim();

  for (const key of Object.keys(map)) {
    if (code.startsWith(key)) return map[key];
  }

  return message;
}

/* -------------------------------------------------------------- Login */

/** Schritt 1: Die URL, die im System-Browser aufgehen muss. */
function buildAuthorizeUrl() {
  const state = crypto.randomUUID();
  pending = { state, started: Date.now() };

  const url = new URL(JUACC.portalUrl + "/authorize");
  url.searchParams.set("product_id", JUACC.productId);
  url.searchParams.set("redirect_uri", JUACC.redirect);
  url.searchParams.set("state", state);

  return url.toString();
}

/** Schritt 2–5: Rueckweg aus dem System-Browser abschliessen. */
async function completeCallback(rawUrl) {
  let url;

  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("Unlesbarer Rueckweg von JuAcc.");
  }

  const code = url.searchParams.get("juacc_code") || url.searchParams.get("code");
  if (!code) throw new Error("JuAcc hat keinen Code mitgeschickt.");

  const expected = pending && pending.state;
  pending = null;

  if (expected && url.searchParams.get("state") !== expected) {
    throw new Error("State stimmt nicht – Vorgang abgebrochen.");
  }

  return redeemCode(code);
}

/**
 * Code gegen eine Sitzung tauschen. Ohne State-Pruefung – deshalb nur fuer
 * den Rueckweg (geprueft) und die Behelfseingabe im Entwicklungsbetrieb.
 */
async function redeemCode(code) {
  const clean = String(code || "").trim();
  if (!clean) throw new Error("Bitte den Code von JuAcc einfuegen.");

  // Code -> Custom Token (beim Portal)
  const exchange = await postJson(JUACC.portalUrl + "/api/sso/token", {
    code: clean,
    product_id: JUACC.productId
  });

  if (!exchange.customToken) throw new Error("JuAcc hat keinen Token geliefert.");

  // Custom Token -> echte Sitzung (bei Firebase)
  const signIn = await postJson(
    `${IDENTITY}:signInWithCustomToken?key=${JUACC.apiKey}`,
    { token: exchange.customToken, returnSecureToken: true }
  );

  session = {
    uid: signIn.localId,
    email: "",
    displayName: "",
    photoUrl: "",
    idToken: signIn.idToken,
    refreshToken: signIn.refreshToken,
    expiresAt: Date.now() + Number(signIn.expiresIn || 3600) * 1000
  };

  await loadProfile();
  persist();

  // Nicht blockierend: scheitert das, bleibt JuBrowse trotzdem angemeldet.
  registerProduct().catch(error =>
    console.error("[JuAcc] Produkt-Anmeldung:", error.message)
  );

  return state();
}

/** Gespeicherte Sitzung beim App-Start fortsetzen. */
async function restore() {
  if (!sessionPath || !fs.existsSync(sessionPath)) return state();

  let saved;

  try {
    saved = JSON.parse(fs.readFileSync(sessionPath, "utf8"));
  } catch {
    return state();
  }

  if (!saved.refreshToken) return state();

  session = {
    uid: saved.uid || "",
    email: saved.email || "",
    displayName: saved.displayName || "",
    photoUrl: saved.photoUrl || "",
    idToken: "",
    refreshToken: saved.refreshToken,
    expiresAt: 0
  };

  try {
    await getIdToken();
    await loadProfile();
    persist();

    registerProduct().catch(() => {});
  } catch (error) {
    console.error("[JuAcc] Sitzung konnte nicht fortgesetzt werden:", error.message);
    session = null;
    persist();
  }

  return state();
}

function logout() {
  session = null;
  pending = null;
  persist();

  return state();
}

/* ------------------------------------------------------------- Tokens */

/** Gueltiges idToken, bei Bedarf ueber den Refresh-Token erneuert. */
async function getIdToken() {
  if (!session) throw new Error("Nicht bei JuAcc angemeldet.");

  // 60 s Puffer, damit ein laufender Request nicht mitten drin ablaeuft
  if (session.idToken && session.expiresAt - Date.now() > 60000) return session.idToken;

  const data = await postJson(
    `${SECURE_TOKEN}?key=${JUACC.apiKey}`,
    "grant_type=refresh_token&refresh_token=" + encodeURIComponent(session.refreshToken),
    true
  );

  session.idToken = data.id_token;
  session.refreshToken = data.refresh_token || session.refreshToken;
  session.uid = data.user_id || session.uid;
  session.expiresAt = Date.now() + Number(data.expires_in || 3600) * 1000;

  persist();

  return session.idToken;
}

/* ------------------------------------------------------------- Profil */

async function loadProfile() {
  const idToken = await getIdToken();

  const data = await postJson(`${IDENTITY}:lookup?key=${JUACC.apiKey}`, { idToken });
  const user = (data.users || [])[0];

  if (!user) return;

  session.uid = user.localId || session.uid;
  session.email = user.email || "";
  session.displayName = user.displayName || "";
  session.photoUrl = user.photoUrl || "";
}

/**
 * Produkt am Konto anmelden, damit JuBrowse im Portal unter
 * "Verbundene Produkte" erscheint. Erst anlegen; gibt es den Eintrag
 * schon, nur lastSeenAt nachziehen – roles darf der Client nie aendern.
 */
async function registerProduct() {
  if (!session) return;

  const idToken = await getIdToken();
  const now = new Date();
  const collection = `users/${session.uid}/products`;

  const created = await firestore.create(collection, JUACC.productId, {
    productId: JUACC.productId,
    productName: JUACC.productName,
    roles: [],
    firstSeenAt: now,
    lastSeenAt: now
  }, idToken);

  if (!created) {
    await firestore.patch(`${collection}/${JUACC.productId}`, { lastSeenAt: now }, idToken);
  }
}

/* -------------------------------------------------------------- State */

function state() {
  return {
    signedIn: Boolean(session),
    uid: session ? session.uid : "",
    email: session ? session.email : "",
    displayName: session ? session.displayName : "",
    photoUrl: session ? session.photoUrl : "",
    device: getDevice(),
    portalUrl: JUACC.portalUrl
  };
}

const isSignedIn = () => Boolean(session);
const uid = () => (session ? session.uid : null);

module.exports = {
  JUACC,
  init,
  buildAuthorizeUrl,
  completeCallback,
  redeemCode,
  restore,
  logout,
  getIdToken,
  registerProduct,
  state,
  isSignedIn,
  uid,
  getDevice,
  renameDevice
};
