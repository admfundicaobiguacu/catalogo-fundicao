import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createExecutor } from "../ops/b2b/executor.mjs";
import { createGoogleTokenProvider } from "../ops/b2b/google-auth.mjs";
import { HEADERS, OUTPUT_HEADERS, crmRow, ID, GCLID, REFERENCE } from "./fixtures/crm-v2.mjs";

const now = () => Date.parse("2026-12-02T00:00:00Z");

function fixture(t) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  for (const file of ["ledger.sql", "sheet-delivery.sql", "executor.sql"]) {
    sqlite.exec(readFileSync(new URL("../ops/b2b/" + file, import.meta.url), "utf8"));
  }
  const db = {
    prepare: sql => ({
      ...(sql.includes("WHERE singleton = 1") ? { first: async () => sqlite.prepare(sql).get() } : {}),
      bind: (...args) => ({
        first: async () => sqlite.prepare(sql).get(...args) ?? null,
        all: async () => ({ success: true, results: sqlite.prepare(sql).all(...args) }),
        run: async () => ({ success: true, meta: sqlite.prepare(sql).run(...args) })
      })
    })
  };
  const cells = new Map([["A1:F1", OUTPUT_HEADERS]]);
  const state = { rows: [crmRow()], writes: 0 };
  const env = {
    B2B_EXECUTOR_MODE: "homologation", B2B_RUN_ENABLED: "true", B2B_SOURCE_PAUSED: "true",
    B2B_SHEET_WRITER_ENABLED: "true", B2B_DIAGNOSTIC_ENABLED: "true", B2B_EXPORT_VALUE: "0",
    B2B_EXPORT_CURRENCY: "BRL", B2B_OPS_DB: db,
    B2B_PRIVATE_LOOKUP: { lookup: async ref => ref === REFERENCE ? { gclid: GCLID } : null },
    B2B_SHEETS_FIXTURE: { async fetch(url, init) {
      assert.equal(url.pathname.split("/")[3], "synthetic_fixture");
      const [tab, range] = decodeURIComponent(url.pathname.split("/").at(-1)).split("!");
      if (tab === "'Controle Comercial'") {
        assert.equal(init.headers.Authorization, "Bearer synthetic-reader");
        assert.equal(init.method, undefined);
        if (state.pause) await state.pause;
        if (state.readFailed) return new Response(null, { status: 503 });
        return Response.json({ values: [HEADERS, ...state.rows] });
      }
      assert.equal(tab, "'Conversões Google Ads'");
      assert.equal(init.headers.Authorization, "Bearer synthetic-writer");
      if (init.method === "PUT") {
        state.writes++;
        cells.set(range, JSON.parse(init.body).values[0]);
        if (state.interrupt) throw new Error("synthetic interruption");
        return Response.json({ updatedRows: 1 });
      }
      return Response.json({ range, values: cells.has(range) ? [cells.get(range)] : undefined });
    } }
  };
  return { sqlite, state, env, cells };
}

test("executor começa desligado; diagnóstico não acessa ledger, lookup nem escrita", async t => {
  const { env, state } = fixture(t);
  assert.deepEqual(await createExecutor({}).run(), { state: "disabled" });
  const executor = createExecutor({ ...env, B2B_OPS_DB: undefined, B2B_PRIVATE_LOOKUP: undefined }, now);
  assert.deepEqual(await executor.diagnose(), { state: "diagnostic", leads: 1, candidates: 1, invalid: 0 });
  assert.equal(state.writes, 0);
  state.readFailed = true;
  assert.deepEqual(await executor.diagnose(), { state: "diagnostic_unavailable" });
});

