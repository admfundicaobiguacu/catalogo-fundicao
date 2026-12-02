import { readCrmV2 } from "./crm-v2.mjs";
import { ADS_ACCOUNT, eligible } from "./data-manager.mjs";
import { ACTION_ID, ACTION_NAME } from "./export.mjs";
import { createLedger } from "./ledger.mjs";
import { normalizeReference } from "./lookup.mjs";
import {
  createSheetDeliveryStore, publishDataManagerRow, reviewLeadPublication,
  reconcileSheetPublication, withdrawSheetPublication
} from "./sheet-delivery.mjs";
import { createAdsSheetWriter } from "./sheet-writer.mjs";
import { createGoogleTokenProvider } from "./google-auth.mjs";

const BATCH_MAX = 5;
const REVIEW_MAX = 20;
const BUDGET_MS = 30000;
const UNCERTAIN = new Set(["publishing", "publication_uncertain", "withdrawing", "withdrawal_uncertain"]);
const REVIEW_REQUIRED = new Set(["pause_and_review", ...UNCERTAIN]);

function googleIdentity(env, role) {
  const prefix = role === "reader" ? "GOOGLE_READ" : "GOOGLE_WRITE";
  return createGoogleTokenProvider({
    role, broker: env.GOOGLE_TOKEN_BROKER, email: env[prefix + "_EMAIL"], privateKey: env[prefix + "_KEY"]
  });
}

