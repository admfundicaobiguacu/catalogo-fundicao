import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { installConsentBridge } from "../ops/b2b/consent-bridge.mjs";
import { prepareConversion, recoverConversion, transitionExport } from "../ops/b2b/export.mjs";
import { createLedger } from "../ops/b2b/ledger.mjs";
import { lookupAttribution } from "../ops/b2b/lookup.mjs";
import { purgeAttributions } from "../ops/b2b/retention.mjs";
import { mapSheetRows, readCrmLeads } from "../ops/b2b/sheet.mjs";

function fixture(t) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  for (const path of ["./fixtures/b2b-d1.sql", "../ops/b2b/ledger.sql"]) {
    sqlite.exec(readFileSync(new URL(path, import.meta.url), "utf8"));
  }
  return {
    sqlite,
    db: {
      prepare: sql => ({
        bind: (...args) => ({
          first: async () => sqlite.prepare(sql).get(...args) ?? null,
          run: async () => ({ success: true, meta: sqlite.prepare(sql).run(...args) })
        })
      })
    }
  };
}

const REFERENCE = "B2B-" + "A".repeat(32);
const OTHER = "B2B-" + "B".repeat(32);
const CLICK = "SYNTHETIC_F4_TEST";
const NOW = Date.parse("2026-12-02T12:00:00Z");

function insert(sqlite, reference, date) {
  sqlite.prepare(`INSERT INTO b2b_attributions (reference_code,gclid,landing_page,cta_source,created_at)
    VALUES (?,?,'/revendedores/','hero',?)`).run(reference, CLICK, date);
}

test("lookup privado falha fechado e SQL retorna apenas GCLID com referência válida", async t => {
  const { sqlite, db } = fixture(t);
  insert(sqlite, REFERENCE, "2026-12-01 12:00:00");
  await assert.rejects(lookupAttribution({ B2B_DB: db }, REFERENCE), /lookup_disabled/);
  const env = { B2B_DB: db, B2B_CRM_LOOKUP_ENABLED: "true" };
  await assert.rejects(lookupAttribution(env, "B2B-' OR TRUE"), /invalid_reference/);
  assert.equal(await lookupAttribution(env, OTHER), null);
  assert.deepEqual(await lookupAttribution(env, ` ${REFERENCE.toLowerCase()} `), { gclid: CLICK });
});

test("leitura autenticada e mapeamento exigem schema confirmado e não escrevem na planilha", async () => {
  const mapping = {
    headers: { id: "ID sintético", reference: "Ref", qualifiedAt: "UTC",
      qualification: "Etapa", authorization: "Permitido" },
    qualifiedValue: "qualificado", authorizedValue: "sim"
  };
  const headers = ["Etapa", "ID sintético", "Ref", "UTC", "Permitido", "Outra coluna"];
  const row = ["qualificado", "synthetic-lead", REFERENCE, "2026-12-01T13:00:00Z", "sim"];
  const [mapped] = mapSheetRows([headers, row], mapping);
  assert.deepEqual(mapped, { reference: REFERENCE, id: "synthetic-lead",
    qualifiedAt: row[3], qualified: true, exportAuthorized: true });
  assert.equal(mapSheetRows([headers, [...row.slice(0, 4), "não"]], mapping)[0].exportAuthorized, false);
  assert.throws(() => mapSheetRows([headers, row, row], mapping), /duplicate_lead/);
  assert.throws(() => mapSheetRows([headers.slice(0, 4), row], mapping), /unconfirmed_sheet_schema/);
  const config = { spreadsheetId: "synthetic_sheet", range: "'Aba sintética'!A1:F10", mapping };
  const token = "synthetic-reader-token";
  const result = await readCrmLeads(config, async () => token, async (url, options) => {
    assert.equal(url.origin, "https://sheets.googleapis.com");
    assert.equal(decodeURIComponent(url.pathname.split("/").at(-1)), config.range);
    assert.equal(options.headers.Authorization, "Bearer " + token);
    assert.equal(options.redirect, "error");
    assert.equal(options.method, undefined);
    return Response.json({ values: [headers, row] });
  });
  assert.deepEqual(result, [mapped]);
  await assert.rejects(readCrmLeads(config, async () => token, async () => {
    throw new Error(token);
  }), { message: "sheet_read_unavailable" });
});