test("execução usa lock durável, deduplica e bloqueia publicação após revogação", async t => {
  const { env, sqlite, state, cells } = fixture(t);
  const executor = createExecutor(env, now);
  let release;
  state.pause = new Promise(resolve => { release = resolve; });
  const running = executor.run();
  while (!sqlite.prepare("SELECT owner FROM b2b_executor_lock").get().owner) {
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.deepEqual(await executor.run(), { state: "busy_or_lock_missing" });
  release();
  assert.deepEqual(await running, { state: "complete", attempted: 1, written: 1, skipped: 0 });
  assert.equal((await executor.run()).written, 0);
  assert.equal(state.writes, 1);
  state.rows[0][19] = "Não";
  assert.deepEqual(await executor.run(), { state: "pause_and_review" });
  const { order_id: orderId } = sqlite.prepare("SELECT order_id FROM b2b_sheet_delivery").get();
  assert.deepEqual(await executor.resolve(orderId, "withdraw", false), { state: "invalid_operation" });
  assert.deepEqual(await executor.resolve(orderId, "withdraw", true), { state: "withdrawn" });
  assert.equal(cells.get("A2:F2").every(value => value === ""), true);
});

test("indisponibilidade e interrupção do Sheets suspendem a publicação sem repetir PUT", async t => {
  const { env, sqlite, state } = fixture(t);
  const executor = createExecutor(env, now);
  state.readFailed = true;
  assert.deepEqual(await executor.run(), { state: "review_unavailable" });
  state.readFailed = false;
  state.interrupt = true;
  assert.equal((await executor.run()).state, "pause_and_review");
  assert.deepEqual(await executor.run(), { state: "pause_and_review" });
  assert.equal(state.writes, 1);
  const { order_id: orderId } = sqlite.prepare("SELECT order_id FROM b2b_sheet_delivery").get();
  assert.deepEqual(await executor.resolve(orderId, "reconcile", true), { state: "published" });
  assert.equal((await executor.run()).written, 0);
  assert.equal(state.writes, 1);
});

test("lote máximo e cursor avançam sem depender da ordem física de linhas", async t => {
  const { env, state, sqlite } = fixture(t);
  state.rows = Array.from({ length: 6 }, (_, index) => Object.assign(crmRow(), {
    0: ID + index, 12: "Não"
  })).reverse();
  const executor = createExecutor(env, now);
  assert.equal((await executor.run()).attempted, 5);
  assert.equal(sqlite.prepare("SELECT cursor FROM b2b_executor_lock").get().cursor, ID + "4");
  assert.equal((await executor.run()).attempted, 5);
  assert.equal(sqlite.prepare("SELECT cursor FROM b2b_executor_lock").get().cursor, ID + "3");
  assert.equal(state.writes, 0);
});

test("token broker renova com cache compartilhado e 401 não repete a operação", async () => {
  let clock = 0;
  let issues = 0;
  let requests = 0;
  const token = createGoogleTokenProvider({
    role: "reader", clock: () => clock,
    broker: { async getAccessToken(role) {
      assert.equal(role, "reader");
      return { access_token: "synthetic-" + ++issues, token_type: "Bearer", expires_in: 3600 };
    } },
    request: async () => { requests++; return new Response(null, { status: 401 }); }
  });
  assert.deepEqual(await Promise.all([token(), token()]), ["synthetic-1", "synthetic-1"]);
  clock = 3510000;
  assert.equal(await token(), "synthetic-2");
  await token.request("https://sheets.googleapis.com/", { headers: { Authorization: "Bearer synthetic-2" } });
  assert.equal(requests, 1);
  assert.equal(await token(), "synthetic-3");
  const broken = createGoogleTokenProvider({
    role: "writer", broker: { getAccessToken() { throw new Error("secret must not appear"); } }
  });
  await assert.rejects(broken(), { message: "google_auth_unavailable" });
});

test("JWT de conta de serviço é assinado, tem vida curta e usa apenas o escopo previsto", async () => {
  const algorithm = { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" };
  const keys = await crypto.subtle.generateKey(algorithm, true, ["sign", "verify"]);
  const pem = "-----BEGIN PRIVATE KEY-----\n" +
    Buffer.from(await crypto.subtle.exportKey("pkcs8", keys.privateKey)).toString("base64") +
    "\n-----END PRIVATE KEY-----";
  let verified = false;
  const token = createGoogleTokenProvider({
    role: "writer", clock: now, email: "synthetic@fixture.iam.gserviceaccount.com", privateKey: pem,
    async request(url, init) {
      assert.equal(url, "https://oauth2.googleapis.com/token");
      const [header, payload, signature] = init.body.get("assertion").split(".");
      const claim = JSON.parse(Buffer.from(payload, "base64url"));
      assert.equal(claim.scope, "https://www.googleapis.com/auth/spreadsheets");
      assert.equal(claim.exp - claim.iat, 300);
      verified = await crypto.subtle.verify(algorithm, keys.publicKey, Buffer.from(signature, "base64url"),
        new TextEncoder().encode(header + "." + payload));
      return Response.json({ access_token: "synthetic-token", token_type: "Bearer", expires_in: 3600 });
    }
  });
  assert.equal(await token(), "synthetic-token");
  assert.equal(verified, true);
});
