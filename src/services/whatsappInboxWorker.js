const getDefaultDb = () => require("../db");
const { getFieldCrypto } = require("./fieldCrypto");
const { createWhatsAppIdentityService } = require("./whatsappIdentity");
const { redactFreeText } = require("../agent/piiBoundary");

const WINDOW_MS = 24 * 60 * 60 * 1000;
const LEASE_MS = 5 * 60 * 1000;
const MAX_ATTEMPTS = 8;
const RETRY_BASE_MS = 15_000;

function parseTimestamp(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000) : fallback;
}

function sanitizeWhatsAppText(value) {
  let text = redactFreeText(String(value || ""));
  text = text.replace(/\b(?:cvv|cvc|security code|card security code)\s*(?:is|:|#)?\s*\d{3,4}\b/gi, "[security code removed]");
  text = text.replace(/\b(?:passport(?: number)?|passport no\.?)\s*(?:is|:|#)?\s*[A-Z0-9-]{5,18}\b/gi, "[passport number removed]");
  text = text.replace(/\b(?:credit card|debit card|card)\s*(?:number)?\s*(?:is|:|#)?\s*(?:\d[ -]?){12,19}\b/gi, "[card number removed]");
  return text;
}

function normalizeMessage(message, { linkCodeHash = null } = {}) {
  const type = String(message.type || "text");
  let messageType = "text";
  let body = "";
  let safePayload = { type };
  if (type === "text") {
    const rawText = message.text && message.text.body || "";
    const link = /^LINK\s+(\d{10})$/i.exec(String(rawText).trim());
    if (link) {
      body = "Account-link verification code submitted.";
      safePayload = { type: "text", command: "link", linkCodeHash };
    } else body = rawText;
  }
  else if (type === "interactive") {
    const interactive = message.interactive || {};
    const reply = interactive.button_reply || interactive.list_reply || {};
    if (interactive.nfm_reply) {
      messageType = "flow_response";
      body = "Structured form response received; submitted field values are protected.";
      safePayload = { type: "flow_response", received: true };
    } else {
      messageType = "interactive";
      body = reply.title || "Interactive response received.";
      safePayload = { type: "interactive", replyId: String(reply.id || "").slice(0, 200) };
    }
  } else if (type === "audio") {
    messageType = "audio";
    body = "Audio message received.";
    safePayload = { type: "audio", mediaId: String((message.audio || {}).id || "").slice(0, 200) };
  } else if (["document", "image", "video", "sticker"].includes(type)) {
    messageType = "document";
    body = type === "document" ? "Document received." : `${type} media received.`;
    const media = message[type] || {};
    safePayload = { type, mediaId: String(media.id || "").slice(0, 200), mimeType: String(media.mime_type || "").slice(0, 120) };
  } else {
    body = "Message received.";
  }
  return { messageType, bodyText: sanitizeWhatsAppText(String(body)).slice(0, 4000), payload: safePayload, redactedForLlm: true };
}

function createWhatsAppInboxWorker({
  db = null,
  fieldCrypto = getFieldCrypto(),
  identityService = null,
  now = () => new Date(),
  leaseMs = LEASE_MS,
  maxAttempts = MAX_ATTEMPTS,
} = {}) {
  db = db || getDefaultDb();
  identityService = identityService || createWhatsAppIdentityService({ db });
  async function claimBatch(limit = 25) {
    const { rows } = await db.query(
      `WITH candidates AS (
         SELECT id FROM whatsapp_webhook_inbox
          WHERE dead_lettered_at IS NULL AND (
            (status IN ('pending','failed') AND available_at <= $1)
            OR (status='processing' AND processing_started_at < $1 - ($2 || ' milliseconds')::interval)
          )
          ORDER BY received_at ASC LIMIT $3 FOR UPDATE SKIP LOCKED
       )
       UPDATE whatsapp_webhook_inbox i SET status='processing',attempts=i.attempts+1,processing_started_at=$1
        FROM candidates c WHERE i.id=c.id RETURNING i.*`,
      [now(), leaseMs, Math.max(1, Math.min(100, Number(limit) || 25))]
    );
    return rows;
  }

  async function resolveAgency(phoneNumberId) {
    const { rows } = await db.query(
      `SELECT agency_id FROM whatsapp_phone_numbers WHERE phone_number_id=$1 AND status='active'`, [String(phoneNumberId || "")]
    );
    if (!rows[0]) throw new Error("No active agency mapping for Meta phone_number_id");
    return rows[0].agency_id;
  }

  async function persistStatus(q, status) {
    const stage = ["sent", "delivered", "read", "failed"].includes(status.status) ? status.status : null;
    if (!stage || !status.id) return false;
    const errors = Array.isArray(status.errors) ? status.errors[0] : null;
    const occurredAt = parseTimestamp(status.timestamp, now());
    const { rows } = await q.query(
      `INSERT INTO channel_message_events (wa_message_id,status_stage,error_code,error_detail,occurred_at)
       VALUES ($1,$2,$3,$4,$5) ON CONFLICT (wa_message_id,status_stage) DO NOTHING RETURNING id`,
      [String(status.id), stage, errors && String(errors.code || "").slice(0, 80) || null,
        errors && String(errors.title || errors.message || "").slice(0, 500) || null, occurredAt]
    );
    return rows.length > 0;
  }

  async function persistInbound(agencyId, phoneNumberId, message) {
    const waId = String(message.from || "");
    if (!/^\d{8,15}$/.test(waId) || !message.id) throw new Error("Inbound WhatsApp message is missing a valid sender or message id");
    const rawText = message.text && message.text.body || "";
    const link = /^LINK\s+(\d{10})$/i.exec(String(rawText).trim());
    const linkCodeHash = link ? identityService.codeHash(link[1]) : null;
    const normalized = normalizeMessage(message, { linkCodeHash });
    return db.withTransaction(async (q) => {
      await q.query("SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))", [agencyId, waId]);
      const identity = (await q.query(
        `INSERT INTO channel_identities (agency_id,wa_id,phone_e164)
         VALUES ($1,$2,$3) ON CONFLICT (agency_id,wa_id)
         DO UPDATE SET updated_at=now() RETURNING id,user_id,verification_status`, [agencyId, waId, `+${waId}`]
      )).rows[0];
      let conversation = (await q.query(
        `SELECT * FROM channel_conversations WHERE agency_id=$1 AND channel='whatsapp'
          AND channel_identity_id=$2 AND status='open' ORDER BY last_message_at DESC NULLS LAST LIMIT 1 FOR UPDATE`,
        [agencyId, identity.id]
      )).rows[0];
      if (!conversation) conversation = (await q.query(
        `INSERT INTO channel_conversations (agency_id,user_id,channel_identity_id,channel)
         VALUES ($1,$2,$3,'whatsapp') RETURNING *`, [agencyId, identity.user_id, identity.id]
      )).rows[0];
      const createdAt = parseTimestamp(message.timestamp, now());
      const inserted = (await q.query(
        `INSERT INTO channel_messages (conversation_id,direction,sender_type,wa_message_id,message_type,body_text,payload_json,redacted_for_llm,created_at,route_status)
         VALUES ($1,'inbound','customer',$2,$3,$4,$5::jsonb,true,$6,'pending')
         ON CONFLICT (wa_message_id) WHERE wa_message_id IS NOT NULL DO NOTHING RETURNING *`,
        [conversation.id, String(message.id), normalized.messageType, normalized.bodyText, JSON.stringify(normalized.payload), createdAt]
      )).rows[0];
      if (!inserted) return { duplicate: true, conversation, identity };
      const updated = (await q.query(
        `UPDATE channel_conversations SET user_id=$2,customer_window_expires_at=$3,last_message_at=$4,updated_at=now()
          WHERE id=$1 RETURNING *`, [conversation.id, identity.user_id, new Date(createdAt.getTime() + WINDOW_MS), createdAt]
      )).rows[0];
      return { duplicate: false, conversation: updated, identity, message: inserted, normalized };
    });
  }

  async function processValue(value) {
    const metadata = value.metadata || {};
    const agencyId = await resolveAgency(metadata.phone_number_id);
    const results = [];
    for (const status of value.statuses || []) {
      const inserted = await db.withTransaction((q) => persistStatus(q, status));
      results.push({ kind: "status", inserted });
    }
    for (const message of value.messages || []) {
      const result = await persistInbound(agencyId, metadata.phone_number_id, message);
      results.push({ kind: "message", duplicate: result.duplicate });
      if (result.duplicate) continue;
      // Routing is intentionally a separate durable queue. If the AI/support service is unavailable,
      // this Meta event remains processed while the normalized message stays pending for retry.
      results.push({ kind: "message_persisted", messageId: result.message.id });
    }
    return results;
  }

  async function markProcessed(id) {
    await db.query(`UPDATE whatsapp_webhook_inbox SET status='processed',processed_at=$2,processing_started_at=NULL,last_error=NULL WHERE id=$1`, [id, now()]);
  }

  async function markFailed(row, error) {
    const attempts = Number(row.attempts || 1);
    const terminal = attempts >= maxAttempts;
    const delay = Math.min(60 * 60 * 1000, RETRY_BASE_MS * (2 ** Math.max(0, attempts - 1)));
    await db.query(
      `UPDATE whatsapp_webhook_inbox SET status='failed',processing_started_at=NULL,
         available_at=$2,dead_lettered_at=CASE WHEN $3 THEN $4 ELSE NULL END,last_error=$5 WHERE id=$1`,
      [row.id, new Date(now().getTime() + delay), terminal, now(), String(error && error.message || "Processing failed").slice(0, 500)]
    );
  }

  async function processRow(row) {
    try {
      const encoded = fieldCrypto.decrypt(row.encrypted_payload, `whatsapp-webhook:${row.id}`);
      const raw = Buffer.from(encoded, "base64").toString("utf8");
      const payload = JSON.parse(raw);
      for (const entry of payload.entry || []) {
        for (const change of entry.changes || []) await processValue(change.value || {});
      }
      await markProcessed(row.id);
      return { id: row.id, processed: true };
    } catch (error) {
      await markFailed(row, error);
      return { id: row.id, processed: false, error: String(error.message || "Processing failed").slice(0, 200) };
    }
  }

  async function processBatch(limit = 25) {
    const rows = await claimBatch(limit);
    const results = [];
    for (const row of rows) results.push(await processRow(row));
    return { claimed: rows.length, processed: results.filter((r) => r.processed).length, failed: results.filter((r) => !r.processed).length, results };
  }

  return { claimBatch, processBatch, processRow, processValue, persistInbound, resolveAgency };
}

module.exports = { createWhatsAppInboxWorker, normalizeMessage, sanitizeWhatsAppText, WINDOW_MS, LEASE_MS, MAX_ATTEMPTS };
