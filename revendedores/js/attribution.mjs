import {
  CTA_SOURCES, GCLID, LANDING_PAGE, REFERENCE_CODE, UTM, UTM_FIELDS
} from "./attribution-fields.mjs";

const STORAGE_KEY = "b2b-attribution-v1";
const MAX_AGE_MS = 30 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 650;
const pending = new Map();
let consentGranted = false;
let attribution;

function readAttribution() {
  const params = new URLSearchParams(location.search);
  if (params.has("gclid")) {
    const [gclid, duplicate] = params.getAll("gclid");
    if (duplicate !== undefined || !GCLID.test(gclid)) return undefined;
    const fields = { gclid };
    for (const key of UTM_FIELDS) {
      const values = params.getAll(key);
      if (values.length === 1 && UTM.test(values[0])) fields[key] = values[0];
    }
    return { fields, capturedAt: Date.now() };
  }

  try {
    const saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY));
    if (!saved || !Number.isFinite(saved.capturedAt) || saved.capturedAt > Date.now()
        || Date.now() - saved.capturedAt >= MAX_AGE_MS
        || typeof saved.fields?.gclid !== "string" || !GCLID.test(saved.fields.gclid)) {
      return undefined;
    }
    const fields = { gclid: saved.fields.gclid };
    for (const key of UTM_FIELDS) {
      if (typeof saved.fields[key] === "string" && UTM.test(saved.fields[key])) {
        fields[key] = saved.fields[key];
      }
    }
    return { fields, capturedAt: saved.capturedAt };
  } catch {
    return undefined;
  }
}

// A integração de consentimento precisa chamar este método em cada página.
window.setB2BAttributionConsent = granted => {
  consentGranted = granted === true;
  attribution = consentGranted ? (attribution ?? readAttribution()) : undefined;
  try {
    if (attribution) sessionStorage.setItem(STORAGE_KEY, JSON.stringify(attribution));
    else sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // A atribuição da página atual ainda pode funcionar sem sessionStorage.
  }
  if (!consentGranted) {
    for (const cancel of pending.values()) cancel();
  }
};

async function trackClick(event) {
  const link = event.currentTarget;
  const source = link.dataset.cta;
  if (!consentGranted || !attribution || Date.now() - attribution.capturedAt >= MAX_AGE_MS
      || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey
      || event.shiftKey || event.altKey || link.target !== "_blank" || !CTA_SOURCES.includes(source)) {
    return;
  }

  const original = link.href;
  const whatsapp = new URL(original);
  if (whatsapp.origin !== "https://wa.me" || !whatsapp.searchParams.has("text")) return;

  if (pending.has(link)) {
    event.preventDefault();
    return;
  }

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
  link.addEventListener("click", trackClick);
}
