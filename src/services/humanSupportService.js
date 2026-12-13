const getDefaultDb = () => require("../db");
const { redactFreeText } = require("../agent/piiBoundary");

function createHumanSupportService({ db = null, now = () => new Date(), sendTimeoutMs = 10_000 } = {}) {
  db = db || getDefaultDb();
  async function escalateToHuman({ agencyId, conversationId, reasonCode, priority = "normal", summary = null, actorId = null, bookingId = null, orderId = null }) {
    return db.withTransaction(async (q) => {
      const conversation = (await q.query(
        `SELECT id,agency_id,user_id,active_trip_id,owner_type,status FROM channel_conversations
          WHERE id=$1 AND agency_id=$2 FOR UPDATE`, [conversationId, agencyId]
      )).rows[0];
      if (!conversation || conversation.status !== "open") throw Object.assign(new Error("Open conversation not found"), { code: "CONVERSATION_NOT_FOUND" });
      const active = (await q.query(
        `SELECT * FROM support_tickets WHERE conversation_id=$1 AND queue_status IN ('waiting','assigned','escalated') FOR UPDATE`, [conversationId]
      )).rows[0];
      const ticket = active || (await q.query(
        `INSERT INTO support_tickets (agency_id,conversation_id,user_id,trip_id,booking_id,order_id,reason_code,priority,queue_status,ai_summary)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'waiting',$9) RETURNING *`,
        [agencyId, conversationId, conversation.user_id, conversation.active_trip_id, bookingId, orderId, reasonCode, priority, summary]
      )).rows[0];
      if (conversation.owner_type !== "human") {
        await q.query(`UPDATE channel_conversations SET owner_type='human',assigned_agent_id=NULL,ownership_version=ownership_version+1,updated_at=$2 WHERE id=$1`, [conversationId, now()]);
        await q.query(
          `INSERT INTO conversation_handoffs (conversation_id,ticket_id,from_owner,to_owner,actor_id,reason,summary_snapshot)
           VALUES ($1,$2,'ai','human',$3,$4,$5)`, [conversationId, ticket.id, actorId, reasonCode, summary]
        );
      }
      return ticket;
    });
  }

  async function assignTicket({ agencyId, ticketId, agentUserId, assignedBy }) {
    return db.withTransaction(async (q) => {
      const ticket = (await q.query(
        `SELECT t.*,c.id AS conversation_id,c.owner_type FROM support_tickets t JOIN channel_conversations c ON c.id=t.conversation_id
          WHERE t.id=$1 AND t.agency_id=$2 AND t.queue_status <> 'resolved' FOR UPDATE OF t,c`, [ticketId, agencyId]
      )).rows[0];
      if (!ticket) throw Object.assign(new Error("Active support ticket not found"), { code: "TICKET_NOT_FOUND" });
      const staff = (await q.query(
        `SELECT 1 FROM memberships WHERE user_id=$1 AND agency_id=$2 AND status='active' AND role IN ('admin','agent')`, [agentUserId, agencyId]
      )).rows[0];
      if (!staff) throw Object.assign(new Error("Agent is not active staff in this agency"), { code: "AGENT_NOT_AUTHORIZED" });
      await q.query(`UPDATE support_assignments SET status='released',released_at=$2 WHERE ticket_id=$1 AND status='active'`, [ticketId, now()]);
      const assignment = (await q.query(
        `INSERT INTO support_assignments (ticket_id,agent_user_id,assigned_by) VALUES ($1,$2,$3) RETURNING *`, [ticketId, agentUserId, assignedBy || null]
      )).rows[0];
      await q.query(`UPDATE support_tickets SET queue_status='assigned' WHERE id=$1`, [ticketId]);
      if (ticket.owner_type !== "human") {
        await q.query(
          `INSERT INTO conversation_handoffs (conversation_id,ticket_id,from_owner,to_owner,actor_id,reason,summary_snapshot)
           VALUES ($1,$2,'ai','human',$3,'consultant_assigned',$4)`, [ticket.conversation_id, ticketId, assignedBy || null, ticket.ai_summary || null]
        );
      }
      await q.query(`UPDATE channel_conversations SET owner_type='human',assigned_agent_id=$2,
        ownership_version=ownership_version+CASE WHEN owner_type='human' THEN 0 ELSE 1 END,updated_at=$3 WHERE id=$1`, [ticket.conversation_id, agentUserId, now()]);
      return assignment;
    });
  }

  async function takeOverConversation(args) {
    const ticket = await escalateToHuman({ ...args, reasonCode: args.reasonCode || "human_takeover" });
    if (args.agentUserId) return assignTicket({ agencyId: args.agencyId, ticketId: ticket.id, agentUserId: args.agentUserId, assignedBy: args.actorId });
    return ticket;
  }

  async function addInternalNote({ agencyId, ticketId, authorUserId, noteText }) {
    const text = redactFreeText(String(noteText || "").trim()).slice(0, 5000);
    if (!text) throw Object.assign(new Error("Internal note must contain non-sensitive text"), { code: "INVALID_NOTE" });
    const { rows } = await db.query(
      `INSERT INTO support_ticket_notes (ticket_id,author_user_id,note_text)
       SELECT id,$3,$4 FROM support_tickets WHERE id=$1 AND agency_id=$2 RETURNING *`, [ticketId, agencyId, authorUserId, text]
    );
    if (!rows[0]) throw Object.assign(new Error("Support ticket not found"), { code: "TICKET_NOT_FOUND" });
    return rows[0];
  }

  async function releaseToAi({ agencyId, ticketId, actorId, reason = "human_released_to_ai" }) {
    return db.withTransaction(async (q) => {
      const ticket = (await q.query(
        `SELECT t.*,c.owner_type,c.id AS conversation_id FROM support_tickets t JOIN channel_conversations c ON c.id=t.conversation_id
          WHERE t.id=$1 AND t.agency_id=$2 FOR UPDATE OF t,c`, [ticketId, agencyId]
      )).rows[0];
      if (!ticket) throw Object.assign(new Error("Support ticket not found"), { code: "TICKET_NOT_FOUND" });
      if (ticket.owner_type === "human") {
        await q.query(`UPDATE channel_conversations SET owner_type='ai',assigned_agent_id=NULL,ownership_version=ownership_version+1,updated_at=$2 WHERE id=$1`, [ticket.conversation_id, now()]);
        await q.query(
          `INSERT INTO conversation_handoffs (conversation_id,ticket_id,from_owner,to_owner,actor_id,reason,summary_snapshot)
           VALUES ($1,$2,'human','ai',$3,$4,$5)`, [ticket.conversation_id, ticketId, actorId, reason, ticket.ai_summary]
        );
      }
      await q.query(`UPDATE support_assignments SET status='completed',released_at=$2 WHERE ticket_id=$1 AND status='active'`, [ticketId, now()]);
      await q.query(`UPDATE support_tickets SET queue_status='resolved',resolved_at=$2 WHERE id=$1`, [ticketId, now()]);
      return { released: true, conversationId: ticket.conversation_id, ownerType: "ai" };
    });
  }

  async function resolveTicket({ agencyId, ticketId, actorId }) {
    return releaseToAi({ agencyId, ticketId, actorId, reason: "ticket_resolved" });
  }

  // Hold the conversation row lock only while calling the external channel API. The callback
  // must not write to channel_messages/conversations: doing so on another DB connection while
  // this lock is held can deadlock on the conversation FK/update. Persist the provider result after.
  async function withHumanOwnershipLock({ agencyId, conversationId, actorId, actorRole, send }) {
    if (typeof send !== "function") throw new Error("send callback is required");
    return db.withTransaction(async (q) => {
      const conversation = (await q.query(
        `SELECT owner_type,assigned_agent_id FROM channel_conversations WHERE id=$1 AND agency_id=$2 FOR UPDATE`,
        [conversationId, agencyId]
      )).rows[0];
      if (!conversation || conversation.owner_type !== "human") return { sent: false, reason: "human_ownership_changed" };
      if (actorRole !== "admin" && conversation.assigned_agent_id !== actorId) return { sent: false, reason: "assignment_changed" };
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), sendTimeoutMs);
      try {
        const result = await send({ signal: controller.signal });
        if (controller.signal.aborted) throw Object.assign(new Error("Human outbound send timed out"), { code: "WHATSAPP_SEND_TIMEOUT", outcomeUnknown: true });
        return { sent: true, result };
      } finally { clearTimeout(timer); }
    });
  }

  // Hold the conversation row lock only for the bounded outbound send. A human takeover
  // either wins first (and blocks the AI send) or waits until the already-authorized send ends.
  async function withAiOwnershipLock({ agencyId, conversationId, expectedVersion, send }) {
    if (typeof send !== "function") throw new Error("send callback is required");
    return db.withTransaction(async (q) => {
      const conversation = (await q.query(
        `SELECT owner_type,ownership_version FROM channel_conversations WHERE id=$1 AND agency_id=$2 FOR UPDATE`,
        [conversationId, agencyId]
      )).rows[0];
      if (!conversation || conversation.owner_type !== "ai" || Number(conversation.ownership_version) !== Number(expectedVersion)) {
        return { sent: false, reason: "ownership_changed" };
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), sendTimeoutMs);
      try {
        const result = await send({ signal: controller.signal });
        if (controller.signal.aborted) throw Object.assign(new Error("AI outbound send timed out"), { code: "WHATSAPP_SEND_TIMEOUT", outcomeUnknown: true });
        return { sent: true, result };
      } finally {
        clearTimeout(timer);
      }
    });
  }

  return { escalateToHuman, assignTicket, takeOverConversation, addInternalNote, releaseToAi, resolveTicket, withHumanOwnershipLock, withAiOwnershipLock };
}

module.exports = { createHumanSupportService };
