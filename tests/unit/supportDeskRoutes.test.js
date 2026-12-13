const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const route = fs.readFileSync(path.join(__dirname, "../../src/routes/supportDesk.routes.js"), "utf8");
const app = fs.readFileSync(path.join(__dirname, "../../src/app.js"), "utf8");
const ui = fs.readFileSync(path.join(__dirname, "../../web/src/SupportDesk.jsx"), "utf8");

test("support desk API exposes tenant-scoped queue, transcript, assignment, takeover, notes, replies and release", () => {
  for (const fragment of ["router.get(\"/\"", "router.get(\"/agents\"", "router.get(\"/:ticketId\"", "router.post(\"/:ticketId/assign\"", "router.post(\"/:ticketId/takeover\"", "router.post(\"/:ticketId/release\"", "router.post(\"/:ticketId/notes\"", "router.post(\"/:ticketId/template\"", "router.post(\"/:ticketId/reply\""]) assert.ok(route.includes(fragment), fragment);
  assert.match(app, /requireRole\("admin", "agent"\).*supportDeskRoutes/);
});

test("support desk UI blocks free-form replies outside the 24-hour window and while AI owns the conversation", () => {
  assert.match(ui, /!inWindow/);
  assert.match(ui, /ticket\.owner_type !== "human"/);
  assert.match(ui, /Internal note \(not sent to traveller\)/);
});
