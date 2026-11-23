# Vendored checker patch

`scripts/standards-check.mjs` is a copy of the standards checker, kept as shipped so it stays diffable against its source: the engineering-standards repository, branch `add-hygiene-rule`, commit `ccf5633`. Its tests are copied the same way (`scripts/standards-check.test.mjs`). Both files are left out of the formatter and the linter.

The copy carries four changes for this repository. The tests of the changes are in `scripts/standards-check.kit.test.mjs`.

1. The shared main guard (`scripts/is-main.mjs`) replaces the comparison of the start path with the file's own address, which does nothing when the script is started through a symbolic link.
2. `readRange(range, cwd)` reads the commits of the repository at `cwd` and drops the `GIT_*` variables (`scripts/git-env.mjs`), so a running git command cannot send it to another repository.
3. The command check of the pull request Testing section also accepts `npx`, `vitest`, `jest`, `tsc`, `python`, `pip` and a "run" line with a command in code quotes.
4. The line cap of a commit (`checkAtomic`) does not count the lines of `package-lock.json`, matched by its exact file name. A dependency and its lockfile then stay in one commit. The tests are in `scripts/standards-check.kit.test.mjs`.

## Checking the copy

The source file has the SHA-256 `8ca6f443ec325ec9798079fd7fc98c09bcc3aa71864e46ccc1fd2ef8250d72d9`. Applying the first patch below to it, then the second, gives the copy here, SHA-256 `82da7e0ad6556f3c748736b790511a4740a9dddfb5233a7b8485005eedcc1342`.

## The second patch

The fourth change, applied after the first patch. It also updates the header comment of the copy.

```diff
--- a/scripts/standards-check.mjs
+++ b/scripts/standards-check.mjs
@@ -1,7 +1,7 @@
 #!/usr/bin/env node
 // Vendored copy of the standards checker. Source: the engineering-standards repository, branch add-hygiene-rule, commit ccf5633.
-// Three changes for this repository (see docs/vendored-checker-patch.md): the shared main guard from ./is-main.mjs, readRange(range, cwd) that
-// drops the GIT_* variables through ./git-env.mjs, and a wider command check in the pull request Testing section.
+// Four changes for this repository (see docs/vendored-checker-patch.md): the shared main guard from ./is-main.mjs, readRange(range, cwd) that
+// drops the GIT_* variables through ./git-env.mjs, a wider command check in the pull request Testing section, and a line cap that skips package-lock.json.
 // The file is replaced by the merged upstream version once it exists; the changes are re-applied only if they are still needed.
 // standards-check: deterministic checks for the engineering standards (standard library only, no network, no model, writes nothing).
 //   node scripts/standards-check.mjs commit  "<message>" | @file     semantic commit message
@@ -230,11 +230,13 @@
 const isCi = (p) => /^\.github\//.test(p) || /(?:^|\/)(?:Dockerfile|Makefile)$/.test(p) || /\.ya?ml$/.test(p) && /ci|workflow|pipeline/i.test(p);
 const isConfig = (p) => /(?:^|\/)(?:package(?:-lock)?\.json|tsconfig[^/]*\.json|\.[a-z]*rc[^/]*|[^/]*\.config\.[a-z]+|\.editorconfig|\.gitignore|dependabot\.ya?ml)$/i.test(p);
 export const fileKind = (p) => isTest(p) ? "test" : isDocs(p) ? "docs" : isCi(p) ? "ci" : isConfig(p) ? "config" : "code";
+// A lockfile is generated, so its lines are not counted in the line cap: a dependency and its lockfile stay in one commit. Only the exact file name counts.
+const isLockfile = (p) => p.split("/").pop() === "package-lock.json";
 export function checkAtomic(commit, { maxFiles = 12, maxLines = 400 } = {}) {
   const out = []; const subject = String(commit.message).split("\n")[0]; const m = SUBJECT.exec(subject); const type = m ? m[1] : null; const files = commit.files ?? [];
   if (WIP.test(subject)) out.push(v("commit-wip", "a wip, fixup or placeholder commit does not belong in the history"));
   if (/;|\s\+\s|\s&\s/.test(m ? m[5] : subject) || (m && SUBJECT.test((m[5].split(/\s(?:and|then)\s/)[1] ?? "") ) ) ) out.push(v("commit-multiple-changes", "the subject describes more than one change; make one commit per logical change"));
-  const kinds = new Set(files.map((f) => fileKind(f.path))); const lines = files.reduce((n, f) => n + (f.added ?? 0) + (f.deleted ?? 0), 0);
+  const kinds = new Set(files.map((f) => fileKind(f.path))); const lines = files.filter((f) => !isLockfile(f.path)).reduce((n, f) => n + (f.added ?? 0) + (f.deleted ?? 0), 0);
   if (files.length > maxFiles) out.push(v("commit-too-many-files", `${files.length} files changed (cap ${maxFiles}); split it`));
   if (lines > maxLines) out.push(v("commit-too-many-lines", `${lines} lines changed (cap ${maxLines}); split it`));
   if (type === "docs" && files.some((f) => ["code", "test", "ci"].includes(fileKind(f.path)))) out.push(v("commit-type-mismatch", "a docs commit changes code, tests or CI"));
```

