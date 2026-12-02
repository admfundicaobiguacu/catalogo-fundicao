import {
  CTA_SOURCES, GCLID, LANDING_PAGE, UTM, UTM_FIELDS
} from "../../../revendedores/js/attribution-fields.mjs";

const MAX_BYTES = 4096;
const TOO_LARGE = Symbol("payload_too_large");
const MAX_WRITES_PER_MINUTE = 120;
const ALLOWED_FIELDS = new Set(["gclid", "landing_page", "cta_source", ...UTM_FIELDS]);

function reply(status, body, headers = {}) {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store", ...headers }
  });
}

async function readPayload(request) {
  if (Number(request.headers.get("Content-Length")) > MAX_BYTES) return TOO_LARGE;
  const reader = request.body?.getReader();
  if (!reader) return {};
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let json = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_BYTES) {
        await reader.cancel();
        return TOO_LARGE;
      }
      json += decoder.decode(value, { stream: true });
    }
    return JSON.parse(json + decoder.decode());
  } finally {
    reader.releaseLock();
  }
}

function validPayload(data) {
  return data && typeof data === "object" && !Array.isArray(data)
    && Object.keys(data).every(key => ALLOWED_FIELDS.has(key))
    && typeof data.gclid === "string" && GCLID.test(data.gclid)
    && data.landing_page === LANDING_PAGE && CTA_SOURCES.includes(data.cta_source)
    && UTM_FIELDS.every(key => !Object.hasOwn(data, key)
      || (typeof data[key] === "string" && UTM.test(data[key])));
}

export async function onRequest({ request, env }) {
  if (request.method !== "POST") {
    return reply(405, { error: "method_not_allowed" }, { Allow: "POST" });
  }

  if (env.B2B_ATTRIBUTION_ENABLED !== "true" || !env.B2B_DB || !env.B2B_ATTRIBUTION_ORIGIN) {
    return reply(503, { error: "unavailable" });
  }

  const origin = new URL(request.url).origin;
  const fetchSite = request.headers.get("Sec-Fetch-Site");
  if (origin !== env.B2B_ATTRIBUTION_ORIGIN || request.headers.get("Origin") !== origin
      || (fetchSite && fetchSite !== "same-origin")) {
    return reply(403, { error: "forbidden" });
  }

  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers.get("Content-Type") || "")) {
    return reply(415, { error: "unsupported_media_type" });
  }

  let data;
  try {
    data = await readPayload(request);
  } catch {
    return reply(400, { error: "invalid_payload" });
  }
  if (data === TOO_LARGE) return reply(413, { error: "payload_too_large" });
  if (!validPayload(data)) return reply(400, { error: "invalid_payload" });

  const reference = "B2B-" + crypto.randomUUID().replaceAll("-", "").toUpperCase();
  try {
    // O limite global é avaliado na mesma escrita, inclusive entre instâncias.
    const result = await env.B2B_DB.prepare(`
      INSERT INTO b2b_attributions (
        reference_code, gclid, landing_page, cta_source,
        utm_source, utm_medium, utm_campaign, utm_term, utm_content, created_at
      )
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now')
      WHERE (
        SELECT COUNT(*) FROM (
          SELECT 1 FROM b2b_attributions
          WHERE created_at >= datetime('now', '-1 minute') LIMIT ?
        )
      ) < ?
    `).bind(
      reference, data.gclid, data.landing_page, data.cta_source,
      ...UTM_FIELDS.map(key => data[key] ?? null),
      MAX_WRITES_PER_MINUTE, MAX_WRITES_PER_MINUTE
    ).run();

    if (!result.success) return reply(503, { error: "unavailable" });
    if (result.meta.changes === 0) {
      return reply(429, { error: "rate_limited" }, { "Retry-After": "60" });
    }
    if (result.meta.changes !== 1) return reply(503, { error: "unavailable" });
  } catch {
    return reply(503, { error: "unavailable" });
  }

  return reply(201, { reference_code: reference });
}
