const db = require("../db");

const TripDocuments = {
  async create({ agencyId, tripId, itemId, uploadedBy, document }) {
    const { rows } = await db.query(
      `INSERT INTO agent_trip_documents (agency_id, trip_id, trip_item_id, uploaded_by_user_id, kind, file_name, content_type, byte_size, sha256, content, source)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'supplier_portal_upload')
       ON CONFLICT (trip_item_id, sha256) DO NOTHING
       RETURNING id, trip_id, trip_item_id, kind, file_name, content_type, byte_size, sha256, source, created_at`,
      [agencyId, tripId, itemId, uploadedBy || null, document.kind, document.fileName, document.contentType, document.byteSize, document.sha256, document.content]
    );
    return rows[0];
  },
  async list(tripId, agencyId) {
    const { rows } = await db.query(
      `SELECT id, trip_id, trip_item_id, kind, file_name, content_type, byte_size, sha256, source, created_at
         FROM agent_trip_documents WHERE trip_id=$1 AND agency_id=$2 ORDER BY created_at DESC`, [tripId, agencyId]
    );
    return rows;
  },
  async get(documentId, tripId, agencyId) {
    const { rows } = await db.query(
      `SELECT id, trip_id, trip_item_id, kind, file_name, content_type, byte_size, sha256, source, content, created_at
         FROM agent_trip_documents WHERE id=$1 AND trip_id=$2 AND agency_id=$3`, [documentId, tripId, agencyId]
    );
    return rows[0] || null;
  },
};

module.exports = { TripDocuments };
