import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { issueLeadId, mapCrmV2, readCrmV2, sheetsSerialToUtc } from "../ops/b2b/crm-v2.mjs";
import { ADS_ACCOUNT, prepareDataManagerRow } from "../ops/b2b/data-manager.mjs";
import { ACTION_ID, ACTION_NAME } from "../ops/b2b/export.mjs";
import { createLedger } from "../ops/b2b/ledger.mjs";
import { createAdsSheetWriter } from "../ops/b2b/sheet-writer.mjs";
import {
  createSheetDeliveryStore, publishDataManagerRow, reconcileSheetPublication,
  recordAdsOutcome, reviewLeadPublication, withdrawSheetPublication
} from "../ops/b2b/sheet-delivery.mjs";
import { HEADERS, OUTPUT_HEADERS, crmRow, GCLID, ID, REFERENCE, serial } from "./fixtures/crm-v2.mjs";

function fixture(t) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  for (const file of ["ledger.sql", "sheet-delivery.sql"]) {
    sqlite.exec(readFileSync(new URL("../ops/b2b/" + file, import.meta.url), "utf8"));
  }
  const db = {
    prepare: sql => ({
      bind: (...args) => ({
        first: async () => sqlite.prepare(sql).get(...args) ?? null,
        run: async () => ({ success: true, meta: sqlite.prepare(sql).run(...args) })
      })
    })
  };
  const [lead] = mapCrmV2([HEADERS, crmRow()]);
  const lookups = [];
  const options = {
    ledger: createLedger(db), store: createSheetDeliveryStore(db),
    lookup: { lookup: async reference => { lookups.push(reference); return { gclid: GCLID }; } },
    hmacKey: new Uint8Array(32).fill(9), now: Date.parse("2026-12-02T00:00:00Z"),
    customerId: ADS_ACCOUNT, actionId: ACTION_ID, actionName: ACTION_NAME,
    value: 0, currency: "BRL", readLead: async () => lead
  };
  return { sqlite, lead, lookups, options };
}

function fakeSheets({ enabled = true, failAfterWrite = false } = {}) {
  const cells = new Map([["A1:F1", OUTPUT_HEADERS]]);
  const calls = [];
  const writer = createAdsSheetWriter({ enabled, spreadsheetId: "synthetic_sheet" },
    async () => "synthetic_token", async (url, options) => {
      assert.equal(url.hostname, "sheets.googleapis.com");
      assert.equal(options.headers.Authorization, "Bearer synthetic_token");
      assert.equal(options.redirect, "error");
      const [tab, range] = decodeURIComponent(url.pathname.split("/").at(-1)).split("!");
      assert.equal(tab, "'Conversões Google Ads'");
      calls.push(options.method ?? "GET");
      if (options.method === "PUT") {
        assert.equal(url.searchParams.get("valueInputOption"), "RAW");
        cells.set(range, JSON.parse(options.body).values[0]);
        if (failAfterWrite) {
          failAfterWrite = false;
          throw new Error("synthetic_network_error");
        }
        return Response.json({ updatedRows: 1 });
      }
      assert.equal(url.searchParams.get("valueRenderOption"), "FORMULA");
      return Response.json({ range, values: cells.has(range) ? [cells.get(range)] : undefined });
    });
  return { writer, calls, cells };
}

