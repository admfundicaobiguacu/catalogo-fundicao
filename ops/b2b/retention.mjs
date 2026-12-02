const DAY_MS = 86400000;
const BATCH_SIZE = 100;
const MAX_BATCHES = 10;

// Intended for a private scheduled Worker. This module has no timer or network route.
export async function purgeAttributions(env, now = Date.now()) {
  if (env.B2B_RETENTION_ENABLED !== "true") return { state: "disabled", deleted: 0 };
  const days = Number(env.B2B_RETENTION_DAYS);
  const db = env.B2B_RETENTION_DB;
  if (!db || env.B2B_RETENTION_POLICY_APPROVED !== "true"
      || !Number.isInteger(days) || days < 1 || days > 90) throw new Error("retention_configuration");

  const cutoff = new Date(now - days * DAY_MS).toISOString().slice(0, 19).replace("T", " ");
  const eligible = () => db.prepare(
    "SELECT COUNT(*) AS total FROM b2b_attributions WHERE created_at <= ?"
  ).bind(cutoff).first();
  const initial = (await eligible()).total;
  if (initial > BATCH_SIZE * MAX_BATCHES) return { state: "review", cutoff, initial, deleted: 0 };

  let deleted = 0;
  for (let batch = 0; batch < MAX_BATCHES && deleted < initial; batch++) {
    const result = await db.prepare(`
      DELETE FROM b2b_attributions WHERE reference_code IN (
        SELECT reference_code FROM b2b_attributions WHERE created_at <= ?
        ORDER BY created_at, reference_code LIMIT ?
      )
    `).bind(cutoff, Math.min(BATCH_SIZE, initial - deleted)).run();
    if (!result.success) throw new Error("retention_unavailable");
    if (result.meta.changes === 0) break;
    deleted += result.meta.changes;
  }
  const remaining = (await eligible()).total;
  return { state: remaining ? "review" : "complete", cutoff, initial, deleted, remaining };
}
