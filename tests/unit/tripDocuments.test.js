const test = require("node:test");
const assert = require("node:assert/strict");
const { validateUpload, sanitizeFileName, publicDocument, MAX_DOCUMENT_BYTES } = require("../../src/domain/tripDocuments");

const pdf = Buffer.from("%PDF-1.7\nfixture", "ascii");
const confirmedFlight = { id: "item-1", kind: "flight", status: "confirmed", confirmation_ref: "PNR123" };

test("document upload accepts a confirmed flight PDF and computes a stable digest", () => {
  const result = validateUpload({ item: confirmedFlight, fileName: "e-ticket.pdf", contentType: "application/pdf", buffer: pdf, kind: "ticket" });
  assert.equal(result.error, undefined);
  assert.equal(result.value.fileName, "e-ticket.pdf");
  assert.equal(result.value.contentType, "application/pdf");
  assert.equal(result.value.byteSize, pdf.length);
  assert.match(result.value.sha256, /^[a-f0-9]{64}$/);
  assert.deepEqual(result.value.content, pdf);
});

test("documents cannot be attached before confirmation or without a supplier reference", () => {
  assert.match(validateUpload({ item: { ...confirmedFlight, status: "ticketing_pending" }, fileName: "x.pdf", contentType: "application/pdf", buffer: pdf, kind: "ticket" }).error, /only be attached after/);
  assert.match(validateUpload({ item: { ...confirmedFlight, confirmation_ref: null }, fileName: "x.pdf", contentType: "application/pdf", buffer: pdf, kind: "ticket" }).error, /confirmation reference/);
});

test("document upload rejects mismatched kind, MIME spoofing, invalid PDF and oversized files", () => {
  const base = { item: confirmedFlight, fileName: "x.pdf", contentType: "application/pdf", buffer: pdf, kind: "ticket" };
  assert.match(validateUpload({ ...base, kind: "hotel_voucher" }).error, /only be attached to hotel/);
  assert.match(validateUpload({ ...base, contentType: "text/plain" }).error, /Only PDF/);
  assert.match(validateUpload({ ...base, buffer: Buffer.from("not a pdf") }).error, /PDF signature/);
  assert.match(validateUpload({ ...base, buffer: Buffer.alloc(MAX_DOCUMENT_BYTES + 1, 65) }).error, /between 8 bytes and 5 MB/);
});

test("file names are made safe for response headers and public metadata never contains bytes", () => {
  assert.equal(sanitizeFileName("../../secret\r\nBcc: x.pdf"), ".._.._secret__Bcc_ x.pdf");
  const doc = publicDocument({ id: "d1", trip_id: "t1", trip_item_id: "i1", kind: "ticket", file_name: "ticket.pdf", content_type: "application/pdf", byte_size: "128", sha256: "a".repeat(64), source: "supplier_portal_upload", created_at: "now", content: Buffer.from("secret") });
  assert.equal(doc.byteSize, 128);
  assert.equal("content" in doc, false);
});
