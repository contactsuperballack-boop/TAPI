const express = require("express");
const db = require("../db");
const { createHumanSupportService } = require("../services/humanSupportService");
const { createWhatsAppOutbound } = require("../services/whatsappOutbound");
const { ApiError } = require("../domain/errors");

function createSupportDeskRouter({ database = db, supportService = createHumanSupportService({ db: database }), outbound = createWhatsAppOutbound({ db: database }) } = {}) {
  const router = express.Router();
  router.use((req, res, next) => {
    if (req.principal.type !== "session" || !req.principal.userId) return next(new ApiError("FORBIDDEN", 403, "Staff session required", "Sign in with an agency staff account to use the Support Desk."));
    next();
  });
  const bad = (detail) => new ApiError("VALIDATION_ERROR", 400, "Invalid request", detail);
  const agency = (req) => req.tenant.agencyId;
  const actor = (req) => req.principal.userId || null;

  async function assertCanManageTicket(req, ticketId) {
    const { rows } = await database.query(
      `SELECT c.assigned_agent_id,c.owner_type FROM support_tickets t JOIN channel_conversations c ON c.id=t.conversation_id WHERE t.id=$1 AND t.agency_id=$2`,
      [ticketId, agency(req)]
    );
    if (!rows[0]) throw new ApiError("NOT_FOUND", 404, "Not found", "Support ticket not found.");
    if (req.principal.role !== "admin" && rows[0].assigned_agent_id !== actor(req)) {
      throw new ApiError("FORBIDDEN", 403, "Not assigned", "Only the assigned consultant or an agency admin can release or resolve this conversation.");
    }
    return rows[0];
  }

  router.get("/", async (req, res, next) => {
    try {
      const status = String(req.query.status || "active");
      if (!["active", "waiting", "assigned", "escalated", "resolved", "all"].includes(status)) throw bad("status must be active, waiting, assigned, escalated, resolved or all");
      const values = [agency(req)];
      let filter = "";
      if (status === "active") filter = "AND t.queue_status IN ('waiting','assigned','escalated')";
      else if (status !== "all") { values.push(status); filter = `AND t.queue_status=$${values.length}`; }
      const { rows } = await database.query(
        `SELECT t.id,t.conversation_id,t.user_id,t.trip_id,t.booking_id,t.order_id,t.reason_code,t.priority,t.queue_status,t.ai_summary,t.created_at,t.resolved_at,
                c.channel,c.owner_type,c.assigned_agent_id,c.customer_window_expires_at,c.last_message_at,
                ci.wa_id,ci.phone_e164,u.full_name AS assigned_agent_name,
                lm.body_text AS last_message,lm.sender_type AS last_sender
           FROM support_tickets t JOIN channel_conversations c ON c.id=t.conversation_id
           LEFT JOIN channel_identities ci ON ci.id=c.channel_identity_id
           LEFT JOIN users u ON u.id=c.assigned_agent_id
           LEFT JOIN LATERAL (SELECT body_text,sender_type FROM channel_messages WHERE conversation_id=c.id ORDER BY created_at DESC LIMIT 1) lm ON true
          WHERE t.agency_id=$1 ${filter}
          ORDER BY CASE t.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, t.created_at DESC LIMIT 100`, values
      );
      res.json({ tickets: rows });
    } catch (err) { next(err); }
  });

  router.get("/agents", async (req, res, next) => {
    try {
      const { rows } = await database.query(
        `SELECT m.user_id,u.full_name,m.role FROM memberships m JOIN users u ON u.id=m.user_id
          WHERE m.agency_id=$1 AND m.status='active' AND m.role IN ('admin','agent') ORDER BY u.full_name`, [agency(req)]
      );
      res.json({ agents: rows.map((r) => ({ userId: r.user_id, fullName: r.full_name, role: r.role })) });
    } catch (err) { next(err); }
  });

  router.get("/:ticketId", async (req, res, next) => {
    try {
      const { rows } = await database.query(
        `SELECT t.*,c.channel,c.owner_type,c.assigned_agent_id,c.customer_window_expires_at,c.last_message_at,
                ci.wa_id,ci.phone_e164,u.full_name AS customer_name,
                tr.title AS trip_title,tr.status AS trip_status,
                b.status AS booking_status,b.supplier_reference AS booking_reference,
                o.status AS order_status,o.total_price AS order_total,o.currency AS order_currency
           FROM support_tickets t JOIN channel_conversations c ON c.id=t.conversation_id
           LEFT JOIN channel_identities ci ON ci.id=c.channel_identity_id
           LEFT JOIN users u ON u.id=t.user_id
           LEFT JOIN agent_trips tr ON tr.id=t.trip_id AND tr.agency_id=t.agency_id
           LEFT JOIN bookings b ON b.id=t.booking_id AND b.agency_id=t.agency_id
           LEFT JOIN orders o ON o.id=t.order_id AND o.agency_id=t.agency_id
          WHERE t.id=$1 AND t.agency_id=$2`, [req.params.ticketId, agency(req)]
      );
      const ticket = rows[0];
      if (!ticket) throw new ApiError("NOT_FOUND", 404, "Not found", "Support ticket not found.");
      const [messages, notes, handoffs] = await Promise.all([
        database.query(`SELECT m.id,m.direction,m.sender_type,m.message_type,m.body_text,m.payload_json,m.created_at,
          (SELECT e.status_stage FROM channel_message_events e WHERE e.wa_message_id=m.wa_message_id ORDER BY e.occurred_at DESC LIMIT 1) AS delivery_status
          FROM channel_messages m WHERE m.conversation_id=$1 ORDER BY m.created_at ASC LIMIT 300`, [ticket.conversation_id]),
        database.query(`SELECT n.id,n.note_text,n.created_at,u.full_name AS author_name FROM support_ticket_notes n LEFT JOIN users u ON u.id=n.author_user_id WHERE n.ticket_id=$1 ORDER BY n.created_at ASC`, [ticket.id]),
        database.query(`SELECT h.id,h.from_owner,h.to_owner,h.actor_id,h.reason,h.summary_snapshot,h.created_at,u.full_name AS actor_name FROM conversation_handoffs h LEFT JOIN users u ON u.id=h.actor_id WHERE h.conversation_id=$1 ORDER BY h.created_at ASC`, [ticket.conversation_id]),
      ]);
      res.json({ ticket, messages: messages.rows, notes: notes.rows, handoffs: handoffs.rows });
    } catch (err) { next(err); }
  });

  router.post("/:ticketId/assign", async (req, res, next) => {
    try {
      const agentUserId = req.body && req.body.agentUserId || actor(req);
      if (!agentUserId) throw bad("agentUserId is required");
      const assignment = await supportService.assignTicket({ agencyId: agency(req), ticketId: req.params.ticketId, agentUserId, assignedBy: actor(req) });
      res.status(201).json({ assignment });
    } catch (err) { next(err); }
  });

  router.post("/:ticketId/takeover", async (req, res, next) => {
    try {
      const found = await database.query(`SELECT conversation_id FROM support_tickets WHERE id=$1 AND agency_id=$2 AND queue_status IN ('waiting','assigned','escalated')`, [req.params.ticketId, agency(req)]);
      if (!found.rows[0]) throw new ApiError("NOT_FOUND", 404, "Not found", "Support ticket not found.");
      const ticket = await supportService.takeOverConversation({
        agencyId: agency(req), conversationId: found.rows[0].conversation_id,
        ticketId: req.params.ticketId, actorId: actor(req), agentUserId: actor(req),
        reasonCode: "consultant_takeover", summary: req.body && req.body.summary || null,
      });
      res.json({ ticket });
    } catch (err) { next(err); }
  });

  router.post("/:ticketId/release", async (req, res, next) => {
    try { await assertCanManageTicket(req, req.params.ticketId); res.json(await supportService.releaseToAi({ agencyId: agency(req), ticketId: req.params.ticketId, actorId: actor(req), reason: "consultant_released_to_ai" })); }
    catch (err) { next(err); }
  });

  router.post("/:ticketId/resolve", async (req, res, next) => {
    try { await assertCanManageTicket(req, req.params.ticketId); res.json(await supportService.resolveTicket({ agencyId: agency(req), ticketId: req.params.ticketId, actorId: actor(req) })); }
    catch (err) { next(err); }
  });

  router.post("/:ticketId/notes", async (req, res, next) => {
    try {
      const note = await supportService.addInternalNote({ agencyId: agency(req), ticketId: req.params.ticketId, authorUserId: actor(req), noteText: req.body && req.body.noteText });
      res.status(201).json({ note });
    } catch (err) { next(err); }
  });

  router.post("/:ticketId/template", async (req, res, next) => {
    try {
      const text = req.body || {};
      if (typeof text.templateName !== "string" || !/^[a-z0-9_]{2,512}$/.test(text.templateName)) throw bad("templateName must be a valid approved template name");
      const components = text.components === undefined ? [] : text.components;
      if (!Array.isArray(components) || components.length > 10 || JSON.stringify(components).length > 10000) throw bad("components must be an array no larger than 10 KB");
      await assertCanManageTicket(req, req.params.ticketId);
      const found = await database.query(`SELECT conversation_id FROM support_tickets WHERE id=$1 AND agency_id=$2`, [req.params.ticketId, agency(req)]);
      if (!found.rows[0]) throw new ApiError("NOT_FOUND", 404, "Not found", "Support ticket not found.");
      const sent = await outbound.sendTransactionalTemplate({ agencyId: agency(req), conversationId: found.rows[0].conversation_id,
        templateName: text.templateName, language: String(text.language || "en").slice(0, 16), components, actorId: actor(req), actorRole: req.principal.role });
      if (sent.status !== "sent") throw new ApiError("WHATSAPP_OWNERSHIP_CHANGED", 409, "Message not sent", "Conversation ownership or assignment changed before the template could be sent. Refresh the conversation.");
      res.status(201).json({ message: sent });
    } catch (err) { next(err); }
  });

  router.post("/:ticketId/reply", async (req, res, next) => {
    try {
      const text = String(req.body && req.body.text || "").trim();
      if (!text || text.length > 4096) throw bad("text must contain 1–4096 characters");
      const { rows } = await database.query(`SELECT conversation_id FROM support_tickets WHERE id=$1 AND agency_id=$2`, [req.params.ticketId, agency(req)]);
      if (!rows[0]) throw new ApiError("NOT_FOUND", 404, "Not found", "Support ticket not found.");
      const sent = await outbound.sendHumanText({ agencyId: agency(req), conversationId: rows[0].conversation_id, actorId: actor(req), actorRole: req.principal.role, text });
      if (sent.status !== "sent") throw new ApiError("WHATSAPP_OWNERSHIP_CHANGED", 409, "Message not sent", "Conversation ownership or assignment changed before the message could be sent. Refresh the conversation.");
      res.status(201).json({ message: sent });
    } catch (err) { next(err); }
  });

  return router;
}

module.exports = createSupportDeskRouter();
module.exports.createSupportDeskRouter = createSupportDeskRouter;
