import {
  CTA_SOURCES, GCLID, LANDING_PAGE, REFERENCE_CODE, UTM, UTM_FIELDS
} from "./attribution-fields.mjs";

const STORAGE_KEY = "b2b-attribution-v1";
const MAX_AGE_MS = 30 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 650;
const pending = new Map();
let consentGranted = false;
let attribution;
let expiryTimer;
let landingProcessed = false;

function expired(record) {
  const age = Date.now() - record.capturedAt;
  return !Number.isFinite(record.capturedAt) || age < 0 || age >= MAX_AGE_MS;
}

function saveAttribution(record) {
  try {
    if (record) sessionStorage.setItem(STORAGE_KEY, JSON.stringify(record));
    else sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Sem armazenamento disponível, a captura vale apenas no documento atual.
  }
}

function readSavedAttribution() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY));
    if (saved && !expired(saved) && typeof saved.fields?.gclid === "string"
        && GCLID.test(saved.fields.gclid)) {
      const fields = { gclid: saved.fields.gclid };
      for (const key of UTM_FIELDS) {
        if (typeof saved.fields[key] === "string" && UTM.test(saved.fields[key])) {
          fields[key] = saved.fields[key];
        }
      }
      return { fields, capturedAt: saved.capturedAt };
    }
  } catch {
    // Descarte também dados locais corrompidos.
  }
  saveAttribution(undefined);
}

function consumeLandingUrl() {
  if (landingProcessed) return;
  landingProcessed = true;
  const url = new URL(location.href);
  const params = new URLSearchParams(url.search);
  if (!["gclid", ...UTM_FIELDS].some(key => params.has(key))) return;
  for (const key of ["gclid", ...UTM_FIELDS]) url.searchParams.delete(key);
  try {
    history.replaceState(history.state, "", url);
  } catch {
    // A URL só pode ser consumida uma vez neste documento, mesmo sem replaceState.
  }
  return params;
}

function clearAttribution() {
  clearTimeout(expiryTimer);
  attribution = undefined;
  saveAttribution(undefined);
  for (const cancel of pending.values()) cancel();
}

function expireAttribution() {
  if (!attribution) return;
  if (expired(attribution)) clearAttribution();
  else {
    clearTimeout(expiryTimer);
    expiryTimer = setTimeout(expireAttribution, MAX_AGE_MS - (Date.now() - attribution.capturedAt));
  }
}

// A integração de consentimento chama este método após cada decisão e ao voltar pelo histórico.
window.setB2BAttributionConsent = granted => {
  if (granted !== true && granted !== false) {
    clearTimeout(expiryTimer);
    attribution = undefined;
    consentGranted = false;
    for (const cancel of pending.values()) cancel();
    return;
  }
  const params = consumeLandingUrl();
  consentGranted = granted === true;
  if (!consentGranted) {
    clearAttribution();
    return;
  }

  expireAttribution();
  if (attribution) return;
  const saved = readSavedAttribution();
  if (!params?.has("gclid")) attribution = saved;
  else {
    const [gclid, duplicate] = params.getAll("gclid");
    if (duplicate === undefined && GCLID.test(gclid)) {
      const navigation = performance.getEntriesByType("navigation")[0]?.type;
      if (saved?.fields.gclid === gclid) attribution = saved;
      else if (navigation !== "reload" && navigation !== "back_forward") {
        const fields = { gclid };
        for (const key of UTM_FIELDS) {
          const values = params.getAll(key);
          if (values.length === 1 && UTM.test(values[0])) fields[key] = values[0];
        }
        attribution = { fields, capturedAt: Date.now() };
      }
    }
  }
  saveAttribution(attribution);
  expireAttribution();
};

function pruneSavedAttribution() {
  if (attribution) expireAttribution();
  else readSavedAttribution();
}

pruneSavedAttribution();
document.addEventListener("visibilitychange", pruneSavedAttribution);
window.addEventListener("pageshow", pruneSavedAttribution);
window.addEventListener("pagehide", () => {
  // Uma página restaurada pelo histórico precisa de nova confirmação do consentimento.
  clearTimeout(expiryTimer);
  attribution = undefined;
  consentGranted = false;
  for (const cancel of pending.values()) cancel();
});

async function trackClick(event) {
  const link = event.currentTarget;
  const source = link.dataset.cta;
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey
      || event.shiftKey || event.altKey || link.target !== "_blank" || !CTA_SOURCES.includes(source)) {
    return;
  }

  if (pending.has(link)) {
    event.preventDefault();
    event.stopImmediatePropagation();
    return;
  }

  expireAttribution();
  if (!consentGranted || !attribution) return;

  const original = link.href;
  const whatsapp = new URL(original);
  if (whatsapp.origin !== "https://wa.me" || !whatsapp.searchParams.has("text")) return;

  // Reserve a aba durante o gesto do usuário. Se o navegador bloquear, o link segue nativo.
  let tab;
  try {
    tab = window.open("about:blank", "_blank");
    if (!tab) return;
    tab.opener = null;
    const referrer = tab.document.createElement("meta");
    referrer.name = "referrer";
    referrer.content = "no-referrer";
    tab.document.head.append(referrer);
  } catch {
    tab?.close();
    return;
  }
  event.preventDefault();

  const controller = new AbortController();
  let timeout;
  let destination = original;
  let cancelled = false;
  const fallback = new Promise(resolve => {
    const cancel = () => {
      cancelled = true;
      resolve(null);
      controller.abort();
    };
    pending.set(link, cancel);
    timeout = setTimeout(cancel, REQUEST_TIMEOUT_MS);
  });

  try {
    const request = fetch("/api/b2b/attribution", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...attribution.fields, landing_page: LANDING_PAGE, cta_source: source }),
      referrerPolicy: "origin",
      signal: controller.signal
    }).then(response => response.status === 201 ? response.json() : null);
    const result = await Promise.race([request, fallback]);
    expireAttribution();
    if (!cancelled && typeof result?.reference_code === "string"
        && REFERENCE_CODE.test(result.reference_code)) {
      whatsapp.searchParams.set("text", whatsapp.searchParams.get("text") + "\n\nReferência: " + result.reference_code);
      destination = whatsapp.href;
    }
  } catch {
    // Falhas de rede ou resposta preservam o link original.
  } finally {
    clearTimeout(timeout);
    pending.delete(link);
    if (!tab.closed) tab.location.replace(destination);
  }
}

for (const link of document.querySelectorAll("a[data-cta]")) {
  link.addEventListener("click", trackClick, { capture: true });
}
