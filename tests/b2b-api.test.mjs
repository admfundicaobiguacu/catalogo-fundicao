import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { onRequest } from "../functions/api/b2b/attribution.js";
import { CTA_SOURCES, REFERENCE_CODE } from "../revendedores/js/attribution-fields.mjs";

function fixture(t) {
  const database = new DatabaseSync(":memory:");
  t.after(() => database.close());
  database.exec(readFileSync(new URL("./fixtures/b2b-d1.sql", import.meta.url), "utf8"));
  const origin = "https://synthetic.example.test";
  const env = {
    B2B_ATTRIBUTION_ENABLED: "true",
    B2B_ATTRIBUTION_ORIGIN: origin,
    B2B_DB: {
      prepare: sql => ({
        bind: (...args) => ({
          run: async () => ({ success: true, meta: database.prepare(sql).run(...args) })
        })
      })
    }
  };
  const payload = { gclid: "SYNTHETIC_gclid-1", landing_page: "/revendedores/", cta_source: "hero" };
  function call({
    method = "POST", data = payload, body = JSON.stringify(data), bindings = env,
    requestOrigin = origin, site = "same-origin", type = "application/json", length
  } = {}) {
    const headers = { "Content-Type": type };
    if (requestOrigin) headers.Origin = requestOrigin;
    if (site) headers["Sec-Fetch-Site"] = site;
    if (length) headers["Content-Length"] = length;
    return onRequest({
      request: new Request(origin + "/api/b2b/attribution", {
        method, headers, body: ["GET", "HEAD"].includes(method) ? undefined : body
      }),
      env: bindings
    });
  }
  return { database, env, payload, call };
}

test("grava todos os CTAs com código único e retorna somente a referência", async t => {
  const { database, call, payload } = fixture(t);
  const references = new Set();
  for (const cta_source of CTA_SOURCES) {
    const response = await call({
      data: { ...payload, cta_source, utm_source: "sintético", utm_medium: "cpc",
        utm_campaign: "Ação A+B & 50%", utm_term: "teste", utm_content: "variante" }
    });
    assert.equal(response.status, 201);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    const body = await response.json();
    assert.deepEqual(Object.keys(body), ["reference_code"]);
    assert.match(body.reference_code, REFERENCE_CODE);
    assert.ok(!references.has(body.reference_code));
    references.add(body.reference_code);
    const row = database.prepare("SELECT * FROM b2b_attributions WHERE reference_code = ?")
      .get(body.reference_code);
    assert.equal(row.gclid, payload.gclid);
    assert.equal(row.cta_source, cta_source);
    assert.equal(row.landing_page, payload.landing_page);
    assert.equal(row.utm_campaign, "Ação A+B & 50%");
    assert.equal(row.utm_source, "sintético");
    assert.equal(row.utm_medium, "cpc");
    assert.equal(row.utm_term, "teste");
    assert.equal(row.utm_content, "variante");
    assert.ok(Number.isFinite(Date.parse(row.created_at + "Z")));
  }
});

test("rejeita leitura, conteúdo, origem e payload inválidos sem escrita", async t => {
  const { database, payload, call } = fixture(t);
  for (const method of ["GET", "HEAD", "PUT", "DELETE", "OPTIONS"]) {
    const response = await call({ method });
    assert.equal(response.status, 405);
    assert.equal(response.headers.get("Allow"), "POST");
  }
  for (const options of [
    { requestOrigin: "" }, { requestOrigin: "https://other.example.test" }, { site: "same-site" }
  ]) assert.equal((await call(options)).status, 403);
  assert.equal((await call({ type: "text/plain" })).status, 415);
  assert.equal((await call({ length: "4097" })).status, 413);
  assert.equal((await call({ body: "x".repeat(4097) })).status, 413);
  for (const data of [
    null, [], {}, { ...payload, gclid: undefined }, { ...payload, gclid: "a".repeat(257) },
    { ...payload, gclid: "gclid inválido" }, { ...payload, cta_source: "desconhecido" },
    { ...payload, landing_page: "/?gclid=SYNTHETIC" }, { ...payload, nome: "teste" },
    { ...payload, utm_source: "synthetic\nvalue" }, { ...payload, utm_term: 1 }
  ]) assert.equal((await call({ data })).status, 400);
  assert.equal((await call({ body: "{" })).status, 400);
  assert.equal(database.prepare("SELECT COUNT(*) AS n FROM b2b_attributions").get().n, 0);
});

test("usa parâmetros SQL e aplica cota atômica às requisições concorrentes", async t => {
  const { database, call, payload } = fixture(t);
  const injection = "x' OR '1'='1";
  const safeValue = "x' OR '1";
  assert.equal((await call({ data: { ...payload, gclid: injection } })).status, 400);
  assert.equal((await call({ data: { ...payload, utm_source: safeValue } })).status, 201);
  assert.equal(database.prepare("SELECT utm_source FROM b2b_attributions").get().utm_source, safeValue);
  const responses = await Promise.all(Array.from({ length: 130 }, () => call()));
  assert.equal(responses.filter(r => r.status === 201).length, 119);
  assert.equal(responses.filter(r => r.status === 429).length, 11);
  assert.equal(responses.find(r => r.status === 429).headers.get("Retry-After"), "60");
  database.exec("UPDATE b2b_attributions SET created_at = datetime('now', '-2 minutes')");
  assert.equal((await call()).status, 201);
});

test("permanece desativado por padrão e falha sem expor identificadores", async t => {
  const { env, call } = fixture(t);
  for (const bindings of [
    {}, { ...env, B2B_DB: undefined }, { ...env, B2B_ATTRIBUTION_ENABLED: "false" },
    { ...env, B2B_ATTRIBUTION_ORIGIN: "https://other.example.test" },
    { ...env, B2B_DB: { prepare: () => { throw new Error("SYNTHETIC_gclid-1"); } } }
  ]) {
    const response = await call({ bindings });
    assert.ok([403, 503].includes(response.status));
    assert.doesNotMatch(JSON.stringify(await response.json()), /SYNTHETIC/);
  }
});
