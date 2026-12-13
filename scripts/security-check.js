#!/usr/bin/env node
// `npm run security:check` — two jobs, no network, no database:
//   1. scan the source tree for secrets that should never be committed;
//   2. validate the current environment against production rules (set NODE_ENV=production to apply them).
// Exit code 1 on any finding, so it can gate CI and deploys.
const fs = require("fs"); const path = require("path");
const { checkProductionConfig } = require("../src/config/productionChecks");

const ROOT = path.join(__dirname, "..");
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "coverage"]);
const SKIP_EXT = /\.(png|jpe?g|gif|ico|svg|woff2?|zip|lock|map)$|package-lock\.json$/i;
const PATTERNS = [
  ["private key block", /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/],
  ["Paystack live secret key", /\bsk_live_[A-Za-z0-9]{16,}/],
  ["Paystack test secret key", /\bsk_test_[A-Za-z0-9]{16,}/],
  ["Duffel access token", /\bduffel_(?:test|live)_[A-Za-z0-9_-]{20,}/],
  ["AWS access key id", /\bAKIA[0-9A-Z]{16}\b/],
  ["Google API key", /\bAIza[0-9A-Za-z_-]{35}\b/],
  ["Slack token", /\bxox[baprs]-[A-Za-z0-9-]{10,}/],
  ["TAPI API key", /\btapi_(?:live|test)_[A-Za-z0-9]{24,}/],
  ["database URL with a password", /postgres(?:ql)?:\/\/[^:\s/@]+:(?!password\b|postgres\b|pass\b|secret\b|changeme\b|x+\b|<)[^@\s/]{6,}@(?!localhost|127\.0\.0\.1|postgres[:/]|db[:/])/i],
];
const ALLOW = /(example|placeholder|dummy|fake|redacted|xxxx|your[_-])/i;

function* walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(p); else if (!SKIP_EXT.test(e.name)) yield p;
  }
}

// Scan an added line (or any text line) against the secret shapes.
const lineHits = (line) => PATTERNS.filter(([, re]) => re.test(line)).map(([name]) => name).filter(() => !ALLOW.test(line));

// Scan a unified diff (git log -p, git diff --cached): only ADDED lines count. Reports commit, file and line, never the secret.
function scanDiff(diffText) {
  const hits = []; let commit = null, file = null, newLine = 0;
  for (const raw of diffText.split("\n")) {
    if (raw.startsWith("commit ")) { commit = raw.slice(7, 19); continue; }
    if (raw.startsWith("+++ ")) { file = raw.replace(/^\+\+\+ (b\/)?/, ""); continue; }
    const h = raw.match(/^@@ -\d+(?:,\d+)? \+(\d+)/); if (h) { newLine = Number(h[1]) - 1; continue; }
    if (raw.startsWith("+") && !raw.startsWith("+++")) { newLine++; if (file && !/\.env\.example$|package-lock\.json$/.test(file)) for (const name of lineHits(raw.slice(1))) hits.push({ name, commit, file, line: newLine }); }
    else if (!raw.startsWith("-")) newLine++;
  }
  return hits;
}
const { execFileSync } = require("child_process");
const gitOut = (args, cwd = ROOT) => execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 1024 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
// Every commit on every branch: a secret that was committed once and later deleted is still a leaked secret.
function scanHistory(cwd = ROOT) { return scanDiff(gitOut(["log", "--all", "-p", "-U0", "--no-color", "--no-ext-diff"], cwd)); }
// What is about to be committed (used by the pre-commit hook).
function scanStaged(cwd = ROOT) { return scanDiff(gitOut(["diff", "--cached", "-U0", "--no-color", "--no-ext-diff"], cwd)); }

function scan() {
  const hits = [];
  for (const file of walk(ROOT)) {
    if (/\.env\.example$/.test(file)) continue;
    let text; try { text = fs.readFileSync(file, "utf8"); } catch (_) { continue; }
    text.split("\n").forEach((line, i) => {
      for (const [name, re] of PATTERNS) if (re.test(line) && !ALLOW.test(line)) hits.push({ name, file: path.relative(ROOT, file), line: i + 1 }); // never prints the matched text
    });
  }
  return hits;
}

if (require.main === module) {
  const mode = process.argv.includes("--history") ? "history" : process.argv.includes("--staged") ? "staged" : "tree";
  if (mode !== "tree") {
    let found; try { found = mode === "history" ? scanHistory() : scanStaged(); } catch (e) { console.error(`security:check (${mode}) needs a git repository: ${e.message.split("\n")[0]}`); process.exit(2); }
    for (const h of found) console.error(`SECRET  ${h.name}  ${h.commit ? h.commit + "  " : ""}${h.file}:${h.line}`);
    console.log(found.length ? `${mode} scan found ${found.length} secret(s). Rotate them at the provider; removing them from git is not enough.` : `${mode} scan found no secrets.`);
    process.exit(found.length ? 1 : 0);
  }
  const hits = scan(); const issues = checkProductionConfig(process.env);
  for (const h of hits) console.error(`SECRET  ${h.name}  ${h.file}:${h.line}`);
  for (const i of issues) console.error(`${i.level.toUpperCase().padEnd(6)} ${i.code}: ${i.message}`);
  const errors = hits.length + issues.filter((i) => i.level === "error").length;
  console.log(errors ? `security:check found ${errors} problem(s).` : `security:check passed (${issues.filter((i) => i.level === "warn").length} warning(s)).${process.env.NODE_ENV === "production" ? "" : " Set NODE_ENV=production to apply the production rules."}`);
  process.exit(errors ? 1 : 0);
}
module.exports = { scan, scanDiff, scanHistory, scanStaged, PATTERNS };
