const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"); const path = require("path");
const ROOT = path.join(__dirname, "../.."); const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");

test("storage: there is no cloud bucket in use; adding a storage SDK fails this test until the bucket checklist is done", () => {
  const pkg = JSON.parse(read("package.json")); const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
  const storage = deps.filter((d) => /^(@aws-sdk\/|aws-sdk$|@google-cloud\/storage|@azure\/storage|minio|cloudinary|multer-s3|firebase|supabase|@supabase)/.test(d));
  assert.deepEqual(storage, [], `A storage SDK (${storage.join(", ")}) was added. Before it ships: private bucket (no public read/list), access only through short-lived signed URLs issued after the trip-access check, server-side encryption, a per-agency key prefix, lifecycle rules matching the retention policy, access logging. Then update docs/security/07 and this test.`);
});
test("documents are PDF-only, size-capped, signature-checked, staff-uploaded, trip-access-checked and served as downloads", () => {
  const trips = read("src/routes/trips.routes.js"), dom = read("src/domain/tripDocuments.js"), mig = read("src/db/migrations/022_trip_documents.sql");
  assert.match(trips, /documents", requireRole\("admin", "agent"\), express\.raw\(\{ type: "application\/pdf", limit: "5mb" \}\)/);
  assert.match(dom, /%PDF-/); assert.match(dom, /MAX_DOCUMENT_BYTES = 5 \* 1024 \* 1024/); assert.match(dom, /replace\(\/\[\^\\w \.\(\)\\-\]\/g, "_"\)/);
  assert.match(mig, /content_type = 'application\/pdf'/); assert.match(mig, /byte_size BETWEEN 8 AND 5242880/);
  const dl = trips.split(/\n(?=router\.)/).find((p) => p.startsWith('router.get("/:tripId/documents/:documentId/download"'));
  assert.ok(dl && /loadTrip\(req\)/.test(dl) && /attachment; filename=/.test(dl) && /nosniff/.test(dl) && /\[\\"\\r\\n\]/.test(dl));
});
test("trip documents are covered by row-level security (they hold passenger names and booking references)", () => {
  assert.match(read("src/db/migrations/039_row_level_security.sql"), /'agent_trip_documents'/);
});

// Wide SELECT / RETURNING * statements can hand a serializer more than it should send. The response guard strips secret-named
// fields as a last line of defence; this ratchet stops the number growing so each new query names its columns.
test("ratchet: the number of SELECT * / RETURNING * statements must not grow", () => {
  const BASELINE = 130; let n = 0; const walk = (d) => fs.readdirSync(path.join(ROOT, d), { withFileTypes: true }).forEach((e) => { const p = `${d}/${e.name}`; if (e.isDirectory()) return e.name === "migrations" ? null : walk(p); if (e.name.endsWith(".js")) n += (read(p).match(/SELECT \*|RETURNING \*|SELECT [a-z]\.\*/g) || []).length; });
  walk("src");
  assert.ok(n <= BASELINE, `${n} wide queries (baseline ${BASELINE}). Name the columns in the new query instead of *.`);
  if (n < BASELINE) console.log(`note: ${BASELINE - n} fewer wide queries; lower BASELINE to ${n}`);
});
test("the response guard is mounted before any route can reply", () => {
  const app = read("src/app.js"); assert.ok(app.indexOf("app.use(responseGuard())") > 0 && app.indexOf("app.use(responseGuard())") < app.indexOf('app.use("/v1/account"'));
});
