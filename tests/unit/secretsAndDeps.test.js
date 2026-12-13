const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"); const os = require("os"); const path = require("path");
const { execFileSync } = require("child_process");
const { scanDiff, scanHistory, scanStaged } = require("../../scripts/security-check");
const { checkDependencies } = require("../../scripts/dependency-check");

const FAKE = "sk_live_" + "Zx9Qw8Er7Ty6Ui5Op4As"; // assembled at runtime so this file is not itself a finding
const git = (cwd, ...a) => execFileSync("git", ["-c", "user.email=t@t.test", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...a], { cwd, encoding: "utf8" });
function repo() { const d = fs.mkdtempSync(path.join(os.tmpdir(), "secscan-")); git(d, "init", "-q", "-b", "main"); return d; }

test("scanDiff reads only ADDED lines and reports commit, file and line without printing the secret", () => {
  const diff = ["commit abcdef1234567890", "diff --git a/src/x.js b/src/x.js", "--- a/src/x.js", "+++ b/src/x.js", "@@ -1,2 +10,3 @@", " context", `+const k = "${FAKE}";`, `-const old = "${FAKE}";`].join("\n");
  const hits = scanDiff(diff);
  assert.equal(hits.length, 1); assert.deepEqual([hits[0].commit, hits[0].file, hits[0].line], ["abcdef123456", "src/x.js", 11]); assert.ok(!JSON.stringify(hits).includes("Zx9Qw8"));
});
test("a secret that was committed and later deleted is still found in git history", () => {
  const d = repo();
  fs.writeFileSync(path.join(d, "config.js"), `module.exports = { key: "${FAKE}" };\n`); git(d, "add", "."); git(d, "commit", "-qm", "oops");
  fs.writeFileSync(path.join(d, "config.js"), "module.exports = { key: process.env.KEY };\n"); git(d, "commit", "-qam", "fix");
  const hits = scanHistory(d);
  assert.equal(hits.length, 1); assert.equal(hits[0].file, "config.js"); assert.equal(hits[0].name, "Paystack live secret key");
  assert.ok(!fs.readFileSync(path.join(d, "config.js"), "utf8").includes("sk_live"), "the working tree is clean, yet history still has it");
});
test("a clean history passes, and the pre-commit scan sees only what is staged", () => {
  const d = repo(); fs.writeFileSync(path.join(d, "a.js"), "const x = 1;\n"); git(d, "add", "."); git(d, "commit", "-qm", "ok");
  assert.equal(scanHistory(d).length, 0);
  fs.writeFileSync(path.join(d, "b.js"), `const k = "${FAKE}";\n`); assert.equal(scanStaged(d).length, 0, "unstaged files are not scanned");
  git(d, "add", "b.js"); const staged = scanStaged(d); assert.equal(staged.length, 1); assert.equal(staged[0].file, "b.js");
});
test("example files and obvious placeholders are not flagged", () => {
  assert.equal(scanDiff(["commit aaaaaaaaaaaa", "+++ b/.env.example", "@@ -0,0 +1 @@", `+PAYSTACK_SECRET_KEY=${FAKE}`].join("\n")).length, 0);
  assert.equal(scanDiff(["commit aaaaaaaaaaaa", "+++ b/README.md", "@@ -0,0 +1 @@", "+PAYSTACK_SECRET_KEY=sk_live_your_key_here_replace_me"].join("\n")).length, 0);
});
test("the pre-commit hook exists, is executable and calls the staged scan", () => {
  const p = path.join(__dirname, "../../scripts/hooks/pre-commit"); assert.ok(fs.statSync(p).mode & 0o111); assert.match(fs.readFileSync(p, "utf8"), /security-check\.js --staged/);
});

const lock = (packages) => ({ lockfileVersion: 3, packages: { "": {}, ...packages } });
test("dependency check passes a clean lockfile", () => {
  assert.deepEqual(checkDependencies(lock({ "node_modules/a": { resolved: "https://registry.npmjs.org/a/-/a-1.0.0.tgz", integrity: "sha512-x" } }), { dependencies: { a: "^1.0.0" } }), []);
});
test("dependency check rejects non-registry sources, missing integrity and loose ranges, and flags install scripts", () => {
  const f = checkDependencies(lock({
    "node_modules/g": { resolved: "git+ssh://git@github.com/x/g.git#abc", integrity: "sha512-x" },
    "node_modules/h": { resolved: "http://registry.npmjs.org/h/-/h-1.tgz", integrity: "sha512-x" },
    "node_modules/n": { resolved: "https://registry.npmjs.org/n/-/n-1.tgz" },
    "node_modules/s": { resolved: "https://registry.npmjs.org/s/-/s-1.tgz", integrity: "sha512-x", hasInstallScript: true },
    "node_modules/fsevents": { resolved: "https://registry.npmjs.org/fsevents/-/f-1.tgz", integrity: "sha512-x", hasInstallScript: true },
  }), { dependencies: { a: "*", b: "latest", c: "github:x/c", d: "^1.2.3" } });
  const codes = f.map((x) => x.code);
  assert.equal(codes.filter((c) => c === "NON_REGISTRY_SOURCE").length, 2); assert.ok(codes.includes("NO_INTEGRITY"));
  assert.equal(f.filter((x) => x.code === "INSTALL_SCRIPT").length, 1, "fsevents is on the allow-list, the other is not");
  assert.equal(f.filter((x) => x.code === "LOOSE_RANGE").length, 3);
});
test("the real lockfile passes the offline policy, CI runs the checks, and Dependabot is configured", () => {
  const root = path.join(__dirname, "../..");
  const f = checkDependencies(JSON.parse(fs.readFileSync(path.join(root, "package-lock.json"), "utf8")), JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")));
  assert.deepEqual(f.filter((x) => x.level === "error"), []);
  const ci = fs.readFileSync(path.join(root, ".github/workflows/ci.yml"), "utf8"); for (const s of ["security:check", "security:history", "deps:check", "fetch-depth: 0", "npm audit"]) assert.ok(ci.includes(s), s);
  assert.match(fs.readFileSync(path.join(root, ".github/dependabot.yml"), "utf8"), /package-ecosystem: npm/);
});