## Replacing the copy

When the source branch is merged, replace the file with the merged version and run `npm run test:standards`. Apply the patch again only for a change that the merged version still lacks, and delete this page when nothing is left to apply.

## The patch

```diff
--- a/scripts/standards-check.mjs
+++ b/scripts/standards-check.mjs
@@ -1,4 +1,8 @@
 #!/usr/bin/env node
+// Vendored copy of the standards checker. Source: the engineering-standards repository, branch add-hygiene-rule, commit ccf5633.
+// Three changes for this repository (see docs/vendored-checker-patch.md): the shared main guard from ./is-main.mjs, readRange(range, cwd) that
+// drops the GIT_* variables through ./git-env.mjs, and a wider command check in the pull request Testing section.
+// The file is replaced by the merged upstream version once it exists; the changes are re-applied only if they are still needed.
 // standards-check: deterministic checks for the engineering standards (standard library only, no network, no model, writes nothing).
 //   node scripts/standards-check.mjs commit  "<message>" | @file     semantic commit message
 //   node scripts/standards-check.mjs branch  <name> [--usernames a,b]   branch name rule (main exempt)
@@ -14,7 +18,8 @@
 import { execFileSync } from "node:child_process";
 import { createHash } from "node:crypto";
 import { join } from "node:path";
-import { pathToFileURL } from "node:url";
+import { withoutGitEnv } from './git-env.mjs';
+import { isMain } from './is-main.mjs';

 export const COMMIT_TYPES = ["feat", "fix", "docs", "refactor", "test", "ci", "chore", "style", "perf", "build", "revert"];
 const SUBJECT = new RegExp(`^(${COMMIT_TYPES.join("|")})(\\(([a-z0-9]+(?:[-/][a-z0-9]+)*)\\))?(!)?: (\\S.*)$`);
@@ -117,7 +122,7 @@
   if (s.length < 8) return [v("pr-testing-empty", "the Testing section is empty")];
   if (/^not applicable\b[:,.\s-]*(.*)$/i.test(s)) { const reason = s.replace(/^not applicable[:,.\s-]*/i, ""); if (reason.length < 10) out.push(v("pr-testing-reason", 'write "not applicable" with a reason, for example "not applicable: documentation only change"')); return out; }
   if (s.length > 900) out.push(v("pr-testing-too-long", "keep Testing short: the commands, 3 to 6 plain behaviours, and what was not tested"));
-  if (!/\b(?:npm|node|pnpm|yarn|pytest|make|go test|cargo test|git|curl)\b/i.test(s)) out.push(v("pr-testing-no-command", "say how to run it: give the exact command"));
+  if (!(/\b(?:npm|npx|node|pnpm|yarn|pytest|vitest|jest|tsc|python3?|pip|make|go test|cargo test|git|curl)\b/i.test(s) || /\bruns?\b[^.\n]{0,20}`[^`\n]{3,}`/i.test(s))) out.push(v("pr-testing-no-command", "say how to run it: give the exact command"));
   const bullets = s.split("\n").filter((l) => /^\s*[-*+]\s+\S/.test(l)).length; const checkedLine = /\bchecked\b[:\s]+([^\n]+)/i.exec(s); const items = Math.max(bullets, checkedLine ? checkedLine[1].split(/;|\.\s/).filter((x) => x.trim().length > 6).length : 0);
   if (items < 3) out.push(v("pr-testing-few-checks", "list at least three behaviours that were checked, in plain words")); if (items > 8) out.push(v("pr-testing-too-many-checks", "keep it to the behaviours a reviewer needs (3 to 6)"));
   if (!/\bnot (?:tested|run|checked|exercised)\b|\bnothing (?:was )?left untested\b/i.test(s)) out.push(v("pr-testing-no-untested-line", 'state what was not tested, as a fact, for example "Not tested against the real service."'));
@@ -252,8 +257,8 @@
   for (const p of SECRET_PATTERNS) if (p.re.test(t + "\n" + b)) out.push(v("secret:" + p.id, "secret pattern in the squash message"));
   return out;
 }
-export function readRange(range) {
-  const git = (...a) => execFileSync("git", a, { encoding: "utf8", maxBuffer: 50e6 });
+export function readRange(range, cwd = process.cwd()) {
+  const git = (...a) => execFileSync("git", a, { cwd, encoding: "utf8", maxBuffer: 50e6, env: withoutGitEnv() });
   return git("rev-list", "--reverse", range).split("\n").filter(Boolean).map((sha) => ({ sha: sha.slice(0, 8), message: git("log", "-1", "--format=%B", sha).trim(),
     files: git("show", "--numstat", "--format=", sha).split("\n").filter(Boolean).map((l) => { const [a, d, ...p] = l.split("\t"); return { path: p.join("\t"), added: Number(a) || 0, deleted: Number(d) || 0 }; }) }));
 }
@@ -393,4 +398,4 @@
   for (const r of res) console.log(`${cmd}: [${r.rule}] ${r.message}`);
   console.log(`${cmd}: ${res.length} violation(s)`); return res.length ? 1 : 0;
 }
-if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) process.exit(main(process.argv.slice(2)));
+if (isMain(import.meta.url)) process.exit(main(process.argv.slice(2)));
```
