// Scheduled deletion of data past its retention period (see domain/dataPolicy.js). Dry run by default: it only counts.
// Financial records are never touched here. `db` needs query(text, params).
const { retentionFromEnv } = require("../domain/dataPolicy");

const cutoff = (now, days) => new Date(now.getTime() - days * 86_400_000);

function buildRules(policy, now) {
  const rules = [
    { id: "email_tokens", label: "Used or expired email tokens", where: `FROM user_tokens WHERE (used_at IS NOT NULL OR expires_at < $1) AND created_at < $1`, table: "user_tokens", op: "delete", params: [cutoff(now, policy.emailTokenDays)] },
    { id: "sessions", label: "Ended sign-in sessions", where: `FROM user_sessions WHERE (revoked_at IS NOT NULL OR expires_at < $1) AND COALESCE(revoked_at, expires_at) < $1`, table: "user_sessions", op: "delete", params: [cutoff(now, policy.sessionDays)] },
    { id: "auth_throttles", label: "Idle sign-in lockout counters", where: `FROM auth_throttles WHERE updated_at < $1 AND (locked_until IS NULL OR locked_until < $2) AND (trusted_until IS NULL OR trusted_until < $2)`, table: "auth_throttles", op: "delete", params: [cutoff(now, policy.throttleDays), now] },
    { id: "oauth_states", label: "Expired OAuth handshake states", where: `FROM letsfg_oauth_states WHERE expires_at < $1`, table: "letsfg_oauth_states", op: "delete", params: [cutoff(now, policy.oauthStateDays)] },
    { id: "whatsapp_inbox", label: "Processed WhatsApp webhook payloads", where: `FROM whatsapp_webhook_inbox WHERE processed_at IS NOT NULL AND processed_at < $1`, table: "whatsapp_webhook_inbox", op: "delete", params: [cutoff(now, policy.webhookInboxDays.whatsapp)] },
    { id: "duffel_inbox", label: "Processed supplier webhook payloads", where: `FROM duffel_webhook_inbox WHERE processed_at IS NOT NULL AND processed_at < $1`, table: "duffel_webhook_inbox", op: "delete", params: [cutoff(now, policy.webhookInboxDays.duffel)] },
    { id: "chat_content", label: "Old message text (kept as metadata only)", where: `FROM channel_messages WHERE created_at < $1 AND (body_text IS NOT NULL OR payload_json <> '{}'::jsonb)`, table: "channel_messages", op: "update", set: `body_text = NULL, payload_json = '{}'::jsonb, redacted_for_llm = TRUE`, params: [cutoff(now, policy.chatContentDays)] },
  ];
  if (policy.passportAfterLastTripDays > 0) rules.push({
    id: "passports", label: "Saved passport details past the retention period",
    // A traveller keeps a saved passport while any trip of theirs is undated or ends within the retention window.
    where: `FROM travelers tr WHERE (tr.passport_number_enc IS NOT NULL OR tr.passport_number IS NOT NULL)
              AND NOT EXISTS (SELECT 1 FROM agent_trips t WHERE t.traveler_id = tr.id AND (t.end_date IS NULL OR t.end_date >= ($1::timestamptz)::date))
              AND tr.created_at < $1::timestamptz`,
    table: "travelers tr", op: "update", alias: "tr", set: `passport_number_enc = NULL, passport_number = NULL, passport_last4 = NULL, passport_country = NULL, passport_expiry = NULL`, params: [cutoff(now, policy.passportAfterLastTripDays)],
  });
  return rules;
}

function createRetentionService({ db, now = () => new Date(), policy = retentionFromEnv() }) {
  const rules = () => buildRules(policy, now());
  const sqlFor = (r, apply) => {
    if (!apply) return `SELECT count(*)::int AS n ${r.where}`;
    if (r.op === "delete") return `DELETE ${r.where.replace(/^FROM (\w+) WHERE/, "FROM $1 WHERE")}`;
    // UPDATE ... FROM-style conditions are expressed through a key subquery so the SET only touches matching rows.
    const tbl = r.table.split(" ")[0];
    return `UPDATE ${tbl} SET ${r.set} WHERE id IN (SELECT ${r.alias ? r.alias + ".id" : "id"} ${r.where})`;
  };
  return {
    rules,
    // apply=false: report how many rows each rule would remove. apply=true: remove them and report the counts.
    async run({ apply = false } = {}) {
      const report = [];
      for (const r of rules()) {
        const res = await db.query(sqlFor(r, apply), r.params);
        report.push({ id: r.id, label: r.label, rows: apply ? (res.rowCount || 0) : (res.rows && res.rows[0] ? res.rows[0].n : 0), applied: apply });
      }
      return report;
    },
  };
}
module.exports = { createRetentionService, buildRules };
