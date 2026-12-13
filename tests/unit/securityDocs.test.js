// Keeps the written rules honest: the data-rules page must list every table in the policy, and the other pages must exist.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"); const path = require("path");
const { DATA_INVENTORY, RETENTION, COUNTRY_RULES } = require("../../src/domain/dataPolicy");
const read = (f) => fs.readFileSync(path.join(__dirname, "../../docs/security", f), "utf8");

test("all six rule documents and the index exist", () => {
  for (const f of ["README.md", "01_SECURITY_RULES.md", "02_LOGIN_RULES.md", "03_DATA_RULES.md", "04_THREAT_MAP_AND_PENTEST.md", "05_LOCKOUT_AND_RATE_LIMITING.md", "06_PERFORMANCE_LINKS_DESIGN_AUDIT.md"]) assert.ok(read(f).length > 500, f);
});
test("the data rules page lists every inventoried table and every country row from the policy file", () => {
  const doc = read("03_DATA_RULES.md");
  for (const t of DATA_INVENTORY.flatMap((d) => d.tables)) assert.ok(doc.includes("`" + t + "`"), `${t} missing from 03_DATA_RULES.md; regenerate it`);
  for (const code of Object.keys(COUNTRY_RULES)) assert.ok(doc.includes(`| ${code} |`), `${code} missing`);
  assert.ok(doc.includes(`${RETENTION.passportAfterLastTripDays} days after the last trip ends`));
});
test("the lockout page states the numbers the guard actually uses", () => {
  const { DEFAULT_POLICY: p } = require("../../src/services/loginGuard"); const doc = read("05_LOCKOUT_AND_RATE_LIMITING.md");
  assert.ok(doc.includes(`${p.acct_ip.max} failures`) && doc.includes(`${p.acct.max} failures`) && doc.includes(`${p.ip.max} failures`));
});
test("the checklist page covers all 18 items and the README links it", () => {
  const doc = read("07_CHECKLIST_STATUS.md");
  for (let i = 1; i <= 18; i++) assert.ok(new RegExp(`\\n\\| ${i} \\|`).test(doc), `item ${i} missing`);
  for (const name of ["Hide API keys", "SQL injection", "Enable RLS", "Remove sensitive logs", "Test IDOR attacks", "Block field tampering", "Scan git secrets", "Lock admin routes", "Secure server logic", "Trim API responses", "Rate limit APIs", "Secure auth sessions", "Lock storage buckets", "Validate all inputs", "Block unauthenticated routes", "Scan dependencies", "Test user isolation", "Test record access"]) assert.ok(doc.includes(`**${name}**`), name);
  assert.match(read("README.md"), /07_CHECKLIST_STATUS\.md/);
});
