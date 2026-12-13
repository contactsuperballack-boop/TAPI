const test = require("node:test");
const assert = require("node:assert/strict");
const { getToolSpecs } = require("../../src/agent/tools");

test("default PFS/MCP assistant exposes flight search but withholds hotel search", () => {
  const names = getToolSpecs({}).map((tool) => tool.name);
  assert.ok(names.includes("search_flights"));
  assert.ok(!names.includes("search_hotels"));
});

test("hotel search remains blocked in sandbox even if the legacy API flag is enabled", () => {
  const names = getToolSpecs({
    LETSFG_LEGACY_DEVELOPER_API_ENABLED: "true",
    LETSFG_ENVIRONMENT: "sandbox",
    LETSFG_API_KEY: "test-key",
  }).map((tool) => tool.name);
  assert.ok(!names.includes("search_hotels"));
});

test("hotel search is exposed only for an explicitly configured non-sandbox legacy lane", () => {
  const names = getToolSpecs({
    LETSFG_LEGACY_DEVELOPER_API_ENABLED: "true",
    LETSFG_ENVIRONMENT: "production",
    LETSFG_API_KEY: "configured",
  }).map((tool) => tool.name);
  assert.ok(names.includes("search_hotels"));
});
