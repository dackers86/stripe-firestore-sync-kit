// Verbatim copy of scripts/standards-check.test.mjs from the engineering-standards repository, branch add-hygiene-rule, commit ccf5633.
// The tests of the three kit-only changes are in standards-check.kit.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { createHash } from "node:crypto";
import { checkCommit, checkBranch, checkPr, checkTerms, checkSecrets, checkRepo, checkAtomic, checkSquash, fileKind, checkHygiene, parseAllow, proseLines, globRe, HYGIENE_RULES } from "./standards-check.mjs";

const W = {
  slice: 'sli' + 'ce',
  cleared: 'clea' + 'red',
  model: 'Clau' + 'de',
  trailer: 'Co-' + 'authored-by',
};
const rules = (r) => r.map((x) => x.rule);
const has = (r, id) => rules(r).includes(id);

test("semantic commits: a valid subject passes, every listed type is accepted, a body needs a blank line", () => {
  assert.deepEqual(checkCommit("feat(webhook): add signature verification"), []);
  for (const t of ["feat", "fix", "docs", "refactor", "test", "ci", "chore", "style", "perf", "build", "revert"]) assert.deepEqual(checkCommit(`${t}: do the thing`), [], t);
  assert.deepEqual(checkCommit("fix(store)!: drop the legacy key\n\nBREAKING CHANGE: the key format changed."), []);
  assert.ok(has(checkCommit("fix: ok\nbody without a blank line"), "commit-blank-line"));
});
test("semantic commits: missing type, unknown type, capital letter, full stop, length and past tense are caught", () => {
  assert.ok(has(checkCommit("Updated the webhook handler"), "commit-format")); assert.ok(has(checkCommit("feature: add x"), "commit-format")); assert.ok(has(checkCommit("feat: Add x"), "commit-case"));
  assert.ok(has(checkCommit("feat: add x."), "commit-period")); assert.ok(has(checkCommit("feat: " + "a".repeat(80)), "commit-length"));
  assert.ok(has(checkCommit("feat: added the handler"), "commit-imperative")); assert.ok(has(checkCommit("fix: adds a retry"), "commit-imperative")); assert.ok(!has(checkCommit("fix: address a retry"), "commit-imperative")); assert.ok(!has(checkCommit("feat: embed the schema"), "commit-imperative"));
});
test("commit messages carry no trailers, tool or model names, internal notes or secrets", () => {
  assert.ok(has(checkCommit(`fix: x\n\n${W.trailer}: Someone <a@b.c>`), "bot-attribution")); assert.ok(has(checkCommit("fix: ask the model to retry"), "ok") === false);
  assert.ok(has(checkCommit(`feat: add retry (generated with ${W.model})`), "tool-or-model-name")); assert.ok(has(checkCommit(`docs: note ${W.slice} 3 is ${W.cleared} by review`), "slice-or-sprint-label"));
  assert.ok(has(checkCommit("fix: use sk_" + "test_abcdefghijklmnop"), "secret:stripe-key"));
});
test("branch names: main is exempt; two kinds; at most three words per part; lower case", () => {
  assert.deepEqual(checkBranch("main"), []); assert.deepEqual(checkBranch("username/fix-template-issue"), []); assert.deepEqual(checkBranch("feature-name/short-description"), []);
  assert.ok(has(checkBranch("Fix/Webhook Handler Update Now"), "branch-format")); assert.ok(has(checkBranch("fix-webhook"), "branch-format")); assert.ok(has(checkBranch("user/fix-the-webhook-retry-bug"), "branch-length"));
  assert.ok(has(checkBranch("user/Fix-it"), "branch-format")); assert.ok(has(checkBranch("fix/webhook", ["alex"]), "branch-kind"));
});
const TESTING = "Run: npm ci && npm test. Checked: a valid event is accepted; a forged event returns 400; a stale event is rejected. Not tested against the real Stripe API.";
const GOOD_PR = `## Description\nAdds signature verification to the webhook handler so forged events are rejected.\n\n## Acceptance criteria\n- [ ] Forged events return 400\n- [ ] Tests pass\n\n## Testing\n${TESTING}\n`;
test("pull requests: three parts in order, criteria are checkboxes", () => {
  assert.deepEqual(checkPr(GOOD_PR), []);
  assert.ok(has(checkPr("## What changed\nstuff\n\n## Checks\n- [ ] a"), "pr-section-missing"));
  assert.ok(has(checkPr(GOOD_PR.replace("- [ ] Tests pass", "- Tests pass")), "pr-criteria-not-checkboxes"));
  assert.ok(has(checkPr("## Acceptance criteria\n- [ ] a\n- [ ] b\n\n## Description\nAdds the thing for a reason.\n\n## Testing\n"+TESTING+""), "pr-section-order"));
  assert.ok(has(checkPr(GOOD_PR.replace("- [ ] Forged events return 400\n- [ ] Tests pass", "- [ ] Only one")), "pr-criteria-few"));
});
test("pull requests: empty parts, bare not applicable, unticked at merge time", () => {
  assert.ok(has(checkPr(GOOD_PR.replace(TESTING, "<!-- nothing -->")), "pr-testing-empty")); assert.ok(has(checkPr(GOOD_PR.replace(/Adds signature.*rejected\./, "")), "pr-description-empty"));
  assert.ok(has(checkPr(GOOD_PR.replace(TESTING, "Not applicable.")), "pr-testing-reason")); assert.deepEqual(checkPr(GOOD_PR.replace(TESTING, "Not applicable: documentation only change.")), []);
  assert.ok(has(checkPr(GOOD_PR, { requireTicked: true }), "pr-criteria-unticked")); assert.deepEqual(checkPr(GOOD_PR.replaceAll("[ ]", "[x]"), { requireTicked: true }), []);
});
test("Testing holds only usable notes: a command, plain behaviours, what was not tested; no jargon, hashes or numbers a reviewer cannot use", () => {
  const T = (s) => checkPr(GOOD_PR.replace(TESTING, s));
  assert.ok(has(T("Run: npm test. Checked: a; b is rejected; c works. All fine."), "pr-testing-no-untested-line")); assert.ok(has(T("Checked: a valid request works; a bad one is rejected; a live key is refused. Not tested against the real service."), "pr-testing-no-command"));
  assert.ok(has(T("Run: npm test. Checked: it works. Not tested live."), "pr-testing-few-checks"));
  const bad = "Run: npm run ci on head d9c5715: 110 tests passed, coverage 98.12 percent (floor 80); okf:check 11 concepts; four deliberate breaks were each caught. Checked: a; b; c. Not tested live.";
  const ids = rules(T(bad)); for (const id of ["pr-testing-jargon:head-hash", "pr-testing-jargon:floor", "pr-testing-jargon:gate-or-scan-name", "pr-testing-jargon:mutation-or-deliberate-break", "pr-testing-jargon:coverage-number"]) assert.ok(ids.includes(id), id);
  assert.ok(has(T("Run: npm test. Checked: " + "something happens; ".repeat(60) + " Not tested live."), "pr-testing-too-long")); assert.deepEqual(T("Run: npm ci && npm test. Checked: a valid request returns a checkout link; an unknown price is rejected; a live-mode key is refused. Not tested against the real Stripe API."), []);
  assert.deepEqual(T("Run: npm test\n- a valid request returns a checkout link\n- an unknown price is rejected\n- a live-mode key is refused\nNot tested against the real Stripe API."), []);
});
test("internal notes are kept off GitHub: planning labels, review chatter, internal paths, agent attribution", () => {
  for (const [text, id] of [[`Part of ${W.slice} 4 of the work.`, "slice-or-sprint-label"], ["Approved by the release captain.", "review-chatter"], ["See ~/notes/plan.md", "internal-path"], ["See /Users/example/project/notes.md", "internal-path"], ["See /home/example/project/notes.md", "internal-path"], [`${W.trailer}: bot`, "bot-attribution"]])
    assert.ok(has(checkTerms(text), id), id);
  assert.deepEqual(checkTerms("Adds retry with backoff and a test for the stale timestamp case."), []);
  assert.ok(has(checkPr(GOOD_PR + "\nSprint 3 notes\n"), "slice-or-sprint-label"));
});
test("private term lists work as plain words and as hashes, so the list itself can stay out of a repository", () => {
  assert.ok(has(checkTerms("Thanks to the release captain for the go.", { terms: ["release captain"] }), "private-term"));
  const h = createHash("sha256").update("build lead").digest("hex"); assert.ok(has(checkTerms("The Build Lead pushed it.", { hashTerms: new Set([h]) }), "hashed-term")); assert.deepEqual(checkTerms("The builder pushed it.", { hashTerms: new Set([h]) }), []);
});
test("secret patterns are found without printing the match", () => {
  assert.ok(has(checkSecrets("key = sk_" + "live_abcdefghijklmnop"), "secret:stripe-key")); assert.ok(has(checkSecrets("whsec" + "_abcdefghijklmnop"), "secret:stripe-webhook-secret")); assert.ok(has(checkSecrets("-----BEGIN " + "PRIVATE KEY-----"), "secret:private-key-block"));
  assert.deepEqual(checkSecrets("const price = 'price_123'; // no secret here"), []);
});
test("repo check lists the files every repository has", () => {
  const d = mkdtempSync(join(tmpdir(), "std-")); const put = (f, c = "x") => { mkdirSync(dirname(join(d, f)), { recursive: true }); writeFileSync(join(d, f), c); };
  assert.equal(checkRepo(d).length, 13);
  for (const f of ["README.md", "CONTRIBUTING.md", ".github/ISSUE_TEMPLATE/bug.md", "LICENSE", "CODE_OF_CONDUCT.md", "SECURITY.md", ".github/pull_request_template.md", "AGENTS.md", ".github/CODEOWNERS", ".github/dependabot.yml", ".editorconfig", "CHANGELOG.md", ".env.example"]) put(f);
  assert.deepEqual(checkRepo(d), []); rmSync(join(d, "AGENTS.md")); assert.equal(checkRepo(d).length, 1); rmSync(d, { recursive: true, force: true });
});
const F = (...paths) => paths.map((p) => ({ path: p, added: 10, deleted: 2 }));
test("atomic commits: one change with its tests and docs passes", () => {
  assert.deepEqual(checkAtomic({ message: "feat(webhook): verify signatures", files: F("src/webhook/verify.ts", "test/webhook/verify.test.ts", "docs/webhook.md") }), []);
  assert.equal(fileKind("src/a.ts"), "code"); assert.equal(fileKind("test/a.test.ts"), "test"); assert.equal(fileKind("README.md"), "docs"); assert.equal(fileKind(".github/workflows/ci.yml"), "ci"); assert.equal(fileKind("package.json"), "config");
});
test("atomic commits: tests must change with code; docs, test and ci commits stay in their lane", () => {
  assert.ok(has(checkAtomic({ message: "feat: add x", files: F("src/a.ts") }), "commit-tests-with-code")); assert.ok(has(checkAtomic({ message: "fix: y", files: F("src/a.ts") }), "commit-tests-with-code"));
  assert.ok(has(checkAtomic({ message: "docs: explain", files: F("docs/a.md", "src/a.ts") }), "commit-type-mismatch")); assert.ok(has(checkAtomic({ message: "test: cover", files: F("test/a.test.ts", "src/a.ts") }), "commit-type-mismatch"));
  assert.ok(has(checkAtomic({ message: "ci: run lint", files: F(".github/workflows/ci.yml", "src/a.ts") }), "commit-type-mismatch")); assert.deepEqual(checkAtomic({ message: "docs: explain", files: F("docs/a.md") }), []);
});
test("atomic commits: size caps, multiple changes in a subject, wip and fixup commits", () => {
  assert.ok(has(checkAtomic({ message: "feat: x", files: F(...Array.from({ length: 13 }, (_, i) => `src/f${i}.ts`), "test/x.test.ts") }), "commit-too-many-files"));
  assert.ok(has(checkAtomic({ message: "feat: x", files: [{ path: "src/a.ts", added: 500, deleted: 0 }, { path: "test/a.test.ts", added: 10, deleted: 0 }] }), "commit-too-many-lines"));
  assert.ok(has(checkAtomic({ message: "feat: add store; fix: retry", files: F("src/a.ts", "test/a.test.ts") }), "commit-multiple-changes"));
  for (const m of ["wip", "WIP: stuff", "fixup! feat: add x", "squash! add x", "temp save", "updates"]) assert.ok(has(checkAtomic({ message: m, files: F("src/a.ts") }), "commit-wip"), m);
  assert.ok(!has(checkAtomic({ message: "feat: add updates feed", files: F("src/a.ts", "test/a.test.ts") }), "commit-wip"));
});
test("squash merges: a clean conventional title (a number suffix is fine) and a body that says what and why", () => {
  assert.deepEqual(checkSquash("feat(webhook): verify signatures (#4)", "Verify the signature before parsing the body.\n\nRejects stale timestamps."), []);
  assert.ok(has(checkSquash("Updated stuff", "Verify the signature before parsing the body."), "squash-title-format")); assert.ok(has(checkSquash("feat: x", ""), "squash-body-empty"));
  assert.ok(has(checkSquash("feat: x", "* wip\n* fixup! tests\n* more changes to the thing"), "squash-body-intermediate-commits")); assert.ok(has(checkSquash("feat: x (#4)", `Reviewed by the team, ${W.slice} 3, with ${W.model}.`), "slice-or-sprint-label"));
});

