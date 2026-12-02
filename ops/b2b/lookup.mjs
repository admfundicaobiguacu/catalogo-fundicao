import { GCLID, REFERENCE_CODE } from "../../revendedores/js/attribution-fields.mjs";

export function normalizeReference(value) {
  const reference = typeof value === "string" ? value.trim().toUpperCase() : "";
  if (!REFERENCE_CODE.test(reference)) throw new Error("invalid_reference");
  return reference;
}

export async function lookupAttribution(env, rawReference) {
  if (env.B2B_CRM_LOOKUP_ENABLED !== "true" || !env.B2B_DB) {
    throw new Error("lookup_disabled");
  }
  const reference = normalizeReference(rawReference);
  let row;
  try {
    row = await env.B2B_DB.prepare(
      "SELECT gclid FROM b2b_attributions WHERE reference_code = ?"
    ).bind(reference).first();
  } catch {
    throw new Error("lookup_unavailable");
  }
  if (!row) return null;
  if (typeof row.gclid !== "string" || !GCLID.test(row.gclid)) {
    throw new Error("invalid_attribution");
  }
  return { gclid: row.gclid };
}
