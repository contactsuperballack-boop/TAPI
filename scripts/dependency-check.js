#!/usr/bin/env node
// Offline dependency hygiene (no network, no advisory database). It checks what the lockfile can prove:
//   - every package comes from the npm registry over https and carries an integrity hash (no git/http/file sources)
//   - install scripts (code that runs on `npm install`) are listed, so a new one stands out
//   - direct dependencies use a version range, never "*", "latest", or a URL
// It does NOT know about vulnerabilities. Run `npm audit --omit=dev --audit-level=high` with network access (CI does).
const fs = require("fs"); const path = require("path");
const ALLOWED_INSTALL_SCRIPTS = new Set(["node_modules/fsevents"]); // macOS-only optional file watcher

function checkDependencies(lock, pkg) {
  const findings = [];
  const add = (level, code, message) => findings.push({ level, code, message });
  const packages = (lock && lock.packages) || {};
  if (!lock || lock.lockfileVersion < 2) add("error", "LOCKFILE_OLD", "package-lock.json is missing or too old; run npm install to regenerate it.");
  for (const [name, p] of Object.entries(packages)) {
    if (!name) continue;
    if (p.resolved && !/^https:\/\/registry\.npmjs\.org\//.test(p.resolved)) add("error", "NON_REGISTRY_SOURCE", `${name} is not resolved from the npm registry over https.`);
    if (p.resolved && !p.integrity) add("error", "NO_INTEGRITY", `${name} has no integrity hash.`);
    if (p.hasInstallScript && !ALLOWED_INSTALL_SCRIPTS.has(name)) add("warn", "INSTALL_SCRIPT", `${name} runs a script at install time; review it, or install with --ignore-scripts.`);
    if (p.deprecated) add("warn", "DEPRECATED", `${name} is deprecated: ${String(p.deprecated).slice(0, 80)}`);
  }
  const direct = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  for (const [name, range] of Object.entries(direct)) {
    if (/^(\*|latest|x|)$/.test(range) || /^(git|http|file|github:)/.test(range) || /\//.test(range) && !/^@/.test(name)) add("error", "LOOSE_RANGE", `${name} uses "${range}"; pin a version range from the registry.`);
  }
  return findings;
}

if (require.main === module) {
  const root = path.join(__dirname, "..");
  const lock = JSON.parse(fs.readFileSync(path.join(root, "package-lock.json"), "utf8")); const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const f = checkDependencies(lock, pkg);
  for (const x of f) console.error(`${x.level.toUpperCase().padEnd(5)} ${x.code}: ${x.message}`);
  const errors = f.filter((x) => x.level === "error").length;
  console.log(`deps:check ${errors ? "failed" : "passed"}: ${Object.keys(lock.packages || {}).length - 1} packages, ${f.filter((x) => x.level === "warn").length} warning(s). Vulnerability scanning needs network: run npm audit.`);
  process.exit(errors ? 1 : 0);
}
module.exports = { checkDependencies };
