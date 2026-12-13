const crypto = require("crypto");

const MAX_DOCUMENT_BYTES = 5 * 1024 * 1024;
const DOCUMENT_KINDS = new Set(["ticket", "hotel_voucher", "itinerary", "receipt", "other"]);

function sanitizeFileName(value) {
  const name = String(value || "document.pdf").replace(/[\\/\r\n\0]/g, "_").replace(/[^\w .()\-]/g, "_").trim().slice(0, 120);
  return name.toLowerCase().endsWith(".pdf") ? name : `${name || "document"}.pdf`;
}

function validateUpload({ item, fileName, contentType, buffer, kind }) {
  if (!item || item.status !== "confirmed" || !item.confirmation_ref) return { error: "Documents can only be attached after a supplier confirmation reference has been recorded." };
  if (!DOCUMENT_KINDS.has(kind)) return { error: "Choose a supported document type." };
  if (kind === "ticket" && item.kind !== "flight") return { error: "Flight tickets can only be attached to flight items." };
  if (kind === "hotel_voucher" && item.kind !== "hotel") return { error: "Hotel vouchers can only be attached to hotel items." };
  if (contentType !== "application/pdf") return { error: "Only PDF documents are accepted." };
  if (!Buffer.isBuffer(buffer) || buffer.length < 8 || buffer.length > MAX_DOCUMENT_BYTES) return { error: "The PDF must be between 8 bytes and 5 MB." };
  if (buffer.subarray(0, 5).toString("ascii") !== "%PDF-") return { error: "The uploaded file does not have a valid PDF signature." };
  const cleanName = sanitizeFileName(fileName);
  return { value: { kind, fileName: cleanName, contentType: "application/pdf", byteSize: buffer.length, sha256: crypto.createHash("sha256").update(buffer).digest("hex"), content: buffer } };
}

function publicDocument(row) {
  return {
    id: row.id, tripId: row.trip_id, itemId: row.trip_item_id, kind: row.kind,
    fileName: row.file_name, contentType: row.content_type, byteSize: Number(row.byte_size),
    sha256: row.sha256, source: row.source, uploadedAt: row.created_at,
  };
}

module.exports = { MAX_DOCUMENT_BYTES, DOCUMENT_KINDS, sanitizeFileName, validateUpload, publicDocument };