test("CRM V2 lê o intervalo confirmado, ignora estágio e GCLID legado e exige IDs permanentes", async () => {
  const [lead] = await readCrmV2("synthetic_sheet", async () => "synthetic_token", async (url, options) => {
    assert.equal(decodeURIComponent(url.pathname.split("/").at(-1)), "'Controle Comercial'!A1:U1000");
    assert.equal(url.searchParams.get("dateTimeRenderOption"), "SERIAL_NUMBER");
    assert.equal(options.method, undefined);
    return Response.json({ values: [HEADERS, crmRow()] });
  });
  assert.equal(lead.id, ID);
  assert.equal(lead.reference, REFERENCE);
  assert.equal(lead.qualified, true);
  assert.equal(lead.qualifiedAt, "2026-12-01T12:30:00Z");
  assert.equal(lead.authorizedAt, "2026-12-01T12:45:00Z");
  assert.equal(Object.hasOwn(lead, "gclid"), false);
  const row = crmRow();
  row[19] = "";
  assert.equal(mapCrmV2([HEADERS, row])[0].exportAuthorized, false);
  row[0] = "";
  assert.throws(() => mapCrmV2([HEADERS, row]), /lead_id/);
  assert.throws(() => mapCrmV2([HEADERS, crmRow(), crmRow()]), /lead_id/);
  assert.throws(() => mapCrmV2([HEADERS.slice(0, 20), crmRow()]), /schema/);
  assert.match(issueLeadId(), /^LEAD-[\da-f-]{36}$/);
  assert.notEqual(issueLeadId(), issueLeadId());
});

test("serial do Sheets usa São Paulo, rejeita string, lacuna e ambiguidade histórica", () => {
  assert.equal(sheetsSerialToUtc(serial("2026-12-01T23:30:00")), "2026-12-02T02:30:00Z");
  assert.equal(sheetsSerialToUtc(serial("2018-12-01T09:00:00")), "2018-12-01T11:00:00Z");
  assert.throws(() => sheetsSerialToUtc(serial("2018-11-04T00:30:00")), /nonexistent/);
  assert.throws(() => sheetsSerialToUtc(serial("2019-02-16T23:30:00")), /ambiguous/);
  for (const value of ["01/12/2026", null, NaN, Infinity, 0]) {
    assert.throws(() => sheetsSerialToUtc(value), /invalid_sheet_date/);
  }
});

test("campanha, qualificação, autorização vigente e datas são gates antes do lookup", async t => {
  const { options, lead, lookups } = fixture(t);
  for (const change of [{ campaign: "B3B V3" }, { qualified: false }, { exportAuthorized: false }]) {
    assert.deepEqual(await prepareDataManagerRow({ ...lead, ...change }, options), { state: "ineligible" });
  }
  for (const authorizedAt of [undefined, "2026-12-01T12:00:00Z", "2027-12-01T12:00:00Z", "2026-02-31T12:45:00Z"]) {
    await assert.rejects(prepareDataManagerRow({ ...lead, authorizedAt }, options), /invalid_authorization_time/);
  }
  await assert.rejects(prepareDataManagerRow({ ...lead, reference: "synthetic-invalid" }, options), /invalid_reference/);
  await assert.rejects(prepareDataManagerRow(lead, { ...options, customerId: "0000000000" }), /mapping/);
  assert.deepEqual(await prepareDataManagerRow({
    ...lead, qualifiedAt: "2026-08-15T12:00:00Z"
  }, options), { state: "ineligible" });
  assert.equal(lookups.length, 0);
  const row = await prepareDataManagerRow(lead, options);
  assert.deepEqual(row.row, [GCLID, ACTION_NAME, lead.qualifiedAt, 0, "BRL", row.orderId]);
  assert.equal((await prepareDataManagerRow(lead, options)).orderId, row.orderId);
  assert.deepEqual(await prepareDataManagerRow({ ...lead, id: "LEAD-SYNTHETIC-02" }, options), { state: "review" });
});

test("publicador exige os seis cabeçalhos PT-BR exatos e na ordem confirmada", async t => {
  const { options } = fixture(t);
  const { writer, cells, calls } = fakeSheets();
  await writer.checkHeaders();

  const [gclid, name, time, value, currency, id] = OUTPUT_HEADERS;
  const invalid = [
    ["GCLID", "Conversion Name", "Conversion Time", "Conversion Value", "Conversion Currency", "Order ID"],
    [gclid, name, time, value, currency],
    [gclid, time, name, value, currency, id],
    [gclid, name, time, value, currency, currency]
  ];
  for (const headers of invalid) {
    cells.set("A1:F1", headers);
    await assert.rejects(publishDataManagerRow(ID, { ...options, writer }), /unconfirmed_output_headers/);
  }
  assert.equal(calls.includes("PUT"), false);
});