test("exportação sintética com uma reserva concorrente, estados auditáveis e retry idêntico", async t => {
  const { sqlite, db } = fixture(t);
  insert(sqlite, REFERENCE, "2026-12-01 12:00:00");
  insert(sqlite, OTHER, "2026-12-01 12:00:00");
  const env = { B2B_DB: db, B2B_CRM_LOOKUP_ENABLED: "true" };
  const lead = { id: "synthetic-lead", qualified: true, exportAuthorized: true,
    reference: REFERENCE, qualifiedAt: "2026-12-01T13:00:00Z" };
  const ledger = createLedger(db);
  const options = { lookup: { lookup: ref => lookupAttribution(env, ref) }, ledger,
    hmacKey: new Uint8Array(32).fill(7), customerId: "0000000000", now: NOW };

  assert.deepEqual(await prepareConversion({ ...lead, exportAuthorized: false }, options), { state: "ineligible" });
  await assert.rejects(prepareConversion({ ...lead, qualifiedAt: "2026-02-31T13:00:00Z" }, options), /invalid_qualification_time/);
  const attempts = await Promise.all([prepareConversion(lead, options), prepareConversion(lead, options)]);
  const [first] = attempts.filter(item => item.created);
  assert.equal(attempts.filter(item => item.created).length, 1);
  assert.deepEqual(first.conversion, {
    gclid: CLICK, conversionAction: "customers/0000000000/conversionActions/7895065089",
    conversionDateTime: "2026-12-01 13:00:00+00:00", orderId: first.orderId
  });
  assert.deepEqual(await prepareConversion({ ...lead, reference: OTHER, id: "another-lead" }, options), { state: "review" });
  await transitionExport(ledger, first.orderId, "prepared", "submitted");
  await assert.rejects(transitionExport(ledger, first.orderId, "prepared", "submitted"), /state_conflict/);
  await transitionExport(ledger, first.orderId, "submitted", "uncertain");
  await assert.rejects(recoverConversion(first.orderId, options), /not_dispatchable/);
  await assert.rejects(transitionExport(ledger, first.orderId, "uncertain", "submitted"), /invalid_transition/);
  await transitionExport(ledger, first.orderId, "uncertain", "rejected");
  await assert.rejects(recoverConversion(first.orderId, { ...options, lead: { ...lead, exportAuthorized: false } }),
    /export_not_authorized/);
  await assert.rejects(recoverConversion(first.orderId, { ...options, lead: { ...lead, reference: OTHER } }),
    /lead_changed/);
  assert.deepEqual(await recoverConversion(first.orderId, { ...options, lead }), first.conversion);
  await transitionExport(ledger, first.orderId, "rejected", "submitted");
  await transitionExport(ledger, first.orderId, "submitted", "accepted");
  await assert.rejects(recoverConversion(first.orderId, options), /not_dispatchable/);
  assert.deepEqual(await prepareConversion(lead, options), { state: "accepted", orderId: first.orderId, created: false });
  assert.deepEqual(sqlite.prepare("SELECT state FROM b2b_export_audit ORDER BY id").all().map(row => row.state),
    ["prepared", "submitted", "uncertain", "rejected", "submitted", "accepted"]);
  assert.equal(JSON.stringify(sqlite.prepare("SELECT * FROM b2b_export_ledger").all()).includes(CLICK), false);
});

test("retenção desativada por padrão, falha sem política e preserva posteriores ao cutoff", async t => {
  const { sqlite, db } = fixture(t);
  const cutoff = "2026-11-02 12:00:00";
  for (let index = 0; index < 101; index++) insert(sqlite, `SYNTHETIC-${index}`, cutoff);
  insert(sqlite, OTHER, "2026-11-02 12:00:01");
  const env = { B2B_RETENTION_ENABLED: "true", B2B_RETENTION_DAYS: "30", B2B_RETENTION_DB: db };
  assert.deepEqual(await purgeAttributions({}, NOW), { state: "disabled", deleted: 0 });
  await assert.rejects(purgeAttributions(env, NOW), /retention_configuration/);
  assert.deepEqual(await purgeAttributions({ ...env, B2B_RETENTION_POLICY_APPROVED: "true" }, NOW),
    { state: "complete", cutoff, initial: 101, deleted: 101, remaining: 0 });
  assert.equal(sqlite.prepare("SELECT reference_code FROM b2b_attributions").get().reference_code, OTHER);
  for (let index = 0; index < 1001; index++) insert(sqlite, `SYNTHETIC-${index}`, cutoff);
  assert.deepEqual(await purgeAttributions({ ...env, B2B_RETENTION_POLICY_APPROVED: "true" }, NOW),
    { state: "review", cutoff, initial: 1001, deleted: 0 });
});

test("ponte CMP espera decisão explícita e propaga revogação entre páginas e abas sem GCLID", () => {
  const key = "b2b-attribution-v1";
  const local = new Map();
  const switches = [];
  function browser() {
    const win = new EventTarget();
    const session = new Map([[key, "synthetic"]]);
    win.localStorage = { getItem: name => local.get(name), setItem: (name, value) => local.set(name, value) };
    // Web Storage getItem returns null for missing keys.
    win.localStorage.getItem = name => local.get(name) ?? null;
    win.sessionStorage = { removeItem: name => session.delete(name) };
    win.document = new EventTarget();
    return { win, session };
  }
  const b2b = browser();
  b2b.win.setB2BAttributionConsent = granted => switches.push(granted);
  const b2c = browser();
  let decision;
  let revoke;
  const detachB2B = installConsentBridge(b2b.win, { current: () => decision, subscribe: () => () => {} });
  const detachB2C = installConsentBridge(b2c.win, { current: () => decision,
    subscribe: callback => { revoke = callback; return () => {}; } });
  assert.deepEqual(switches, [undefined]);
  decision = { granted: true, decidedAt: Date.now() - 1000 };
  b2b.win.dispatchEvent(new Event("pageshow"));
  assert.equal(switches.at(-1), true);
  revoke({ granted: false });
  assert.equal(b2c.session.has(key), false);
  b2b.win.dispatchEvent(Object.assign(new Event("storage"), { key: "b2b-attribution-revoked-at" }));
  b2b.win.dispatchEvent(new Event("pageshow"));
  assert.equal(b2b.session.has(key), false);
  assert.equal(switches.at(-2), false);
  assert.equal(switches.at(-1), undefined);
  assert.match([...local.values()][0], /^\d+$/);
  detachB2C();
  detachB2B();
});
