import { GCLID } from "../../revendedores/js/attribution-fields.mjs";
import { normalizeReference } from "./lookup.mjs";

export const ACTION_ID = "7895065089";
export const ACTION_NAME = "Lead B2B Qualificado";

const TRANSITIONS = {
  prepared: ["submitted"],
  submitted: ["accepted", "rejected", "uncertain"],
  uncertain: ["accepted", "rejected"],
  rejected: ["submitted"],
  accepted: []
};

export async function fingerprint(key, value) {
  const algorithm = { name: "HMAC", hash: "SHA-256" };
  const secret = await crypto.subtle.importKey("raw", key, algorithm, false, ["sign"]);
  const bytes = await crypto.subtle.sign("HMAC", secret, new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
}

function conversionTime(value, now) {
  // Require explicit UTC, seconds precision, and a real calendar date.
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value)) {
    throw new Error("invalid_qualification_time");
  }
  const millis = Date.parse(value);
  if (!Number.isFinite(millis) || new Date(millis).toISOString() !== value.replace("Z", ".000Z")
      || millis > now) throw new Error("invalid_qualification_time");
  return value.replace("T", " ").replace("Z", "+00:00");
}

// The sheet mapping is an input boundary. Never infer qualification or permission.
export async function prepareConversion(lead, { lookup, ledger, hmacKey, customerId, now = Date.now() }) {
  if (lead.qualified !== true || lead.exportAuthorized !== true) return { state: "ineligible" };
  if (typeof lead.id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(lead.id)
      || typeof customerId !== "string" || !/^\d{10}$/.test(customerId)
      || !(hmacKey instanceof Uint8Array) || hmacKey.length < 32) throw new Error("invalid_export_configuration");

  const reference = normalizeReference(lead.reference);
  const timestamp = conversionTime(lead.qualifiedAt, now);
  const existing = await ledger.get(ACTION_ID, lead.id);
  if (existing) {
    if (existing.reference !== reference || existing.timestamp !== timestamp
        || existing.customerId !== customerId) return { state: "review" };
    return { state: existing.state, orderId: existing.orderId, created: false };
  }

  const attribution = await lookup.lookup(reference);
  if (!attribution) return { state: "not_found" };
  if (typeof attribution.gclid !== "string" || !GCLID.test(attribution.gclid)) {
    throw new Error("invalid_attribution");
  }

  const record = {
    leadId: lead.id, actionId: ACTION_ID, customerId, reference, timestamp,
    fingerprint: await fingerprint(hmacKey, attribution.gclid),
    orderId: crypto.randomUUID(), state: "prepared"
  };
  if (!await ledger.reserve(record)) return { state: "review" };

  return {
    state: "prepared", orderId: record.orderId, created: true,
    conversion: {
      gclid: attribution.gclid,
      conversionAction: `customers/${customerId}/conversionActions/${ACTION_ID}`,
      conversionDateTime: timestamp,
      orderId: record.orderId
    }
  };
}

// Submission is a recorded intent before sending. An uncertain result requires reconciliation.
export async function transitionExport(ledger, orderId, from, to) {
  if (!Object.hasOwn(TRANSITIONS, from) || !TRANSITIONS[from].includes(to)) {
    throw new Error("invalid_transition");
  }
  if (!await ledger.transition(orderId, from, to)) throw new Error("state_conflict");
}

// Only a prepared or reconciled/rejected attempt can be reconstructed for dispatch.
// Re-read the D1 value under the same authorization and verify it has not changed.
export async function recoverConversion(orderId, { lookup, ledger, hmacKey, lead, now = Date.now() }) {
  const record = await ledger.getByOrderId(orderId);
  if (!record || !["prepared", "rejected"].includes(record.state)) throw new Error("not_dispatchable");
  if (lead?.qualified !== true || lead.exportAuthorized !== true || lead.id !== record.leadId) {
    throw new Error("export_not_authorized");
  }
  if (normalizeReference(lead.reference) !== record.reference
      || conversionTime(lead.qualifiedAt, now) !== record.timestamp) {
    throw new Error("lead_changed");
  }
  const attribution = await lookup.lookup(record.reference);
  if (!(hmacKey instanceof Uint8Array) || hmacKey.length < 32
      || typeof attribution?.gclid !== "string" || !GCLID.test(attribution.gclid)
      || await fingerprint(hmacKey, attribution.gclid) !== record.fingerprint) {
    throw new Error("attribution_changed");
  }
  return {
    gclid: attribution.gclid,
    conversionAction: `customers/${record.customerId}/conversionActions/${record.actionId}`,
    conversionDateTime: record.timestamp,
    orderId
  };
}