test("publicação RAW é idempotente, respeita fórmulas e distingue importação e aceite", async t => {
  const { options, sqlite } = fixture(t);
  assert.throws(() => fakeSheets({ enabled: false }), /sheet_writer_disabled/);
  const { writer, cells, calls } = fakeSheets();
  const opts = { ...options, writer };
  cells.set("A2:F2", ["=IF(TRUE,\"\",0)"]);
  await assert.rejects(publishDataManagerRow(ID, opts), /sheet_slot_occupied/);
  assert.equal(calls.includes("PUT"), false);
  cells.delete("A2:F2");

  const results = await Promise.allSettled([publishDataManagerRow(ID, opts), publishDataManagerRow(ID, opts)]);
  const published = results.find(r => r.status === "fulfilled" && r.value.state === "published").value;
  const { orderId } = published;
  assert.equal(calls.filter(method => method === "PUT").length, 1);
  assert.deepEqual(await publishDataManagerRow(ID, opts), published);
  assert.equal(calls.filter(method => method === "PUT").length, 1);
  assert.equal((await opts.store.get(orderId)).ads, "not_observed");
  assert.deepEqual(await reviewLeadPublication(ID, opts), { orderId, state: "published" });
  assert.deepEqual(await reviewLeadPublication(ID, { ...opts, readLead: async () => null }),
    { orderId, state: "pause_and_review" });
  assert.deepEqual(await reviewLeadPublication(ID, { ...opts, readLead: async () => { throw new Error(); } }),
    { orderId, state: "pause_and_review" });
  await assert.rejects(recordAdsOutcome(orderId, { ...opts, from: "not_observed", to: "imported" }), /not_authorized/);
  await recordAdsOutcome(orderId, { ...opts, from: "not_observed", to: "imported", evidenceConfirmed: true });
  await recordAdsOutcome(orderId, { ...opts, from: "imported", to: "accepted", evidenceConfirmed: true });
  await assert.rejects(withdrawSheetPublication(orderId, opts), /not_authorized/);
  assert.equal(await withdrawSheetPublication(orderId, { ...opts, sourcePaused: true }), "withdrawn");
  assert.equal((await opts.store.get(orderId)).ads, "accepted");
  assert.equal((await publishDataManagerRow(ID, opts)).state, "withdrawn");
  const audit = sqlite.prepare("SELECT * FROM b2b_sheet_delivery_audit").all();
  assert.equal(audit.at(-1).ads, "accepted");
  assert.equal(JSON.stringify(audit).includes(GCLID), false);
});

test("falha após escrita exige reconciliação e revogação antes do PUT impede publicação", async t => {
  const { options, lead } = fixture(t);
  const { writer, calls } = fakeSheets({ failAfterWrite: true });
  const opts = { ...options, writer };
  let readCount = 0;
  const blocked = await publishDataManagerRow(ID, { ...opts,
    readLead: async () => ++readCount === 1 ? lead : { ...lead, exportAuthorized: false }
  });
  assert.equal(blocked.state, "publication_uncertain");
  assert.equal(calls.includes("PUT"), false);
  await assert.rejects(reconcileSheetPublication(blocked.orderId, opts), /not_reconcilable/);
  assert.equal(await reconcileSheetPublication(blocked.orderId, { ...opts, priorRequestSettled: true }), "prepared");

  const uncertain = await publishDataManagerRow(ID, opts);
  assert.deepEqual(uncertain, blocked);
  assert.deepEqual(await publishDataManagerRow(ID, opts), uncertain);
  assert.equal(calls.filter(method => method === "PUT").length, 1);
  assert.equal(await reconcileSheetPublication(uncertain.orderId, { ...opts, priorRequestSettled: true }), "published");
  const other = fakeSheets().writer;
  await assert.rejects(publishDataManagerRow(ID, { ...opts, writer: { ...other, destination: "wrong" } }),
    /delivery_payload_changed/);
});
