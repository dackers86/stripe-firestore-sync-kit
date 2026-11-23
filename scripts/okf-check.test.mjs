import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { check } from "./okf-check.mjs";

const NOW = new Date("2026-11-20T00:00:00Z");
const ROOT_INDEX = '---\nokf_version: "0.3"\n---\n# Pages\n';
const page = (extra = "", body = "Text.\n") => `---\ntype: Playbook\ntitle: T\ndescription: D\n${extra}---\n${body}`;
function bundle(files) {
  const d = mkdtempSync(join(tmpdir(), "okf-"));
  const all = { "index.md": ROOT_INDEX, ...files };
  for (const [f, c] of Object.entries(all)) { mkdirSync(dirname(join(d, f)), { recursive: true }); writeFileSync(join(d, f), c); }
  return d;
}
const run = (files, opts = {}) => { const d = bundle(files); try { return check(d, { now: NOW, ...opts }); } finally { rmSync(d, { recursive: true, force: true }); } };
const has = (r, text) => r.errors.some((e) => e.includes(text));

test("a clean minimal bundle passes", () => { const r = run({ "a.md": page(), "log.md": "# Log\n\n## 2026-11-19\n* x\n\n## 2026-11-01\n* y\n" }); assert.deepEqual(r.errors, []); assert.equal(r.concepts, 1); });
test("root index needs a quoted okf_version 0.3", () => {
  assert.ok(has(run({ "index.md": "# no frontmatter\n" }), "okf_version"));
  assert.ok(has(run({ "index.md": "---\nokf_version: 0.3\n---\n" }), "quoted"));
  assert.ok(has(run({ "index.md": '---\nokf_version: "0.2"\n---\n' }), "0.3"));
});
test("concepts need type, title and description; subdirectory index and log have no frontmatter", () => {
  assert.ok(has(run({ "a.md": "plain text\n" }), "frontmatter"));
  assert.ok(has(run({ "a.md": "---\ntitle: T\ndescription: D\n---\n" }), "type"));
  assert.ok(has(run({ "a.md": "---\ntype: X\n---\n" }), "title"));
  assert.ok(has(run({ "sub/index.md": "---\ntitle: x\n---\n" }), "no frontmatter"));
  assert.ok(has(run({ "log.md": "---\ntitle: x\n---\n" }), "no frontmatter"));
});
test("log headings must be ISO dates, newest first", () => {
  assert.ok(has(run({ "log.md": "## 19 Nov\n" }), "YYYY-MM-DD"));
  assert.ok(has(run({ "log.md": "## 2026-11-01\n## 2026-11-19\n" }), "newest first"));
});
test("links: leading slash only, and the target must exist; external links are not followed", () => {
  assert.ok(has(run({ "a.md": page("", "[x](b.md)\n"), "b.md": page() }), "leading slash"));
  assert.ok(has(run({ "a.md": page("", "[x](/missing.md)\n") }), "does not resolve"));
  assert.deepEqual(run({ "a.md": page("", "[x](/b.md#frag) [y](https://example.org/z)\n"), "b.md": page() }).errors, []);
});
test("path fields need a leading slash and must exist; URLs and scope descriptors are allowed", () => {
  assert.ok(has(run({ "a.md": page("sources:\n  - resource: b.md\n"), "b.md": page() }), "leading slash"));
  assert.ok(has(run({ "a.md": page("sources:\n  - resource: /nope.md\n") }), "does not exist"));
  assert.deepEqual(run({ "a.md": page("sources:\n  - id: s\n    resource: https://example.org/doc\n  - resource: all open issues\nsuperseded_by: /b.md\n"), "b.md": page() }).errors, []);
});
test("timestamps need Z or an offset, and a passed stale_after is an error only in the scheduled mode", () => {
  assert.ok(has(run({ "a.md": page('generated: { by: tool/1, at: "2026-11-19T12:00:00" }\n') }), "ISO 8601"));
  assert.ok(has(run({ "a.md": page('stale_after: "2026-11-19T00:00:00Z"\n') }, { failOnStale: true }), "STALE"));
  const pr = run({ "a.md": page('stale_after: "2026-11-19T00:00:00Z"\n') });
  assert.deepEqual(pr.errors, []);
  assert.ok(pr.warnings.some((w) => w.includes("STALE")));
  assert.deepEqual(run({ "a.md": page('stale_after: "2027-01-01T00:00:00Z"\ngenerated: { by: tool/1, at: "2026-11-19T12:00:00Z" }\n') }).errors, []);
});
test("verified events need by and at; the actor must have a known form; generated needs by", () => {
  assert.ok(has(run({ "a.md": page('verified: { by: "human:x" }\n') }), "needs by and at"));
  assert.ok(has(run({ "a.md": page('verified:\n  - { by: someone, at: "2026-11-19T12:00:00Z" }\n') }), "not an actor"));
  assert.deepEqual(run({ "a.md": page('verified: { by: "human:x", at: "2026-11-19T12:00:00Z" }\n') }).errors, []);
  assert.ok(has(run({ "a.md": page('generated: { at: "2026-11-19T12:00:00Z" }\n') }), "generated.by"));
});
test("status must be draft, stable or deprecated", () => { assert.ok(has(run({ "a.md": page("status: ready\n") }), "status")); });
test("dot files and folders are not part of the bundle", () => { const r = run({ ".hidden/x.md": "no frontmatter", "a.md": page() }); assert.deepEqual(r.errors, []); assert.equal(r.files, 2); });
test("footnotes without a matching source id warn but do not fail", () => { const r = run({ "a.md": page("", "Claim.[^nope]\n") }); assert.equal(r.errors.length, 0); assert.equal(r.warnings.length, 1); });
test("commands named in pages must exist in package.json scripts", () => {
  const d = mkdtempSync(join(tmpdir(), "okf-pkg-")); const pk = join(d, "package.json"); writeFileSync(pk, JSON.stringify({ scripts: { test: "x", "okf:check": "x" } }));
  const f = { "a.md": page("", "Run `npm test` and `npm run okf:check`, install with `npm ci`.\n") };
  assert.deepEqual(run(f, { pkg: pk }).errors, []);
  assert.ok(has(run({ "a.md": page("", "Run `npm run lint`.\n") }, { pkg: pk }), "lint"));
  rmSync(d, { recursive: true, force: true });
});
test("the real bundle in this repository passes with the scripts package.json defines", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const r = check(join(here, "..", "okf"), { now: NOW, pkg: join(here, "..", "package.json") });
  assert.deepEqual(r.errors, []);
  // every footnote of a page names a source entry, so the repository bundle carries no footnote warning
  assert.deepEqual(r.warnings.filter((w) => w.includes("has no sources[].id")), []);
});

