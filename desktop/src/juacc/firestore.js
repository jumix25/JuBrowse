/*
 * Firestore ueber REST – ohne firebase-SDK.
 *
 * Projekt: jugroup-kundenportal (dasselbe, das JuAcc selbst benutzt).
 * Authentifiziert wird mit dem idToken aus dem JuAcc-Login.
 */

const PROJECT = "jugroup-kundenportal";
const ROOT = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents`;

/* ------------------------------------------------- Werte <-> Firestore */

function toValue(value) {
  if (value === null || value === undefined) return { nullValue: null };
  if (typeof value === "string") return { stringValue: value };
  if (typeof value === "boolean") return { booleanValue: value };

  if (typeof value === "number") {
    return Number.isInteger(value)
      ? { integerValue: String(value) }
      : { doubleValue: value };
  }

  if (value instanceof Date) return { timestampValue: value.toISOString() };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(toValue) } };
  if (typeof value === "object") return { mapValue: { fields: toFields(value) } };

  return { stringValue: String(value) };
}

function toFields(object) {
  const fields = {};

  for (const [key, value] of Object.entries(object || {})) {
    fields[key] = toValue(value);
  }

  return fields;
}

function fromValue(value) {
  if (!value || typeof value !== "object") return null;

  if ("stringValue" in value) return value.stringValue;
  if ("booleanValue" in value) return value.booleanValue;
  if ("integerValue" in value) return Number(value.integerValue);
  if ("doubleValue" in value) return value.doubleValue;
  if ("timestampValue" in value) return value.timestampValue;
  if ("nullValue" in value) return null;

  if ("arrayValue" in value) {
    return (value.arrayValue.values || []).map(fromValue);
  }

  if ("mapValue" in value) {
    return fromFields(value.mapValue.fields);
  }

  return null;
}

function fromFields(fields) {
  const out = {};

  for (const [key, value] of Object.entries(fields || {})) {
    out[key] = fromValue(value);
  }

  return out;
}

/** Aus dem vollen Dokumentnamen die ID ziehen. */
function docId(name) {
  return String(name || "").split("/").pop();
}

function toDoc(raw) {
  if (!raw || !raw.name) return null;

  return { id: docId(raw.name), ...fromFields(raw.fields) };
}

/* ----------------------------------------------------------- Requests */

async function request(method, url, idToken, body) {
  let response;

  try {
    response = await fetch(url, {
      method,
      headers: {
        Authorization: "Bearer " + idToken,
        ...(body === undefined ? {} : { "Content-Type": "application/json" })
      },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
  } catch (error) {
    throw new Error("Firestore nicht erreichbar (" + error.message + ")");
  }

  const text = await response.text();
  let data = null;

  try {
    data = text ? JSON.parse(text) : null;
  } catch {}

  if (!response.ok) {
    const detail = (data && data.error && data.error.message) || text || response.statusText;

    if (response.status === 403 || /PERMISSION_DENIED/.test(detail)) {
      const denied = new Error(
        "Firestore verweigert den Zugriff. Die Regeln in ~/juacc/firestore.rules " +
        "kennen die JuBrowse-Sammlungen noch nicht."
      );
      denied.code = "PERMISSION_DENIED";
      throw denied;
    }

    const error = new Error("Firestore " + response.status + ": " + detail);
    error.status = response.status;
    throw error;
  }

  return data;
}

/** Dokument mit fester ID anlegen. 409 = gibt es schon (kein Fehler). */
async function create(collectionPath, id, data, idToken) {
  const query = id ? "?documentId=" + encodeURIComponent(id) : "";

  try {
    return toDoc(await request("POST", `${ROOT}/${collectionPath}${query}`, idToken, {
      fields: toFields(data)
    }));
  } catch (error) {
    if (error.status === 409) return null;
    throw error;
  }
}

/** Felder zusammenfuehren (nur die uebergebenen, der Rest bleibt stehen). */
function patch(docPath, data, idToken) {
  const mask = Object.keys(data)
    .map(field => "updateMask.fieldPaths=" + encodeURIComponent(field))
    .join("&");

  return request("PATCH", `${ROOT}/${docPath}?${mask}`, idToken, { fields: toFields(data) })
    .then(toDoc);
}

async function get(docPath, idToken) {
  try {
    return toDoc(await request("GET", `${ROOT}/${docPath}`, idToken));
  } catch (error) {
    if (error.status === 404) return null;
    throw error;
  }
}

/** Sammlung auflisten. Achtung: jedes Dokument zaehlt als ein Read. */
async function list(collectionPath, idToken, options = {}) {
  const params = new URLSearchParams();

  if (options.pageSize) params.set("pageSize", String(options.pageSize));
  if (options.orderBy) params.set("orderBy", options.orderBy);

  const suffix = params.toString() ? "?" + params : "";
  const data = await request("GET", `${ROOT}/${collectionPath}${suffix}`, idToken);

  return (data && data.documents ? data.documents : []).map(toDoc).filter(Boolean);
}

function remove(docPath, idToken) {
  return request("DELETE", `${ROOT}/${docPath}`, idToken);
}

/**
 * Gefilterte Abfrage – nur so bleibt der Verlauf bezahlbar: liest nur
 * Dokumente, die neuer sind als der letzte Abgleich, statt jedes Mal alle.
 */
async function queryNewer(parentPath, collectionId, field, since, idToken, limit = 200) {
  const data = await request("POST", `${ROOT}/${parentPath}:runQuery`, idToken, {
    structuredQuery: {
      from: [{ collectionId }],
      where: {
        fieldFilter: {
          field: { fieldPath: field },
          op: "GREATER_THAN",
          value: { integerValue: String(since) }
        }
      },
      orderBy: [{ field: { fieldPath: field }, direction: "DESCENDING" }],
      limit
    }
  });

  return (Array.isArray(data) ? data : [])
    .map(row => toDoc(row.document))
    .filter(Boolean);
}

module.exports = { PROJECT, create, patch, get, list, remove, queryNewer, toFields, fromFields };
