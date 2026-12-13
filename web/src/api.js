// Thin client for TAPI's HTTP API. The agency API key lives in memory + sessionStorage
// (cleared when the tab closes). It is an AGENCY credential, not a traveller login.
export class ApiError extends Error {
  constructor(status, body) {
    super((body && (body.detail || body.title)) || `Request failed (${status})`);
    this.status = status;
    this.code = body && body.code;
    this.title = body && body.title;
    this.body = body || {};
  }
}

// Calls that need no credentials: sign-up, sign-in, email verification, password reset.
export function createPublicApi({ baseUrl = "", fetchImpl = (...a) => globalThis.fetch(...a) } = {}) {
  async function post(path, body) {
    let res;
    try { res = await fetchImpl(`${baseUrl}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); }
    catch (_) { throw new ApiError(0, { code: "NETWORK", title: "Network error", detail: "Could not reach the server. Check your connection and try again." }); }
    let data = {}; try { data = await res.json(); } catch (_) { /* empty */ }
    if (!res.ok) throw new ApiError(res.status, data);
    return data;
  }
  return {
    signup: (b) => post("/v1/account/signup", b),
    login: (b) => post("/v1/account/login", b),
    verifyEmail: (token) => post("/v1/account/verify-email", { token }),
    requestReset: (email) => post("/v1/account/password-reset/request", { email }),
    confirmReset: (token, password) => post("/v1/account/password-reset/confirm", { token, password }),
  };
}

// Explicit ages are sent for every child and infant (Duffel requires them); never guessed or defaulted.
export function buildPassengers(p) {
  const adults = Number(p.adults) || 1;
  const childrenAges = (p.childrenAges || []).map(Number);
  const infantAges = (p.infantAges || []).map(Number);
  return {
    adults,
    ...(childrenAges.length ? { children: childrenAges.length, childrenAges } : {}),
    ...(infantAges.length ? { infants: infantAges.length, infantAges } : {}),
  };
}

export function createApi({ baseUrl = "", apiKey, fetchImpl = (...a) => globalThis.fetch(...a), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), pollMs = 1500, maxPolls = 40 }) {
  async function request(method, path, { body, idempotencyKey } = {}) {
    const headers = { Authorization: `Bearer ${apiKey}` };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
    let res;
    try {
      res = await fetchImpl(`${baseUrl}${path}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
    } catch (e) {
      throw new ApiError(0, { code: "NETWORK", title: "Network error", detail: "Could not reach the server. Check your connection and try again." });
    }
    let data = {};
    try { data = await res.json(); } catch (_) { /* empty body */ }
    if (!res.ok) throw new ApiError(res.status, data);
    return data;
  }

  async function search(kind, body, onTick) {
    const s = await request("POST", `/v1/${kind}/search`, { body });
    for (let i = 0; i < maxPolls; i++) {
      const r = await request("GET", `/v1/${kind}/search/${s.searchId}`);
      if (r.status === "completed") return r;
      if (r.status === "failed") throw new ApiError(502, { code: "SEARCH_FAILED", title: "Search failed", detail: "The supplier could not complete this search. Try different dates or airports." });
      if (onTick) onTick(i + 1);
      await sleep(pollMs);
    }
    throw new ApiError(504, { code: "SEARCH_TIMEOUT", title: "Search is taking too long", detail: "Try again in a moment." });
  }

  return {
    request,
    ping: () => request("GET", "/v1/account/me"),
    listTrips: () => request("GET", "/v1/trips").then((r) => r.trips),
    createTrip: (b) => request("POST", "/v1/trips", { body: b }),
    getTrip: (id) => request("GET", `/v1/trips/${id}`),
    patchTrip: (id, b) => request("PATCH", `/v1/trips/${id}`, { body: b }),
    events: (id) => request("GET", `/v1/trips/${id}/events`).then((r) => r.events),
    listTripDocuments: (id) => request("GET", `/v1/trips/${id}/documents`).then((r) => r.documents),
    getFundPlan: (id) => request("GET", `/v1/trips/${id}/fund-plan`).then((r) => r.plan),
    saveFundPlan: (id, b) => request("POST", `/v1/trips/${id}/fund-plan`, { body: b }).then((r) => r.plan),
    fundPlanCheckIn: (id, actualSaved) => request("POST", `/v1/trips/${id}/fund-plan/check-in`, { body: { actualSaved } }),
    async uploadTripDocument(tripId, itemId, file, kind) {
      let res;
      try { res = await fetchImpl(`${baseUrl}/v1/trips/${tripId}/items/${itemId}/documents`, { method: "POST", headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/pdf", "X-File-Name": encodeURIComponent(file.name), "X-Document-Kind": kind }, body: file }); }
      catch (_) { throw new ApiError(0, { code: "NETWORK", title: "Network error", detail: "Could not upload the document. Check your connection and try again." }); }
      let data = {}; try { data = await res.json(); } catch (_) {}
      if (!res.ok) throw new ApiError(res.status, data);
      return data.document;
    },
    async downloadTripDocument(tripId, documentId) {
      let res;
      try { res = await fetchImpl(`${baseUrl}/v1/trips/${tripId}/documents/${documentId}/download`, { headers: { Authorization: `Bearer ${apiKey}` } }); }
      catch (_) { throw new ApiError(0, { code: "NETWORK", title: "Network error", detail: "Could not download the document. Check your connection and try again." }); }
      if (!res.ok) { let data = {}; try { data = await res.json(); } catch (_) {} throw new ApiError(res.status, data); }
      return res.blob();
    },
    messages: (id) => request("GET", `/v1/trips/${id}/messages`),
    sendMessage: (id, message) => request("POST", `/v1/trips/${id}/messages`, { body: { message } }),
    addItem: (id, kind, offerId) => request("POST", `/v1/trips/${id}/items`, { body: { kind, offerId } }),
    createFxQuote: (body) => request("POST", "/v1/fx/quotes", { body }),
    // Approve exactly the supplier price and, when needed, the locked NGN total.
    approve: (tripId, item, { clientConsent, fulfilment, travellerNote, fxQuote } = {}) => request("POST", `/v1/trips/${tripId}/items/${item.id}/approve`, { body: { confirm: true, acknowledgedPrice: Number(item.quoted_price), currency: item.currency, ...(fxQuote ? { fxQuoteId: fxQuote.quoteId, acknowledgedCustomerTotal: fxQuote.customerTotal, customerCurrency: fxQuote.quoteCurrency } : {}), ...(clientConsent ? { clientConsent: true } : {}), ...(fulfilment ? { fulfilment } : {}), ...(travellerNote ? { travellerNote } : {}) } }),
    resolveItem: (tripId, itemId, b) => request("POST", `/v1/trips/${tripId}/items/${itemId}/resolve`, { body: b }),
    cancelRequest: (tripId, itemId) => request("POST", `/v1/trips/${tripId}/items/${itemId}/cancel-request`),
    listCases: (scope) => request("GET", `/v1/ops?scope=${scope}`),
    getCase: (id) => request("GET", `/v1/ops/${id}`),
    claimCase: (id) => request("POST", `/v1/ops/${id}/claim`),
    releaseCase: (id) => request("POST", `/v1/ops/${id}/release`),
    noteCase: (id, note) => request("POST", `/v1/ops/${id}/note`, { body: { note } }),
    resolveCase: (id, b) => request("POST", `/v1/ops/${id}/resolve`, { body: b }),
    listRequests: (scope) => request("GET", `/v1/fulfilment?scope=${scope}`).then((r) => r.requests),
    claimRequest: (id) => request("POST", `/v1/fulfilment/${id}/claim`),
    releaseRequest: (id) => request("POST", `/v1/fulfilment/${id}/release`),
    revealTraveller: (id) => request("POST", `/v1/fulfilment/${id}/reveal`),
    completeRequest: (id, b) => request("POST", `/v1/fulfilment/${id}/complete`, { body: b }),
    declineRequest: (id, reason) => request("POST", `/v1/fulfilment/${id}/decline`, { body: { reason } }),
    repriceRequest: (id, b) => request("POST", `/v1/fulfilment/${id}/reprice`, { body: b }),
    createOrder: (bookingIds) => request("POST", "/v1/orders", { body: { bookingIds }, idempotencyKey: `ui-order-${bookingIds.slice().sort().join("-")}` }),
    getOrder: (orderId) => request("GET", `/v1/orders/${orderId}`),
    payOrder: (orderId, customerEmail, callbackUrl) => request("POST", `/v1/orders/${orderId}/pay`, { body: { customerEmail, callbackUrl }, idempotencyKey: `ui-pay-${orderId}` }),
    book: (tripId, itemId, approvalId) => request("POST", `/v1/trips/${tripId}/items/${itemId}/book`, { body: { approvalId }, idempotencyKey: `ui-book-${approvalId}` }),
    startPrepaymentCheckout: (tripId, itemId, approvalId) => request("POST", `/v1/trips/${tripId}/items/${itemId}/checkout`, { body: { approvalId }, idempotencyKey: `ui-prepayment-${approvalId}` }),
    refresh: (tripId, itemId) => request("POST", `/v1/trips/${tripId}/items/${itemId}/refresh`),
    me: () => request("GET", "/v1/account/me"),
    logout: () => request("POST", "/v1/account/logout"),
    resendVerification: () => request("POST", "/v1/account/resend-verification"),
    myProfile: () => request("GET", "/v1/travelers/me"),
    updateMyProfile: (b) => request("PATCH", "/v1/travelers/me", { body: b }),
    letsfgStatus: () => request("GET", "/v1/account/letsfg/status"),
    startLetsFGConnect: () => request("POST", "/v1/account/letsfg/connect", { body: {} }),
    letsfgTools: () => request("GET", "/v1/account/letsfg/tools"),
    letsfgProbeSearch: (b) => request("POST", "/v1/account/letsfg/probe-search", { body: b }),
    disconnectLetsFG: () => request("POST", "/v1/account/letsfg/disconnect", { body: {} }),
    updateTraveler: (id, b) => request("PATCH", `/v1/travelers/${id}`, { body: b }),
    listStaff: () => request("GET", "/v1/staff").then((r) => r.staff),
    listSupportTickets: (status = "active") => request("GET", `/v1/support?status=${encodeURIComponent(status)}`).then((r) => r.tickets),
    listSupportAgents: () => request("GET", "/v1/support/agents").then((r) => r.agents),
    getSupportTicket: (id) => request("GET", `/v1/support/${id}`),
    assignSupportTicket: (id, agentUserId) => request("POST", `/v1/support/${id}/assign`, { body: { agentUserId } }),
    takeoverSupportTicket: (id, summary) => request("POST", `/v1/support/${id}/takeover`, { body: { summary } }),
    releaseSupportTicket: (id) => request("POST", `/v1/support/${id}/release`),
    resolveSupportTicket: (id) => request("POST", `/v1/support/${id}/resolve`),
    addSupportNote: (id, noteText) => request("POST", `/v1/support/${id}/notes`, { body: { noteText } }),
    sendSupportReply: (id, text) => request("POST", `/v1/support/${id}/reply`, { body: { text } }),
    sendSupportTemplate: (id, templateName, components = [], language = "en") => request("POST", `/v1/support/${id}/template`, { body: { templateName, components, language } }),
    inviteStaff: (b) => request("POST", "/v1/staff", { body: b }),
    setStaffStatus: (membershipId, status) => request("PATCH", `/v1/staff/${membershipId}`, { body: { status } }),
    listTravelers: () => request("GET", "/v1/travelers").then((r) => r.travelers),
    createTraveler: (b) => request("POST", "/v1/travelers", { body: b }),
    searchFlights: async (p, onTick) => {
      const body = {
        origin: p.origin.toUpperCase(), destination: p.destination.toUpperCase(), departDate: p.departDate,
        ...(p.returnDate ? { returnDate: p.returnDate } : {}), passengers: buildPassengers(p),
      };
      const started = await request("POST", "/v1/flights/search/multi", { body });
      for (let i = 0; i < maxPolls; i++) {
        const result = await request("GET", `/v1/flights/search/multi/${started.groupId}`);
        if (result.status === "completed") return result;
        if (result.status === "failed") throw new ApiError(502, { code: "ALL_SUPPLIERS_FAILED", title: "Flight search failed", detail: "None of the enabled suppliers could complete this search. Check your supplier connection or try again." });
        if (onTick) onTick(i + 1);
        await sleep(pollMs);
      }
      throw new ApiError(504, { code: "SEARCH_TIMEOUT", title: "Flight search is taking too long", detail: "Some suppliers may still be processing. Retry the search shortly." });
    },
    searchHotels: (p, onTick) => search("hotels", {
      destination: p.destination, checkIn: p.checkIn, checkOut: p.checkOut, guests: { adults: Number(p.adults) || 1 }, rooms: Number(p.rooms) || 1,
    }, onTick),
  };
}