export function createExecutor(env, clock = Date.now) {
  const mode = env.B2B_EXECUTOR_MODE;
  const synthetic = mode === "homologation";
  const db = env.B2B_OPS_DB;
  const id = synthetic ? "synthetic_fixture" : env.B2B_SPREADSHEET_ID;
  const identities = new Map();
  function sheets(role) {
    if (synthetic) {
      return [async () => "synthetic-" + role, (url, init) => env.B2B_SHEETS_FIXTURE.fetch(url, init)];
    }
    if (!identities.has(role)) identities.set(role, googleIdentity(env, role));
    const token = identities.get(role);
    return [token, token.request];
  }
  async function readCrm() {
    const leads = await readCrmV2(id, ...sheets("reader"));
    if (synthetic && leads.some(lead => !lead.id.startsWith("LEAD-SYNTHETIC-"))) {
      throw new Error("non_synthetic_fixture");
    }
    return leads;
  }

  function capabilities() {
    if (!db || !env.B2B_PRIVATE_LOOKUP || !env.B2B_EXPORT_VALUE?.trim()
        || (synthetic && !env.B2B_SHEETS_FIXTURE)) throw new Error("executor_configuration");
    const key = synthetic ? new Uint8Array(32).fill(7) : Uint8Array.from(
      atob(env.B2B_LEDGER_HMAC_KEY), char => char.charCodeAt(0));
    if (key.length < 32) throw new Error("executor_configuration");
    return {
      ledger: createLedger(db), store: createSheetDeliveryStore(db), hmacKey: key,
      lookup: { async lookup(reference) {
        const result = await env.B2B_PRIVATE_LOOKUP.lookup(reference);
        if (synthetic && result && !result.gclid?.startsWith("SYNTHETIC_")) throw new Error("non_synthetic_fixture");
        return result;
      } },
      customerId: ADS_ACCOUNT, actionId: ACTION_ID, actionName: ACTION_NAME,
      value: Number(env.B2B_EXPORT_VALUE), currency: env.B2B_EXPORT_CURRENCY,
      writer: createAdsSheetWriter({ enabled: env.B2B_SHEET_WRITER_ENABLED === "true", spreadsheetId: id },
        ...sheets("writer"))
    };
  }

  async function locked(task) {
    const owner = crypto.randomUUID();
    try {
      const acquired = await db.prepare(`
        UPDATE b2b_executor_lock SET owner = ?, started_at = datetime('now')
        WHERE singleton = 1 AND owner IS NULL
      `).bind(owner).run();
      if (!acquired.success) return { state: "unavailable" };
      if (acquired.meta.changes !== 1) return { state: "busy_or_lock_missing" };
      const { cursor } = await db.prepare("SELECT cursor FROM b2b_executor_lock WHERE singleton = 1").first();
      const result = await task(cursor);
      const released = await db.prepare(`
        UPDATE b2b_executor_lock SET owner = NULL, started_at = NULL, cursor = COALESCE(?, cursor)
        WHERE singleton = 1 AND owner = ?
      `).bind(result.cursor ?? null, owner).run();
      if (!released.success || released.meta.changes !== 1) return { state: "lock_review" };
      const { cursor: _, ...safe } = result;
      return safe;
    } catch {
      // A killed/failed owner is never automatically displaced.
      return { state: "lock_review" };
    }
  }

  async function publications() {
    const result = await db.prepare(`
      SELECT l.lead_id AS leadId, d.publication
      FROM b2b_sheet_delivery d JOIN b2b_export_ledger l USING(order_id)
      WHERE l.action_id = ? AND d.publication NOT IN ('prepared','withdrawn')
      LIMIT ?
    `).bind(ACTION_ID, REVIEW_MAX + 1).all();
    if (!result.success) throw new Error("review_unavailable");
    return result.results;
  }

  function permitted() {
    return (mode === "operational" || synthetic) && env.B2B_RUN_ENABLED === "true"
      && env.B2B_SOURCE_PAUSED === "true" && env.B2B_SHEET_WRITER_ENABLED === "true";
  }

  return {
    async diagnose() {
      if (!["diagnostic", "operational", "homologation"].includes(mode)
          || env.B2B_DIAGNOSTIC_ENABLED !== "true") return { state: "disabled" };
      try {
        const leads = await readCrm();
        let candidates = 0;
        let invalid = 0;
        for (const lead of leads) {
          try {
            if (eligible(lead, clock())) {
              normalizeReference(lead.reference);
              candidates++;
            }
          } catch { invalid++; }
        }
        return { state: "diagnostic", leads: leads.length, candidates, invalid };
      } catch {
        return { state: "diagnostic_unavailable" };
      }
    },

    async run() {
      if (!permitted()) return { state: "disabled" };
      let options;
      try { options = capabilities(); } catch { return { state: "executor_configuration" }; }
      return locked(async previous => {
        const deadline = clock() + BUDGET_MS;
        let leads;
        let records;
        try {
          [leads, records] = await Promise.all([readCrm(), publications()]);
        } catch {
          return { state: "review_unavailable" };
        }
        if (records.length > REVIEW_MAX) return { state: "review_limit" };
        const snapshot = new Map(leads.map(lead => [lead.id, lead]));
        for (const record of records) {
          if (clock() >= deadline) return { state: "review_incomplete" };
          if (UNCERTAIN.has(record.publication)) return { state: "pause_and_review" };
          const reviewed = await reviewLeadPublication(record.leadId, {
            ...options, now: clock(), readLead: async leadId => snapshot.get(leadId)
          });
          if (REVIEW_REQUIRED.has(reviewed.state)) return { state: "pause_and_review" };
        }

        const published = new Set(records.map(record => record.leadId));
        const candidates = leads.filter(lead => !published.has(lead.id)).sort((a, b) => a.id.localeCompare(b.id));
        const start = candidates.findIndex(lead => lead.id === previous) + 1;
        const queue = candidates.slice(start).concat(candidates.slice(0, start));
        let cursor;
        let attempted = 0;
        let written = 0;
        let skipped = 0;
        const BATCH = Math.min(BATCH_MAX, REVIEW_MAX - records.length);
        for (const lead of queue) {
          if (attempted >= BATCH || clock() >= deadline) break;
          cursor = lead.id;
          attempted++;
          try {
            if (!eligible(lead, clock())) { skipped++; continue; }
            normalizeReference(lead.reference);
          } catch { skipped++; continue; }

          let result;
          try {
            result = await publishDataManagerRow(lead.id, {
              ...options, now: clock(), readLead: async id => (await readCrm()).find(lead => lead.id === id)
            });
          } catch {
            return { state: "pause_and_review", attempted, written, skipped, cursor };
          }
          if (REVIEW_REQUIRED.has(result.state)) return { state: "pause_and_review", attempted, written, skipped, cursor };
          if (result.state === "published") written++;
          else skipped++;
        }
        return { state: BATCH === 0 ? "review_limit" : "complete", attempted, written, skipped, cursor };
      });
    },

    // Never invoked by a schedule or by the publication loop.
    async resolve(orderId, operation, confirmed) {
      if (!permitted()) return { state: "disabled" };
      if (!["withdraw", "reconcile"].includes(operation) || confirmed !== true
          || typeof orderId !== "string" || !/^[a-f0-9-]{36}$/.test(orderId)) return { state: "invalid_operation" };
      let options;
      try { options = capabilities(); } catch { return { state: "executor_configuration" }; }
      return locked(async () => {
        try {
          const state = operation === "withdraw"
            ? await withdrawSheetPublication(orderId, { ...options, sourcePaused: true })
            : await reconcileSheetPublication(orderId, { ...options, priorRequestSettled: true });
          return { state };
        } catch { return { state: "pause_and_review" }; }
      });
    }
  };
}