const ROOT_LINKING = (...links) => `---\nokf_version: "0.3"\n---\n# Pages\n\n${links.map((l) => `* [${l}](/${l})`).join("\n")}\n`;
test("every page is listed in its folder index, and the root index links every folder index", () => {
  const good = run({
    "index.md": ROOT_LINKING("concepts/index.md"),
    "concepts/index.md": "# Concepts\n\n* [A](/concepts/a.md) - a\n",
    "concepts/a.md": page(),
  });
  assert.deepEqual(good.errors, []);
  const unlisted = run({
    "index.md": ROOT_LINKING("concepts/index.md"),
    "concepts/index.md": "# Concepts\n\n* [A](/concepts/a.md) - a\n",
    "concepts/a.md": page(),
    "concepts/b.md": page(),
  });
  assert.ok(has(unlisted, "concepts/b.md: not listed in its folder index"), unlisted.errors.join("\n"));
  const unlinked = run({
    "index.md": "---\nokf_version: \"0.3\"\n---\n# Pages\n",
    "concepts/index.md": "# Concepts\n\n* [A](/concepts/a.md) - a\n",
    "concepts/a.md": page(),
  });
  assert.ok(has(unlinked, "the root index does not link concepts/index.md"), unlinked.errors.join("\n"));
  const noIndex = run({ "index.md": ROOT_LINKING(), "concepts/a.md": page() });
  assert.ok(has(noIndex, "concepts: has pages but no index.md"), noIndex.errors.join("\n"));
});
test("a page warns 30 days before stale_after, and not earlier", () => {
  const files = { "a.md": page('stale_after: "2026-12-20T00:00:00Z"\n') };
  const soon = run(files, { now: new Date("2026-11-25T00:00:00Z") });
  assert.deepEqual(soon.errors, []);
  assert.ok(soon.warnings.some((w) => w.includes("RENEWAL DUE")));
  assert.deepEqual(run(files, { now: new Date("2026-11-10T00:00:00Z") }).warnings, []);
  assert.ok(has(run(files, { now: new Date("2026-12-21T00:00:00Z"), failOnStale: true }), "STALE"));
});
test("the real bundle passes on a date after 2027-02-19 in the pull request mode and fails there only in the scheduled mode", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const real = (failOnStale) => check(join(here, "..", "okf"), { now: new Date("2027-02-20T00:00:00Z"), pkg: join(here, "..", "package.json"), failOnStale });
  assert.deepEqual(real(false).errors, []);
  assert.ok(real(false).warnings.some((w) => w.includes("STALE")));
  assert.ok(real(true).errors.some((e) => e.includes("STALE")));
});
test("the command line takes --fail-on-stale: a stale page exits 1 with it and 0 without it", () => {
  const d = bundle({ "a.md": page('stale_after: "2026-11-19T00:00:00Z"\n') });
  try {
    const run2 = (extra) => spawnSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), "okf-check.mjs"), d, ...extra], { encoding: "utf8" });
    assert.equal(run2([]).status, 0);
    assert.equal(run2(["--fail-on-stale"]).status, 1);
  } finally { rmSync(d, { recursive: true, force: true }); }
});
