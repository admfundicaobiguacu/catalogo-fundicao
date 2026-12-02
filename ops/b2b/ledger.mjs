export function createLedger(db) {
  const fields = `order_id AS orderId, action_id AS actionId, customer_id AS customerId, lead_id AS leadId,
    reference_code AS reference, conversion_time AS timestamp, click_fingerprint AS fingerprint, state`;
  return {
    get: (actionId, leadId) => db.prepare(`
      SELECT ${fields} FROM b2b_export_ledger WHERE action_id = ? AND lead_id = ?
    `).bind(actionId, leadId).first(),

    getByOrderId: orderId => db.prepare(`
      SELECT ${fields} FROM b2b_export_ledger WHERE order_id = ?
    `).bind(orderId).first(),

    async reserve(record) {
      const result = await db.prepare(`
        INSERT INTO b2b_export_ledger (
          order_id, action_id, customer_id, lead_id, reference_code, conversion_time, click_fingerprint, state
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING
      `).bind(record.orderId, record.actionId, record.customerId, record.leadId,
        record.reference, record.timestamp, record.fingerprint, record.state).run();
      return changed(result);
    },

    async transition(orderId, from, to) {
      const result = await db.prepare(`
        UPDATE b2b_export_ledger SET state = ?, updated_at = datetime('now')
        WHERE order_id = ? AND state = ?
      `).bind(to, orderId, from).run();
      return changed(result);
    }
  };
}

function changed(result) {
  if (!result.success) throw new Error("ledger_unavailable");
  return result.meta.changes === 1;
}
