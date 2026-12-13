// WhatsApp Cloud API client. All outbound traffic is consent/window checked by
// the identity service before a request reaches Meta. This module never logs tokens.
const DEFAULT_GRAPH_BASE = "https://graph.facebook.com";

function makeError(message, code, { status = null, outcomeUnknown = false, details = null } = {}) {
  return Object.assign(new Error(message), { code, status, outcomeUnknown, details });
}

function createWhatsAppClient({ env = process.env, fetchImpl = globalThis.fetch, timeoutMs = 15000, baseUrl = DEFAULT_GRAPH_BASE } = {}) {
  function config() {
    const token = env.WHATSAPP_ACCESS_TOKEN;
    const phoneNumberId = env.WHATSAPP_PHONE_NUMBER_ID;
    const version = env.WHATSAPP_GRAPH_API_VERSION;
    if (!token || !phoneNumberId || !/^v\d+\.\d+$/.test(String(version || ""))) {
      throw makeError("WhatsApp Cloud API is not configured. Set the access token, phone-number ID and verified Graph API version.", "WHATSAPP_NOT_CONFIGURED");
    }
    return { token, phoneNumberId, version };
  }

  async function request(path, { method = "POST", body, form, signal } = {}) {
    const c = config();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const abort = () => controller.abort();
    if (signal) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener("abort", abort, { once: true });
    }
    const headers = { Authorization: `Bearer ${c.token}` };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    let response;
    try {
      response = await fetchImpl(`${baseUrl}/${c.version}/${c.phoneNumberId}/${path}`, {
        method, headers, body: form || (body !== undefined ? JSON.stringify(body) : undefined), signal: controller.signal,
      });
    } catch (err) {
      throw makeError(controller.signal.aborted ? "WhatsApp request was interrupted or timed out; delivery may be unknown." : "Could not reach WhatsApp Cloud API; delivery may be unknown.",
        controller.signal.aborted ? "WHATSAPP_TIMEOUT" : "WHATSAPP_NETWORK", { outcomeUnknown: true });
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener("abort", abort);
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const detail = data.error && data.error.message ? String(data.error.message).slice(0, 300) : `HTTP ${response.status}`;
      throw makeError(`WhatsApp Cloud API rejected the request: ${detail}`, "WHATSAPP_API_ERROR", {
        status: response.status,
        // 5xx may happen after Meta accepted the message; never auto-retry those.
        outcomeUnknown: response.status >= 500,
        details: { errorCode: data.error && data.error.code ? String(data.error.code) : null },
      });
    }
    if (path === "messages" && !(data.messages && data.messages[0] && data.messages[0].id)) {
      throw makeError("WhatsApp accepted the HTTP request but returned no message ID; delivery is unknown.", "WHATSAPP_BAD_RESPONSE", { outcomeUnknown: true });
    }
    return data;
  }

  function envelope(to, type, content) {
    if (!to || !/^\d{7,20}$/.test(String(to))) throw makeError("A valid WhatsApp wa_id is required.", "WHATSAPP_INVALID_RECIPIENT");
    return { messaging_product: "whatsapp", recipient_type: "individual", to: String(to), type, [type]: content };
  }

  async function sendText({ to, text, signal }) {
    const body = String(text || "").trim();
    if (!body || body.length > 4096) throw makeError("WhatsApp text must contain 1–4096 characters.", "WHATSAPP_INVALID_TEXT");
    return request("messages", { body: envelope(to, "text", { body, preview_url: false }), signal });
  }

  async function sendInteractive({ to, interactive, signal }) {
    if (!interactive || !["button", "list", "flow"].includes(interactive.type)) throw makeError("Unsupported WhatsApp interactive message.", "WHATSAPP_INVALID_INTERACTIVE");
    return request("messages", { body: envelope(to, "interactive", interactive), signal });
  }

  async function sendTemplate({ to, name, language = "en", components = [], signal }) {
    if (!/^[a-z0-9_]{2,512}$/.test(String(name || ""))) throw makeError("A valid approved WhatsApp template name is required.", "WHATSAPP_INVALID_TEMPLATE");
    return request("messages", { body: envelope(to, "template", { name, language: { code: language }, ...(components.length ? { components } : {}) }), signal });
  }

  async function sendFlow({ to, flowId, body, cta = "Continue", header, footer, flowToken, flowActionPayload, signal }) {
    if (!/^\d+$/.test(String(flowId || ""))) throw makeError("A valid published WhatsApp Flow ID is required.", "WHATSAPP_INVALID_FLOW");
    const interactive = {
      type: "flow",
      ...(header ? { header: { type: "text", text: String(header).slice(0, 60) } } : {}),
      body: { text: String(body || "Please continue in the secure form.").slice(0, 1024) },
      ...(footer ? { footer: { text: String(footer).slice(0, 60) } } : {}),
      action: { name: "flow", parameters: {
        flow_message_version: "3", flow_id: String(flowId), flow_cta: String(cta).slice(0, 20),
        ...(flowToken ? { flow_token: String(flowToken).slice(0, 512) } : {}),
        ...(flowActionPayload ? { flow_action: "navigate", flow_action_payload: flowActionPayload } : {}),
      } },
    };
    return sendInteractive({ to, interactive, signal });
  }

  async function sendDocument({ to, buffer, filename, mimeType = "application/pdf", caption, signal }) {
    if (!Buffer.isBuffer(buffer) || !buffer.length || buffer.length > 16 * 1024 * 1024) throw makeError("WhatsApp document must be a non-empty file no larger than 16 MiB.", "WHATSAPP_INVALID_DOCUMENT");
    if (!/^application\/(pdf|vnd\.openxmlformats-officedocument\.[a-z]+)$/.test(mimeType)) throw makeError("Unsupported WhatsApp document MIME type.", "WHATSAPP_INVALID_DOCUMENT");
    const form = new FormData();
    form.set("messaging_product", "whatsapp");
    form.set("type", mimeType);
    form.set("file", new Blob([buffer], { type: mimeType }), String(filename || "document.pdf").replace(/[\r\n"\\/]/g, "_").slice(0, 120));
    const uploaded = await request("media", { form, signal });
    if (!uploaded.id) throw makeError("WhatsApp media upload returned no media ID.", "WHATSAPP_MEDIA_UPLOAD_FAILED", { outcomeUnknown: true });
    return request("messages", { body: envelope(to, "document", { id: uploaded.id, filename: String(filename || "document.pdf").slice(0, 120), ...(caption ? { caption: String(caption).slice(0, 1024) } : {}) }), signal });
  }

  return { sendText, sendInteractive, sendTemplate, sendFlow, sendDocument };
}

module.exports = { createWhatsAppClient, DEFAULT_GRAPH_BASE };
