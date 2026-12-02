import { prepareDataManagerRow } from "./data-manager.mjs";
import { ACTION_ID, fingerprint } from "./export.mjs";

const empty = row => row.every(cell => cell === "");
const digest = (key, row) => fingerprint(key, JSON.stringify(row));
const ADS_NEXT = {
  not_observed: ["imported", "uncertain"],
  imported: ["accepted", "rejected", "uncertain"],
  uncertain: ["imported", "accepted", "rejected"],
  accepted: [],
  rejected: []
};

export function createSheetDeliveryStore(db) {
  const get = orderId => db.prepare(`
    SELECT slot, destination_hash AS destinationHash, payload_hash AS payloadHash, publication, ads
    FROM b2b_sheet_delivery WHERE order_id = ?
  `).bind(orderId).first();

  return {
    get,
    async reserve(orderId, destinationHash, payloadHash) {
      // SELECT first avoids consuming a slot for ordinary reprocessing.
      if (!await get(orderId)) {
        const result = await db.prepare(`
          INSERT INTO b2b_sheet_delivery(order_id, destination_hash, payload_hash)
          VALUES (?, ?, ?) ON CONFLICT(order_id) DO NOTHING
        `).bind(orderId, destinationHash, payloadHash).run();
        if (!result.success) throw new Error("delivery_store_unavailable");
      }
      return get(orderId);
    },
    async transition(orderId, field, from, to) {
      if (field !== "publication" && field !== "ads") throw new Error("invalid_delivery_field");
      const result = await db.prepare(`
        UPDATE b2b_sheet_delivery SET ${field} = ? WHERE order_id = ? AND ${field} = ?
      `).bind(to, orderId, from).run();
      if (!result.success) throw new Error("delivery_store_unavailable");
      if (result.meta.changes !== 1) throw new Error("delivery_state_conflict");
    }
  };
}

async function checkDestination(record, writer, hmacKey) {
  if (!record || typeof writer.destination !== "string"
      || record.destinationHash !== await fingerprint(hmacKey, writer.destination)) {
    throw new Error("delivery_destination_changed");
  }
  await writer.checkHeaders();
}

export async function publishDataManagerRow(leadId, { readLead, store, writer, ...options }) {
  // Read current CRM authorization just before the publication workflow.
  const lead = await readLead(leadId);
  if (!lead || lead.id !== leadId) throw new Error("unconfirmed_lead");
  const prepared = await prepareDataManagerRow(lead, options);
  if (prepared.state !== "prepared") return prepared;

  const { orderId, row, payloadHash } = prepared;
  const fingerprintOfDestination = await fingerprint(options.hmacKey, writer.destination);
  const record = await store.reserve(orderId, fingerprintOfDestination, payloadHash);
  if (record.payloadHash !== payloadHash || record.destinationHash !== fingerprintOfDestination) {
    throw new Error("delivery_payload_changed");
  }
  if (record.publication !== "prepared") return { orderId, state: record.publication };
  await checkDestination(record, writer, options.hmacKey);
  if (!empty(await writer.read(record.slot))) throw new Error("sheet_slot_occupied");

  // Another process cannot obtain the same write permit.
  await store.transition(orderId, "publication", "prepared", "publishing");
  try {
    // Re-check eligibility after the claim. A changed row requires reconciliation.
    const latest = await readLead(leadId);
    const verified = latest?.id === leadId && await prepareDataManagerRow(latest, options);
    if (!verified || verified.payloadHash !== payloadHash) throw new Error("publication_authorization_changed");
    if (!empty(await writer.read(record.slot))) throw new Error("sheet_slot_occupied");
    await writer.write(record.slot, row);
    if (await digest(options.hmacKey, await writer.read(record.slot)) !== payloadHash) {
      throw new Error("sheet_readback_mismatch");
    }
  } catch {
    await store.transition(orderId, "publication", "publishing", "publication_uncertain");
    return { orderId, state: "publication_uncertain" };
  }
  await store.transition(orderId, "publication", "publishing", "published");
  return { orderId, state: "published" };
}

export async function reconcileSheetPublication(orderId, { store, writer, hmacKey, priorRequestSettled }) {
  const record = await store.get(orderId);
  if (priorRequestSettled !== true || !["publishing", "publication_uncertain", "withdrawing", "withdrawal_uncertain"]
    .includes(record?.publication)) throw new Error("publication_not_reconcilable");
  await checkDestination(record, writer, hmacKey);
  const row = await writer.read(record.slot);
  const removing = record.publication.startsWith("withdraw");
  let state;
  if (empty(row)) state = removing ? "withdrawn" : "prepared";
  else if (await digest(hmacKey, row) === record.payloadHash) state = removing ? "withdrawal_uncertain" : "published";
  else throw new Error("sheet_slot_occupied");
  if (state !== record.publication) await store.transition(orderId, "publication", record.publication, state);
  return state;
}

// Run before refreshing the source and when an authorization changes.
export async function reviewLeadPublication(leadId, { readLead, store, ...options }) {
  const reservation = await options.ledger.get(ACTION_ID, leadId);
  if (!reservation) return { state: "not_published" };
  const { orderId } = reservation;
  const record = await store.get(orderId);
  if (!record || record.publication === "withdrawn") return { orderId, state: "not_published" };

  try {
    const latest = await readLead(leadId);
    if (latest?.id === leadId) {
      const current = await prepareDataManagerRow(latest, options);
      if (current.payloadHash === record.payloadHash) return { orderId, state: record.publication };
    }
  } catch {
    // No proof that the row can remain in the ingestion source.
  }
  return { orderId, state: "pause_and_review" };
}

export async function withdrawSheetPublication(orderId, { store, writer, hmacKey, sourcePaused }) {
  const record = await store.get(orderId);
  if (sourcePaused !== true || !["prepared", "published", "withdrawal_uncertain"].includes(record?.publication)) {
    throw new Error("withdrawal_not_authorized");
  }
  await checkDestination(record, writer, hmacKey);
  const row = await writer.read(record.slot);
  if (!empty(row) && await digest(hmacKey, row) !== record.payloadHash) throw new Error("sheet_slot_occupied");
  await store.transition(orderId, "publication", record.publication, "withdrawing");
  try {
    if (!empty(row)) {
      await writer.write(record.slot, ["", "", "", "", "", ""]);
      if (!empty(await writer.read(record.slot))) throw new Error("sheet_readback_mismatch");
    }
  } catch {
    await store.transition(orderId, "publication", "withdrawing", "withdrawal_uncertain");
    return "withdrawal_uncertain";
  }
  await store.transition(orderId, "publication", "withdrawing", "withdrawn");
  return "withdrawn";
}

// Call only after checking a source run report or a Google Ads result for this order.
export async function recordAdsOutcome(orderId, { store, evidenceConfirmed, from, to }) {
  const record = await store.get(orderId);
  if (evidenceConfirmed !== true || !["published", "withdrawn"].includes(record?.publication)
      || !Object.hasOwn(ADS_NEXT, from) || !ADS_NEXT[from].includes(to)) {
    throw new Error("ads_outcome_not_authorized");
  }
  await store.transition(orderId, "ads", from, to);
}