// ---- hygiene ----
const H = (path, text = "") => checkHygiene([{ path, text }]);
const codes = (r) => [...new Set(r.map((x) => x.code))].sort();
test("hygiene H1: a dated or report-style file name is flagged, a timeless name passes, a changelog and release notes may carry dates", () => {
  for (const p of ["docs/smoke-results-2026-11-19.md", "docs/test-report.md", "audit-2026-10-02.md", "notes/run-log.txt", "docs/results.json", "docs/2026-11-19-summary.md", "docs/summary_20261119.md", "docs/retro.md", "reports/q3-report-final.md", "docs/test-report", "docs/RESULTS.TXT"]) assert.deepEqual(codes(H(p)), ["H1"], p);
  for (const p of ["docs/smoke-test.md", "docs/design.md", "docs/reporting-guide.md", "docs/resultset-format.md", "CHANGELOG.md", "docs/releases/2026-11-19.md", "RELEASE_NOTES.md", "release-notes-2.0.md", "scripts/health-report.mjs", "src/report.ts", "db/2026-01-01-add-users.sql", "docs/v2026.md"]) assert.deepEqual(H(p), [], p);
  assert.equal(H("docs/audit-2026-10-02.md")[0].rule, HYGIENE_RULES.H1);
});
test("hygiene H2: a date or a run stamp in a README is flagged, a version, a copyright year, a badge, code and a changelog are not", () => {
  const readme = (line) => H("README.md", `# Tool\n\n${line}\n`);
  for (const l of ["Last run: 2026-11-20 (UTC), 10.1 s of test time", "Updated on 3 March 2026.", "Tested on March 2026 with Node 22.", "Last updated: yesterday", "Generated on a Friday.", "Coverage as of 2026 is high.", "As of 12 Nov the API changed.", "Released 1st Jan 2026.", "Released 2026-03-01.", "[Release of 2026-03-01](https://example.test/r)"]) assert.deepEqual(codes(readme(l)), ["H2"], l);
  for (const l of ["Version 1.2.0 needs Node 20.", "Copyright 2026 The Authors.", "![build](https://img.example.test/2026-11-20/badge.svg)", "[notes](https://example.test/2026-11-20)", "Use `plan({ date: \"2026-03-01\" })` to pin a day.", "It works as of Node 20.", "Run the tests with `npm test`.", "Sourced from <https://example.test/2026-11-20>."]) assert.deepEqual(readme(l), [], l);
  assert.deepEqual(H("README.md", "# T\n\n```\nLast run: 2026-11-20\n```\n\n> Last run: 2026-11-20\n\n<!-- Last run: 2026-11-20 -->\n\n<!-- a\nLast run: 2026-11-20\n-->\n"), []);
  assert.deepEqual(H("docs/sources.md", "Read on 2026-11-20."), []); assert.deepEqual(H("CHANGELOG.md", "## 2026-11-20\n- Added a thing."), []); assert.deepEqual(H("docs/README.md", "Last run: 2026-11-20")[0].code, "H2");
  const hit = H("README.md", "# T\n\nfine\nLast run: 2026-11-20"); assert.deepEqual([hit[0].line, hit[0].path], [4, "README.md"]);
});
test("hygiene: fences, quoted blocks, HTML comments (also across lines), inline code and link targets are not prose", () => {
  const lines = proseLines("a `x` b\n```js\ncode\n```\n> quote\n<!-- one\ntwo -->\nafter [l](http://x.test/2026-11-20) end\n~~~\nin\n~~~\nlast").map((l) => l.text.trim());
  assert.deepEqual(lines, ["a   b", "", "", "", "", "", "", "after [l] end", "", "", "", "last"]);
  assert.deepEqual(proseLines("````\n```\ninner\n````\nout").map((l) => l.text), ["", "", "", "", "out"]);
});
test("hygiene exceptions: an allow file entry and an inline marker each need a reason, and only silence the named rule", () => {
  const allow = parseAllow("# comment\n\nH1 docs/smoke-results-*.md the recorded run is a test fixture\nH2 README.md the health block is generated\n").entries;
  assert.equal(allow.length, 2); assert.deepEqual(checkHygiene([{ path: "docs/smoke-results-2026-11-19.md", text: "" }], { allow }), []);
  assert.deepEqual(codes(checkHygiene([{ path: "docs/other-report.md", text: "" }], { allow })), ["H1"]); assert.deepEqual(codes(checkHygiene([{ path: "docs/smoke-results-2026-11-19.md", text: "" }], { allow: [{ rule: "H2", glob: "docs/smoke-results-*.md", reason: "a long enough reason" }] })), ["H1"]);
  const bad = parseAllow("H1 docs/a.md short\nH9 x.md a long enough reason here\nnonsense\nH1 only-two-fields\n"); assert.equal(bad.entries.length, 0); assert.equal(bad.problems.length, 4);
  assert.deepEqual(checkHygiene([{ path: "README.md", text: "# T\n\nLast run: 2026-11-20 <!-- hygiene-allow: H2 generated by the health command -->\n" }]), []);
  assert.deepEqual(checkHygiene([{ path: "README.md", text: "<!-- hygiene-allow: H2 generated by the health command -->\nLast run: 2026-11-20\n" }]), []);
  const noReason = checkHygiene([{ path: "README.md", text: "Last run: 2026-11-20 <!-- hygiene-allow: H2 -->\n" }]); assert.match(noReason[0].message, /reason of at least 10/);
  assert.deepEqual(codes(checkHygiene([{ path: "README.md", text: "Last run: 2026-11-20 <!-- hygiene-allow: H3 generated by the health command -->\n" }])), ["H2"]);
  const m = (g, p) => globRe(g).test(p); assert.ok(m("docs/**/x.md", "docs/a/b/x.md") && m("docs/**/x.md", "docs/x.md") && !m("docs/**/x.md", "docsx.md") && m("a/*.md", "a/b.md") && !m("a/*.md", "a/b/c.md") && m("**/x.md", "a/b/x.md") && m("**/x.md", "x.md") && m("docs/**", "docs/a/b") && !m("a.md", "aXmd") && m("a?.md", "ab.md") && !m("a.md", "a.md.bak"));
});
test("hygiene command: checks the tracked files of a directory, reads .hygiene-allow, exits 1 on a violation and 0 when clean", async () => {
  const { execFileSync, spawnSync } = await import("node:child_process"); const d = mkdtempSync(join(tmpdir(), "hy-")); const run = (...a) => spawnSync(process.execPath, [new URL("./standards-check.mjs", import.meta.url).pathname, "hygiene", d, ...a], { encoding: "utf8" });
  execFileSync("git", ["init", "-q"], { cwd: d }); mkdirSync(join(d, "docs")); writeFileSync(join(d, "README.md"), "# T\n\nA tool.\n"); writeFileSync(join(d, "docs", "audit-2026-10-02.md"), "x"); execFileSync("git", ["add", "-A"], { cwd: d });
  writeFileSync(join(d, "docs", "big-report.md"), "x".repeat(1_100_000)); execFileSync("git", ["add", "-A"], { cwd: d });
  let r = run(); assert.equal(r.status, 1); assert.match(r.stdout, /\[hygiene-dated-name\] docs\/audit-2026-10-02\.md: .*\[H1\]/); assert.match(r.stdout, /1 violation/);
  writeFileSync(join(d, ".hygiene-allow"), "H1 docs/audit-*.md the audit is a recorded fixture\n"); execFileSync("git", ["add", "-A"], { cwd: d }); r = run(); assert.equal(r.status, 0); assert.match(r.stdout, /0 violation/);
  writeFileSync(join(d, ".hygiene-allow"), "H1 docs/audit-*.md\n"); r = run(); assert.equal(r.status, 1); assert.match(r.stdout, /allow entry/);
  rmSync(d, { recursive: true });
});
test("hygiene H3: a first-person pronoun in documentation is flagged, code, quotes, paths, Roman numerals and legal text are not", () => {
  for (const l of ["I built this on my holiday.", "We think the planner is fast.", "Our users asked for it.", "Contact us for help.", "This helps me a lot.", "I'm sure it works.", "We're done and we've shipped.", "It was my idea.", "Then I", "so we", "Read [our docs](https://example.test/our/us/we) first."]) assert.deepEqual(codes(H("docs/guide.md", `# Guide\n\n${l}\n`)), ["H3"], l);
  assert.deepEqual(H("README.md", "# T\n\nWe like it.\n")[0].code, "H3"); assert.equal(H("docs/guide.md", "a\nb\nso we ship\n")[0].line, 3);
  for (const l of ["Set `WE` or `we` or `our` in the config.", "Deploy to us-east-1 and eu-west-1.", "The I/O layer reads files.", "See Part I for the overview.", "Open my.conf to edit it.", "The US market and the UK market.", "Use the menu-bar, the we-b token, a re-use, and a bus.", "Plain third person text: the planner schedules ovens.", "Let's go to the e-mail list.", "I-beams and U-shaped parts.", "Version I", "Volume I and Edition I and Grade I and Option I and Annex I and Appendix I", "Class I, Tier I, Level I, Phase I, Step I, Type I, Chapter I and Section I and Part I", "Use the anti-we flag, foo/our, name@us.test, a.me, ms.us and x-I.", "Visit https://example.test/we/our/us now."]) assert.deepEqual(H("docs/guide.md", `# Guide\n\n${l}\n`).filter((x) => x.code === "H3"), [], l);
  assert.deepEqual(H("docs/guide.md", "# Guide\n\n```\nwe bake at dawn\n```\n\n> we said so\n\n<!-- health:start -->\n\n## I. Introduction\n"), [], "fences, quotes and the repository's own markers");
  assert.deepEqual(codes(H("docs/guide.md", "# Guide\n\n<!-- we will fix this later -->\n")), ["H3"], "a comment is committed text too"); assert.equal(H("docs/guide.md", "a\n<!-- one\nmy note\n-->\n")[0].line, 3, "also across lines");
  for (const p of ["CHANGELOG.md", "LICENSE", "LICENSE.md", "NOTICE", "CODE_OF_CONDUCT.md", "docs/CODEOWNERS"]) assert.deepEqual(H(p, "We pledge to be kind. Our terms apply to us."), [], p);
  assert.deepEqual(H("src/plan.ts", "// we compute the plan\nconst we = 1;\n"), [], "code files are not documentation");
});
const MK = ["TO" + "DO", "FIX" + "ME"];
test("hygiene H5: a work marker in documentation or source is flagged, lower case, fences, inline code, lock files and data are not", () => {
  for (const w of MK) {
    assert.deepEqual(codes(H("docs/design.md", `# Design\n\n${w}: describe the tie-break rule.\n`)), ["H5"], w); assert.deepEqual(codes(H("src/plan.ts", `const a = 1; // ${w} handle the empty case\n`)), ["H5"], w); assert.deepEqual(codes(H("scripts/run.sh", `# ${w}\n`)), ["H5"]); assert.deepEqual(codes(H("scripts/run.sh", `> ${w}\n`)), ["H5"], "a code file has no quoted blocks");
    assert.deepEqual(H("docs/design.md", `# D\n\n\`\`\`\n${w}\n\`\`\`\n\nUse \`${w}\` as a marker name.\n`), [], w + " in a fence or inline code"); assert.deepEqual(H("package-lock.json", `{"name": "${w}"}`), []); assert.deepEqual(H("pnpm.lock", w), []);
  }
  assert.equal(H("src/plan.ts", `a\nb\n// ${MK[1]}\n`)[0].line, 3); assert.deepEqual(H("docs/design.md", "# D\n\nthe todo list and a fixme-free file, TODOS and MYTODO\n"), []); assert.deepEqual(H("src/plan.ts", "const todo = 1; const fixme = 2;\n"), []);
});
test("hygiene H4: generic process wording, home paths and names from the caller's lists are flagged; ordinary prose and paths are not; the checker carries no name or title itself", () => {
  const W4 = { model: "Clau" + "de", slice: "sli" + "ce 4", rev: "review" + "ed by" };
  for (const l of [`Built with ${W4.model}.`, `Planned in ${W4.slice}.`, `${W4.rev} the owner.`, "Run the stand-up notes.", "The retrospective is in the wiki.", "The release was signed off.", "Sign-off needed first.", "The lead signs off here.", "Cloned to /Users/someone/project/app.", "Path C:\\Users\\someone\\app.", "Signed off by the owner."]) assert.deepEqual(codes(H("docs/release.md", `# Releasing\n\n${l}\n`)), ["H4"], l);
  assert.deepEqual(codes(H("src/plan.ts", "// the stand-up said so\n")), ["H4"]); assert.equal(H("docs/a.md", "a\nb\nthe retrospective\n")[0].line, 3);
  for (const l of ["Install to ~/.config/tool and run it.", "Use the build gate in CI and keep the code tidy.", "The platform team at your company can adopt it.", "Add a Signed-off-by: line to every commit.", "Generated by tsc from the schema.", "This file is generated with the build step.", "Standing orders and a stand of trees.", "Retrofit the retry loop; retro-fit is not the word.", "Copy to /home/user as an example path."]) assert.deepEqual(H("docs/guide.md", `# Guide\n\n${l}\n`).filter((x) => x.code === "H4"), [], l);
  const doc = (text) => [{ path: "docs/guide.md", text }];
  assert.deepEqual(checkHygiene(doc("# G\n\nAsk Zed Quill about it.\n")), []);
  assert.deepEqual(codes(checkHygiene(doc("# G\n\nAsk Zed Quill about it.\n"), { terms: ["Zed Quill"] })), ["H4"]);
  for (const name of ["zed quill", "glimmer unit head", "the glimmer unit"]) { const hash = createHash("sha256").update(name).digest("hex"); assert.deepEqual(codes(checkHygiene(doc(`# G\n\nAsk ${name} about it.\n`), { hashTerms: new Set([hash]) })), ["H4"], name); }
  assert.deepEqual(checkHygiene([{ path: "package-lock.json", text: `{"x": "${W4.model}"}` }]), []); assert.deepEqual(codes(checkHygiene([{ path: "docs/a.md", text: "```\nAsk Zed Quill\n```\n" }], { terms: ["Zed Quill"] })), ["H4"], "private names are flagged inside fences too");
  const src = readFileSync(new URL("./standards-check.mjs", import.meta.url), "utf8"), titles = [["Ch", "ief of Sta", "ff"], ["Lea", "d Deve", "loper"], ["Engine", "ering Direc", "tor"], ["Qua", "lity te", "am"], ["Recru", "itment Dire", "ctor"]].map((x) => x.join(""));
  for (const w of titles) assert.ok(!src.includes(w), "the checker source holds no title: " + w);
});
test("default hashed list: generic internal role titles are flagged with no private list, including the usual accidents; ordinary prose is not", () => {
  const J = (...a) => a.join("");
  const phrases = [J("chi", "ef of st", "aff"), J("lead dev", "eloper"), J("engineer", "ing direc", "tor"), J("quality and ri", "sk direc", "tor"), J("recruit", "ment direc", "tor"), J("la", "b direc", "tor"), J("market", "ing direc", "tor"), J("gro", "wth direc", "tor"), J("fit rev", "iewer"), J("applica", "tion wri", "ter"), J("score l", "ift analy", "st"), J("jo", "b sco", "ut")];
  const cap = (x) => x.replace(/\b\w/g, (c) => c.toUpperCase()), P = phrases[0], D = phrases[2];
  const lines = (t) => checkTerms(t).filter((x) => x.rule === "hashed-term").map((x) => x.line);
  for (const ph of phrases) for (const text of [`The ${ph} approved this.`, `The ${ph.toUpperCase()} approved this.`, cap(ph) + ", who reviewed it"]) { assert.ok(has(checkTerms(text), "hashed-term"), "terms: " + text); assert.deepEqual(codes(checkHygiene([{ path: "docs/a.md", text: `# A\n\n${text}\n` }])), ["H4"], "hygiene: " + text); }
  const evasions = { possessive: `Ask ${cap(P)}'s office.`, "possessive, curly": `Ask ${cap(P)}\u2019s office.`, plural: `The ${cap(D)}s met.`, "plural possessive": `The ${cap(D)}s' view.`, "line break": `The ${P.split(" ")[0]}\n${P.split(" ").slice(1).join(" ")} said so.`, "line break and indent": `Ask the ${P.split(" ")[0]}\n  ${P.split(" ").slice(1).join(" ")}.`, hyphenated: `The ${cap(P).split(" ").join("-")} said so.`, "underscored": `The ${P.split(" ").join("_")} said so.`, "zero width": `The ${P.split(" ")[0]}\u200B ${P.split(" ").slice(1).join(" ")} said so.`, "zero width inside a word": `The ${P.slice(0, 3)}\u200B${P.slice(3)} said so.`, "soft hyphen": `The ${P.slice(0, 3)}\u00AD${P.slice(3)} said so.`, fullwidth: `The ${[...P].map((c) => (/[a-z]/.test(c) ? String.fromCharCode(c.charCodeAt(0) + 0xFEE0) : c)).join("")} said so.`, emphasis: `The **${cap(P)}** said so.`, quoted: `The "${cap(P)}" said so.` };
  for (const [name, text] of Object.entries(evasions)) { assert.ok(lines(text).length >= 1, "terms: " + name); assert.deepEqual(codes(checkHygiene([{ path: "docs/a.md", text: `# A\n\n${text}\n` }])), ["H4"], "hygiene: " + name); }
  assert.deepEqual(lines(`# T\n\nSome words.\n\nThe ${P.split(" ")[0]}\n${P.split(" ").slice(1).join(" ")} said so.`), [5], "a phrase over a line break is reported on the line where it starts");
  assert.deepEqual(lines(`The ${P.split(" ")[0]}\n\n${P.split(" ").slice(1).join(" ")} said so.`), [], "a blank line ends the paragraph");
  assert.equal(checkTerms("The " + P + " " + J("approved ", "the ", "lead dev", "eloper") + ".").filter((x) => x.rule === "hashed-term").length, 1, "one violation per line");
  const ordinary = ["The performance profiler output shows the slow function.", "Run the profiler and read the profile.", "The engineering team at your company can adopt it.", "All quality gates passed.", "The quality gate is green.", "Open the directory and list it.", "A director of photography.", "The quality team reviewed the quality of the code.", "Quality is a team effort.", "The engineering approach is simple.", "A lead is a contact; a developer writes code.", "A scout, a writer and a reviewer.", "The chief of the village.", "Job scheduling is documented below.", "The recruitment team and the marketing team and the growth team and the lab team.", "A risk register and quality and risk management.", "The staff of the lab met the chief.", "Write a profile page that lists the fit of each score.", "A second lead is a contact for the developers.", "Directors of the board and the staff's holidays."];
  for (const ok of ordinary) assert.deepEqual(checkTerms(ok), [], ok);
  assert.ok(has(checkTerms("Ask " + J("zed qu", "ill") + ".", { hashTerms: new Set([createHash("sha256").update(J("zed qu", "ill")).digest("hex")]) }), "hashed-term"), "the caller's list still adds to the default");
  assert.ok(has(checkTerms("Ask " + J("Zed Qu", "ill") + "'s team.", { hashTerms: new Set([createHash("sha256").update(J("zed qu", "ill")).digest("hex")]) }), "hashed-term"), "the caller's list gets the same normalising");
  const hs = (x) => new Set([createHash("sha256").update(x).digest("hex")]);
  assert.ok(has(checkTerms("Ask Zed O\u2019Quill about it.", { hashTerms: hs("zed o'quill") }), "hashed-term"), "a curly apostrophe inside a name");
  assert.ok(has(checkTerms("Ask Anna-Marie Quill about it.", { hashTerms: hs("anna-marie quill") }), "hashed-term"), "a hyphenated name on the caller's list, as written");
  assert.ok(has(checkTerms("Ask Anna Marie Quill about it.", { hashTerms: hs("anna marie quill") }), "hashed-term"), "and the same name written with a space");
  const big = ("A plain line of documentation about the chief of the village and the staff of the lab.\n".repeat(11000)); const t0 = Date.now(); checkTerms(big); assert.ok(Date.now() - t0 < 1000, "1 MB in under a second: " + (Date.now() - t0));
  const src = readFileSync(new URL("./standards-check.mjs", import.meta.url), "utf8"); for (const ph of phrases) assert.ok(!src.toLowerCase().includes(ph), "the checker source holds no phrase: " + ph.length);
  const tst = readFileSync(new URL("./standards-check.test.mjs", import.meta.url), "utf8").toLowerCase().replace(/\s+/g, " "); for (const ph of phrases) assert.ok(!tst.includes(ph), "the test holds no phrase whole: " + ph.length);
});
test("hygiene H6: a README status line longer than a one-line maturity label is flagged, a short label, a table row and other files are not", () => {
  const r = (body) => H("README.md", `# Tool\n\n${body}\n\nA tool.\n`);
  for (const l of ["Status: work in progress. Nothing here is published, supported or ready to use yet, so please do not rely on it.", "**Status: work in progress.** Nothing here is published, supported or ready to use.", "This project is under construction and the API will change a lot over the coming months.", "Coming soon: a hosted version, and the delivery routes feature is not ready yet.", "Status: work in progress. Expect changes."]) assert.deepEqual(codes(r(l)), ["H6"], l);
  for (const l of ["Status: work in progress. Expect changes.", "The planner is being built right now and the interface is expected to change often.", "It is early days for this library, so the interface is expected to change often.", "Nothing here is final and the whole interface is expected to change often in the next months.", "This feature is not published and the interface is expected to change often by the next release.", "This feature is not supported and the interface is expected to change often by the next release.", "This feature is not stable and the interface is expected to change often by the next release.", "This feature is not yet supported and the interface is expected to change often by the next release.", "This feature is not yet ready and the interface is expected to change often by the next release.", "This feature is not ready and the interface is expected to change often by the next release."]) assert.deepEqual(codes(r(l)), ["H6"], l);
  for (const l of ["Status: work in progress.", "**Status: under construction**", "> Status: early days", "Status: not yet stable", "Licence: Apache-2.0.", "| Delivery routes | not supported |", "| A very long feature description for the table | but it is under construction in this release |", "Status: work in progress for the first beta.", "There is nothing to configure and the interface stays small and stable across every release.", "**Status: work in progress for the first beta**", "Plans are in `work in progress` branches.", "It is a library for Node 20 and later."]) assert.deepEqual(r(l), [], l);
  assert.deepEqual(codes(H("README.md", "# T\n\nStatus: work in progress.\n\nStatus: under construction.\n")), ["H6"]); assert.equal(H("README.md", "# T\n\nStatus: work in progress.\n\nStatus: under construction.\n")[0].line, 5);
  assert.deepEqual(H("docs/guide.md", "# G\n\nStatus: work in progress. Nothing here is published, supported or ready to use yet.\n"), [], "only a README");
  assert.deepEqual(H("README.md", "# T\n\n```\nStatus: work in progress. Nothing here is published, supported or ready.\n```\n"), []);
  assert.equal(H("README.md", "a\nb\nStatus: coming soon. More later on, for sure, we think.\n").filter((x) => x.code === "H6")[0].line, 3);
});
test("hygiene H2: the last-run stamp is caught in every spelling, and a word that only starts the same is not", () => {
  const r = (l) => H("README.md", `# T\n\n${l}\n`);
  for (const l of ["Last-run: 10 s.", "last_run: 3", "LAST RUN: x", "Last run:", "lastrun 3", "Last-Updated by hand", "Updated-on a Friday", "Test_time was short", "Generated_on Monday", "Tested-on a laptop", "Run   on a laptop"]) assert.deepEqual(codes(r(l)), ["H2"], l);
  for (const l of ["The last runner of the batch exits first.", "It runs on Node 22.", "The updated record is kept.", "The test timer is fast.", "Generate one on demand.", "Run the tests with `npm test`."]) assert.deepEqual(r(l), [], l);
});
test("hygiene H5: a marker in any case is caught, a plain noun is not, and a comment is committed text too", () => {
  const d = (l) => H("docs/design.md", `# D\n\n${l}\n`);
  for (const l of [MK[0].toLowerCase() + ": fix the table", MK[0][0] + MK[0].slice(1).toLowerCase() + " - later", MK[1].toLowerCase() + "(alex) handle it", MK[1].toLowerCase() + " [x] stub", "a " + MK[0].toLowerCase() + ": here", "<!-- " + MK[0] + ": later -->", "<!-- " + MK[0].toLowerCase() + ": later -->", MK[0].toLowerCase() + " :a"]) assert.deepEqual(codes(d(l)), ["H5"], l);
  for (const l of ["The " + MK[0].toLowerCase() + " list is short.", "Two " + MK[0].toLowerCase() + "s remain.", "A " + MK[0].toLowerCase() + "-free file.", "A my" + MK[0].toLowerCase() + ": item.", "An x-" + MK[0].toLowerCase() + ": item.", "The " + MK[1].toLowerCase() + " word is a noun here.", "Use `" + MK[0].toLowerCase() + ": x` as a marker name.", "<!-- health:start -->"]) assert.deepEqual(d(l), [], l);
  assert.deepEqual(codes(H("src/plan.ts", "// " + MK[0].toLowerCase() + ": handle empty\n")), ["H5"]); assert.deepEqual(H("src/plan.ts", "const " + MK[0].toLowerCase() + " = 1;\n"), []);
  assert.equal(H("docs/a.md", "a\n<!-- one\n" + MK[1] + "\n-->\n")[0].line, 3);
});
test("hygiene exceptions: a glob that names no file is a violation, and a glob that covers many files needs a long reason; a refused entry silences nothing", () => {
  const files = (n, dir = "docs") => Array.from({ length: n }, (_, i) => ({ path: `${dir}/r${i}-report.md`, text: "" }));
  const entry = (glob, reason = "a long enough reason here", line = 3) => ({ rule: "H1", glob, reason, line });
  for (const g of ["*", "**", "**/*", "*/*", "?", "**/**", "[a-z]*", "*.*"]) {
    const out = checkHygiene(files(2), { allow: [entry(g)] }), own = out.filter((x) => x.path === ".hygiene-allow");
    assert.equal(own.length, 1, g); assert.match(own[0].message, /names no file/); assert.equal(own[0].line, 3); assert.equal(own[0].rule, HYGIENE_RULES.H1);
    assert.equal(out.length, 3, g + ": the two dated files are still flagged");
  }
  const many = files(6), short = checkHygiene(many, { allow: [entry("docs/*-report.md", "short but over ten")] });
  assert.equal(short.filter((x) => x.path === ".hygiene-allow").length, 1); assert.match(short[0].message, /covers 6 files \(more than 5\)/); assert.equal(short.length, 7, "nothing is silenced by a refused entry");
  assert.deepEqual(checkHygiene(many, { allow: [entry("docs/*-report.md", "x".repeat(30))] }), [], "a reason of 30 characters accepts a wide entry");
  assert.deepEqual(checkHygiene(files(5), { allow: [entry("docs/*-report.md", "ten chars!!")] }), [], "up to 5 files with the ordinary reason");
  assert.equal(checkHygiene(files(5), { allow: [entry("docs/*-report.md", "x".repeat(29))] }).length, 0); assert.equal(checkHygiene(files(6), { allow: [entry("docs/*-report.md", "x".repeat(29))] }).length, 7);
  assert.equal(checkHygiene(files(3), { allow: [entry("docs/r0-report.md")] }).length, 2, "a named file is accepted and the others stay flagged");
  assert.equal(checkHygiene(files(3), { allow: [entry("*")], allowFile: "custom-allow" })[0].path, "custom-allow");
  assert.deepEqual(parseAllow("H1 docs/a.md a reason long enough\n").entries[0].line, 1);
});
