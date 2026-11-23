#!/usr/bin/env node
// Vendored copy of the standards checker. Source: the engineering-standards repository, branch add-hygiene-rule, commit ccf5633.
// Four changes for this repository (see docs/vendored-checker-patch.md): the shared main guard from ./is-main.mjs, readRange(range, cwd) that
// drops the GIT_* variables through ./git-env.mjs, a wider command check in the pull request Testing section, and a line cap that skips package-lock.json.
// The file is replaced by the merged upstream version once it exists; the changes are re-applied only if they are still needed.
// standards-check: deterministic checks for the engineering standards (standard library only, no network, no model, writes nothing).
//   node scripts/standards-check.mjs commit  "<message>" | @file     semantic commit message
//   node scripts/standards-check.mjs branch  <name> [--usernames a,b]   branch name rule (main exempt)
//   node scripts/standards-check.mjs pr      <file> [--require-ticked]  pull request body: three parts, criteria are checkboxes
//   node scripts/standards-check.mjs terms   <file...> [--terms FILE] [--hash-terms FILE]   internal notes that must not appear on GitHub
//   node scripts/standards-check.mjs secrets <file...>                  high-signal secret patterns (same list as scan-secrets.mjs)
//   node scripts/standards-check.mjs repo    <dir>                      the files every repository has
//   node scripts/standards-check.mjs commits <git range> [--max-files N] [--max-lines N]   every commit in a range: message, atomic size, tests with code, no wip or fixup
//   node scripts/standards-check.mjs squash  <title-file> <body-file>   the squash merge title and body
//   node scripts/standards-check.mjs hygiene [dir] [--allow FILE] [--terms FILE] [--hash-terms FILE]   a working repository holds only product, code and timeless documentation
// Exit 0 = no violations, 1 = violations, 2 = usage error. Output never prints a matched secret, only the rule id.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { withoutGitEnv } from './git-env.mjs';
import { isMain } from './is-main.mjs';

export const COMMIT_TYPES = ["feat", "fix", "docs", "refactor", "test", "ci", "chore", "style", "perf", "build", "revert"];
const SUBJECT = new RegExp(`^(${COMMIT_TYPES.join("|")})(\\(([a-z0-9]+(?:[-/][a-z0-9]+)*)\\))?(!)?: (\\S.*)$`);
const NOT_IMPERATIVE_OK = new Set(["embed", "need", "speed", "feed", "seed", "proceed", "exceed", "succeed", "bed", "shed", "bleed", "breed", "spread", "thread", "read", "add", "build", "bring"]);
const THIRD_PERSON_OK = new Set(["access", "address", "process", "pass", "class", "status", "canvas", "alias", "focus", "bonus", "nexus", "redis", "dismiss", "miss", "press", "express", "compress", "assess", "bypass", "cross", "discuss", "stress", "less", "mess", "witness"]);

// Generic internal-note patterns. Specific names (people, agents, teams, employers) are NOT in this file: pass them with --terms or as hashes with --hash-terms.
export const INTERNAL_PATTERNS = [
  { id: "slice-or-sprint-label", re: /\b(?:slice|sprint|iteration|milestone)\s*#?\d+[a-z]?\b/i },
  { id: "review-chatter", re: /\b(?:cleared|approved|signed[- ]off|reviewed)\s+by\b|\bsign-?off from\b|\bper (?:the )?(?:review|approval)\b|\bsee (?:the )?review comment\b|\bas agreed with\b/i },
    { id: "internal-path", re: /(?:\/Users\/[^\s/]+\/|\/home\/[^\s/]+\/|[A-Za-z]:\\Users\\|~\/)/i },
  { id: "tool-or-model-name", re: /\b(?:claude|anthropic|chatgpt|gpt-?\d|openai|gemini|copilot|llm|ai[- ]generated|generated (?:with|by))\b/i },
  { id: "bot-attribution", re: /co-authored-by\s*:/i },
];
export const SECRET_PATTERNS = [
  { id: "stripe-key", re: /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{10,}/ },
  { id: "stripe-webhook-secret", re: /\bwhsec_[A-Za-z0-9]{10,}/ },
  { id: "private-key-block", re: /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/ },
  { id: "aws-access-key", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { id: "google-api-key", re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { id: "github-token", re: /\bgh[pousr]_[A-Za-z0-9]{20,}/ },
  { id: "generic-bearer", re: /\bBearer\s+[A-Za-z0-9._-]{30,}/ },
];
export const REQUIRED_FILES = [
  ["README", ["README.md", "README"]], ["CONTRIBUTING", ["CONTRIBUTING.md", ".github/CONTRIBUTING.md"]], ["issue template", [".github/ISSUE_TEMPLATE"]],
  ["LICENSE", ["LICENSE", "LICENSE.md", "LICENSE.txt"]], ["code of conduct", ["CODE_OF_CONDUCT.md", ".github/CODE_OF_CONDUCT.md"]], ["security policy", ["SECURITY.md", ".github/SECURITY.md"]],
  ["PR template", [".github/pull_request_template.md", ".github/PULL_REQUEST_TEMPLATE.md", "pull_request_template.md"]], ["AGENTS.md", ["AGENTS.md"]], ["code owners", ["CODEOWNERS", ".github/CODEOWNERS", "docs/CODEOWNERS"]],
  ["dependency updates", [".github/dependabot.yml", ".github/dependabot.yaml", "renovate.json", ".github/renovate.json"]],
  ["lint and format config", ["eslint.config.js", "eslint.config.mjs", ".eslintrc.json", ".eslintrc.cjs", ".prettierrc", ".prettierrc.json", ".editorconfig", ".markdownlint.json", ".markdownlint.yaml", ".markdownlint-cli2.yaml", "ruff.toml", "pyproject.toml"]],
  ["changelog", ["CHANGELOG.md"]], [".env.example", [".env.example"]],
];

const v = (rule, message) => ({ rule, message });
const sha = (s) => createHash("sha256").update(s).digest("hex");

export function checkCommit(message) {
  const out = []; const lines = String(message).replace(/\r/g, "").split("\n"); const subject = lines[0] ?? "";
  const m = SUBJECT.exec(subject);
  if (!m) out.push(v("commit-format", "subject must be type(optional scope): summary, with type one of " + COMMIT_TYPES.join(", ")));
  if (subject.length > 72) out.push(v("commit-length", `subject is ${subject.length} characters (limit 72)`));
  if (m) {
    const summary = m[5]; const first = summary.split(/\s+/)[0].toLowerCase().replace(/[^a-z]/g, "");
    if (/[A-Z]/.test(summary[0])) out.push(v("commit-case", "summary starts with a capital letter; use lower case"));
    if (summary.endsWith(".")) out.push(v("commit-period", "summary ends with a full stop"));
    if (/(?:ed|ing)$/.test(first) && !NOT_IMPERATIVE_OK.has(first)) out.push(v("commit-imperative", `summary starts with "${first}": use the imperative (add, fix, remove)`));
    if (/s$/.test(first) && !/ss$/.test(first) && !THIRD_PERSON_OK.has(first) && first.length > 3) out.push(v("commit-imperative", `summary starts with "${first}": use the imperative (add, not adds)`));
  }
  if (lines.length > 1 && lines[1].trim() !== "") out.push(v("commit-blank-line", "leave a blank line between the subject and the body"));
  for (const p of INTERNAL_PATTERNS) if (p.re.test(message)) out.push(v(p.id, "internal note, tool or model name, or attribution in a commit message"));
  for (const p of SECRET_PATTERNS) if (p.re.test(message)) out.push(v("secret:" + p.id, "secret pattern in a commit message"));
  return out;
}

export function checkBranch(name, usernames = []) {
  const out = [];
  if (name === "main") return out;                                               // main is exempt
  const m = /^([a-z0-9]+(?:-[a-z0-9]+)*)\/([a-z0-9]+(?:-[a-z0-9]+)*)$/.exec(name);
  if (!m) { out.push(v("branch-format", "use username/short-name or feature-name/short-description: lower case, dashes, one slash")); return out; }
  for (const [label, part] of [["first part", m[1]], ["second part", m[2]]]) if (part.split("-").length > 3) out.push(v("branch-length", `${label} has ${part.split("-").length} words (at most three, joined by dashes)`));
  if (name.length > 50) out.push(v("branch-length", "branch name is longer than 50 characters"));
  if (usernames.length && !usernames.includes(m[1]) && /^(?:fix|feat|docs|chore|test|ci|refactor)$/.test(m[1])) out.push(v("branch-kind", "a commit type is not a feature name or a username"));
  return out;
}

const stripComments = (s) => s.replace(/<!--[\s\S]*?-->/g, "");
export function checkPr(body, { requireTicked = false } = {}) {
  const out = []; const text = String(body).replace(/\r/g, "");
  const heads = [...text.matchAll(/^##\s+(.+?)\s*$/gm)].map((m) => ({ title: m[1].trim().toLowerCase(), at: m.index, end: m.index + m[0].length }));
  const need = ["description", "acceptance criteria", "testing"];
  const order = need.map((n) => heads.findIndex((h) => h.title === n));
  need.forEach((n, i) => { if (order[i] < 0) out.push(v("pr-section-missing", `missing the "## ${n === "acceptance criteria" ? "Acceptance criteria" : n.charAt(0).toUpperCase() + n.slice(1)}" section`)); });
  if (order.every((i) => i >= 0) && !(order[0] < order[1] && order[1] < order[2])) out.push(v("pr-section-order", "sections must be Description, Acceptance criteria, Testing in that order"));
  const sect = (n) => { const i = heads.findIndex((h) => h.title === n); if (i < 0) return null; const next = heads.find((h, j) => j > i); return stripComments(text.slice(heads[i].end, next ? next.at : undefined)).trim(); };
  const desc = sect("description"); if (desc !== null && desc.length < 15) out.push(v("pr-description-empty", "the Description section is empty or too short to say what and why"));
  const ac = sect("acceptance criteria");
  if (ac !== null) {
    const items = ac.split("\n").filter((l) => /^\s*(?:[-*+]|\d+[.)])\s+/.test(l));
    const boxes = items.filter((l) => /^\s*[-*+]\s+\[[ xX]\]\s+\S/.test(l));
    if (!items.length) out.push(v("pr-criteria-empty", "Acceptance criteria has no list items"));
    else if (boxes.length !== items.length) out.push(v("pr-criteria-not-checkboxes", `${items.length - boxes.length} criteria item(s) are not checkboxes ("- [ ] ...")`));
    if (boxes.length && boxes.length < 2) out.push(v("pr-criteria-few", "list at least two checkable criteria"));
    if (requireTicked && boxes.some((l) => /\[ \]/.test(l))) out.push(v("pr-criteria-unticked", "an acceptance criterion is not ticked"));
  }
  const tg = sect("testing"); if (tg !== null) out.push(...checkTesting(tg));
  for (const p of INTERNAL_PATTERNS) if (p.re.test(text)) out.push(v(p.id, "internal note, tool or model name, or attribution in a pull request"));
  for (const p of SECRET_PATTERNS) if (p.re.test(text)) out.push(v("secret:" + p.id, "secret pattern in a pull request"));
  return out;
}

// The Testing section holds only notes a reviewer can use: how to run it, what was checked in plain words, what was NOT tested, and an image or capture only where it helps.
// No process jargon (head hashes, floors, scan or script names, mutation counts, coverage numbers).
export const TESTING_JARGON = [
  { id: "head-hash", re: /\b(?:head|commit|sha)\s*[:=]?\s*[0-9a-f]{7,40}\b|\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{9,40}\b/i },
  { id: "floor", re: /\bfloors?\b/i }, { id: "gate-or-scan-name", re: /\b(?:okf:check|scan:[a-z-]+|gate|scans?)\b/i },
  { id: "mutation-or-deliberate-break", re: /\bmutation|deliberate(?:ly)? break|breaks? (?:were|was) (?:each )?caught\b/i }, { id: "coverage-number", re: /\bcoverage\b[^.\n]{0,30}\d|\d+(?:\.\d+)?\s*(?:%|percent)[^.\n]{0,20}coverage/i },
  { id: "test-count-summary", re: /\b\d{2,}\s+tests?\b[^.\n]{0,40}\b(?:passed|passing)\b|\btest output summary\b/i },
];
export function checkTesting(text) {
  const out = []; const s = stripComments(String(text)).trim();
  if (s.length < 8) return [v("pr-testing-empty", "the Testing section is empty")];
  if (/^not applicable\b[:,.\s-]*(.*)$/i.test(s)) { const reason = s.replace(/^not applicable[:,.\s-]*/i, ""); if (reason.length < 10) out.push(v("pr-testing-reason", 'write "not applicable" with a reason, for example "not applicable: documentation only change"')); return out; }
  if (s.length > 900) out.push(v("pr-testing-too-long", "keep Testing short: the commands, 3 to 6 plain behaviours, and what was not tested"));
  if (!(/\b(?:npm|npx|node|pnpm|yarn|pytest|vitest|jest|tsc|python3?|pip|make|go test|cargo test|git|curl)\b/i.test(s) || /\bruns?\b[^.\n]{0,20}`[^`\n]{3,}`/i.test(s))) out.push(v("pr-testing-no-command", "say how to run it: give the exact command"));
  const bullets = s.split("\n").filter((l) => /^\s*[-*+]\s+\S/.test(l)).length; const checkedLine = /\bchecked\b[:\s]+([^\n]+)/i.exec(s); const items = Math.max(bullets, checkedLine ? checkedLine[1].split(/;|\.\s/).filter((x) => x.trim().length > 6).length : 0);
  if (items < 3) out.push(v("pr-testing-few-checks", "list at least three behaviours that were checked, in plain words")); if (items > 8) out.push(v("pr-testing-too-many-checks", "keep it to the behaviours a reviewer needs (3 to 6)"));
  if (!/\bnot (?:tested|run|checked|exercised)\b|\bnothing (?:was )?left untested\b/i.test(s)) out.push(v("pr-testing-no-untested-line", 'state what was not tested, as a fact, for example "Not tested against the real service."'));
  for (const j of TESTING_JARGON) if (j.re.test(s)) out.push(v("pr-testing-jargon:" + j.id, "process jargon or a number a reviewer cannot use"));
  return out;
}

// Hashes (sha256 of the normalised lower-case words, one to three words) of generic internal role titles. Always on; --terms and --hash-terms add to it. They hide nothing a reader could not guess.
const DEFAULT_TERM_HASHES = new Set([
  "29f29d7d5d70e021cbb65d12519bbab5fef18908d9f2ecac32a033bb97f0c938",
  "2e2b8ffc68d369de1e758fde933c375d3211fa317244a22a95242782bff581f9",
  "4658efeda4408d5de95668aa1a45fdf7c470d1ac9e785587c6b6c88eb8febadd",
  "4e471e9a4561b89dc13442e45b2066f1f32b7425d4b2b79d062722b3b1059c4e",
  "655a564c6c7a39c82640c46b4aa37a42c9e9548771ead3244288876379ee0560",
  "780e7173f5c9101ad17770f3dd7fbc55f3ee708dfca1e3ce7ea254f9a4e124d2",
  "994c893bb93e0dcb5fedba404533e04be996fd673b61d65facd50a0ed99c0749",
  "9e65bcccc4375983bfa6f414bdd0fd31eac3cba569606aabc4819db46d870c97",
  "a9a90a954f8267306ffecd1af605d0eb6233b7a3fd5438aa79847a85da0f3442",
  "bab322e905a52cc96f77da9d187c0f0abbbb3767e59d9c72497d148d8dc61d77",
  "bbca365a806788a2b3d073114822471d177727e7cc7e3032a275ff2f8e71bdf6",
  "e38940071073538b1114ee7c6f25af2606bfa7c3e1f7ec2e7cf05f167aef9668",
  "e5d352c52aadf7947e5070b399663862281c0f19e31200014f1580507835daef",
  "ed870b30a59b59d2fcfdf58bbd732b4feb5747c59c5880199fa774a52c0c6620",
  "fb71bbf8d013c3605bb257292b394a96a005a54c74db7a070cdf8c50528bd2ea",
  "ffe5c1ade247add2dce2a820d18aea0b93587a872aad9e7fada839d40471f120",
]);
// The same for each single word of those titles: a window of words is only hashed when every word is on this list (speed).
const DEFAULT_WORD_HASHES = new Set([
  "1562206543da764123c21bd524674f0a8aaf49c8a89744c97352fe677f7e4006",
  "16367aacb67a4a017c8da8ab95682ccb390863780f7114dda0a0e0c55644c7c4",
  "19c64195eb8f22c39b4bad63078823ddd82e6d61847b25f1f5b969be6c891661",
  "1fe289205936c3fdb61158223892c7a8bee6ff4dfa085ea1c094ce0294e32114",
  "28391d3bc64ec15cbb090426b04aa6b7649c3cc85f11230bb0105e02d15e3624",
  "2c6ef0f0d0e4cc6e9c15d05e0480151d4e3d0b8baa0423e660330d47f56e1a66",
  "2d70999ae1805e4bcef9b4ab3a4b827f578c61740f30076fcdc35c7ae7f586b3",
  "3608e4bd0e693177369e17f48cdf750eb962b86aaac1bf6b50c7a46d52f7d94b",
  "3cdc6d6e23e0f9475e986208c25b453d7aca1b947d527659c718359b91c81c06",
  "5364b92e50b1944f33d10f662b1c90a18a004ed8da1434376c41cde8f920aede",
  "5e8c9902207afaeb7120430c585a445f21e92932081d64bc99f80e4925bcb002",
  "6201111b83a0cb5b0922cb37cc442b9a40e24e3b1ce100a4bb204f4c63fd2ac0",
  "88fa0d759f845b47c044c2cd44e29082cf6fea665c30c146374ec7c8f3d699e3",
  "8c85b6639e62e10b8330a8b883004b43c119053d7d62b512a98c77eb069627a7",
  "9285827b8031a1dbe7d1d04eb8a08c8891ee424a8002cfc7dd2df3d82cbff611",
  "a51146d38077ff992eba84cf1d5e9b249073503eb74868699016153b031a38f7",
  "a575b79868a2336db378ac89cb6c7d93272b4bb8e74d1096e8630765cf480ef5",
  "acef2c15bcd349db900dffece73e1256e881c4416fc1f2d3a494640183490d9a",
  "b93006774cbdd4b299389a03ac3d88c3a76b460d538795bc12718011a909fba5",
  "d4735e3a265e16eee03f59718b9b5d03019c07d8b6c51f90da3a666eec13ab35",
  "da4270e3735a3418c9d462af2e17d045132dede43df058e85b1f0399fcf96f1b",
  "e2a530e251d3675034d23f5c5f87f54ec3182a088ba7d13350824794f8e6b76e",
  "e3456bc1f4d270f4a97933758645fdc21e39642b31ca343c1818f7972ac27906",
  "ef7d74898c22a4bf0be437d30987bc945310dcdf1ddb48a6bce085f376b302ae",
  "f44ceb062e35dfeea6ed7f8524d53bb0bff19f553e25cae7ef4850e4185ccbba",
]);
const ZERO_WIDTH = /[\u200B-\u200D\u2060\uFEFF\u00AD]/g;
/** The words of one line for the hashed lists: Unicode NFKC (fullwidth letters become plain), zero-width and soft-hyphen characters removed, lower case, punctuation and hyphens as separators (or kept inside a word when `keepHyphen`), a trailing possessive removed. */
function wordsOf(line, keepHyphen) {
  const s = line.normalize("NFKC").replace(ZERO_WIDTH, "").toLowerCase().replace(/[\u2018\u2019\u02BC`\u00B4]/g, "'");
  return (s.match(keepHyphen ? /[a-z0-9][a-z0-9'-]*/g : /[a-z0-9][a-z0-9']*/g) ?? []).map((w) => w.replace(/'s$/, "").replace(/'+$/, "")).filter(Boolean);
}
/** -> the set of line numbers (1-based, the line where the phrase starts) holding a phrase of one to three words whose hash is in `hashes`, as written or with the last word in the singular. A phrase may run over a line break inside a paragraph (a blank line ends the paragraph). With `wordFilter`, only windows whose words are all on that list are hashed. */
function hashedTermLines(text, hashes, wordFilter) {
  const lines = String(text).split("\n"), hits = new Set(), memo = new Map();
  const h = (x) => { let r = memo.get(x); if (r === undefined) { if (memo.size > 100000) memo.clear(); r = sha(x); memo.set(x, r); } return r; };
  const sing = (w) => (w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w);
  const okWord = (w) => !wordFilter || wordFilter.has(h(w)) || wordFilter.has(h(sing(w)));
  const scan = (toks) => {
    const good = toks.map((t) => okWord(t[0]));
    for (let k = 0; k < toks.length; k++) for (let n = 1; n <= 3 && k + n <= toks.length; n++) {
      if (!good[k + n - 1]) break; const w = toks.slice(k, k + n).map((t) => t[0]); if (hits.has(toks[k][1])) break;
      if (hashes.has(h(w.join(" "))) || hashes.has(h([...w.slice(0, -1), sing(w[n - 1])].join(" ")))) { hits.add(toks[k][1]); break; }
    }
  };
  for (const keep of [false, true]) {
    let toks = []; const flush = () => { scan(toks); toks = []; };
    lines.forEach((line, i) => { if (!line.trim()) return flush(); for (const w of wordsOf(line, keep)) toks.push([w, i + 1]); }); flush();
  }
  return hits;
}

export function checkTerms(text, { terms = [], hashTerms = new Set() } = {}) {
  const out = []; const lines = String(text).split("\n");
  lines.forEach((line, i) => {
    for (const p of INTERNAL_PATTERNS) if (p.re.test(line)) out.push({ ...v(p.id, "internal note"), line: i + 1 });
    for (const t of terms) if (t && new RegExp("(?<![\\w])" + t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?![\\w])", "i").test(line)) out.push({ ...v("private-term", "a term from the private list"), line: i + 1 });
  });
  for (const n of hashedTermLines(text, DEFAULT_TERM_HASHES, DEFAULT_WORD_HASHES)) out.push({ ...v("hashed-term", "a term from the hashed list"), line: n });
  if (hashTerms.size) for (const n of hashedTermLines(text, hashTerms)) if (!out.some((x) => x.rule === "hashed-term" && x.line === n)) out.push({ ...v("hashed-term", "a term from the hashed list"), line: n });
  return out;
}
export function checkSecrets(text) { const out = []; String(text).split("\n").forEach((l, i) => { for (const p of SECRET_PATTERNS) if (p.re.test(l)) out.push({ ...v("secret:" + p.id, "secret pattern"), line: i + 1 }); }); return out; }
export function checkRepo(dir) {
  const out = [];
  for (const [label, paths] of REQUIRED_FILES) {
    const ok = paths.some((p) => { const f = join(dir, p); if (!existsSync(f)) return false; return statSync(f).isDirectory() ? readdirSync(f).length > 0 : true; });
    if (!ok) out.push(v("repo-missing-file", `missing: ${label} (${paths[0]})`));
  }
  return out;
}

// ---- small atomic commits, squash merges (heuristics: file and line counts cannot prove "one logical change", they catch the common failures) ----
export const WIP = /^(?:(?:wip|tmp|temp|todo|oops|asdf|checkpoint|save|fix up|more changes|updates?|changes?|misc)\b|(?:fixup|squash|amend)!)|\bwip\b/i;
const isTest = (p) => /(?:^|\/)(?:tests?|__tests__|spec)\//i.test(p) || /\.(?:test|spec)\.[a-z]+$/i.test(p);
const isDocs = (p) => /\.(?:md|mdx|txt|rst)$/i.test(p) || /(?:^|\/)docs?\//i.test(p) || /^okf\//.test(p);
const isCi = (p) => /^\.github\//.test(p) || /(?:^|\/)(?:Dockerfile|Makefile)$/.test(p) || /\.ya?ml$/.test(p) && /ci|workflow|pipeline/i.test(p);
const isConfig = (p) => /(?:^|\/)(?:package(?:-lock)?\.json|tsconfig[^/]*\.json|\.[a-z]*rc[^/]*|[^/]*\.config\.[a-z]+|\.editorconfig|\.gitignore|dependabot\.ya?ml)$/i.test(p);
export const fileKind = (p) => isTest(p) ? "test" : isDocs(p) ? "docs" : isCi(p) ? "ci" : isConfig(p) ? "config" : "code";
// A lockfile is generated, so its lines are not counted in the line cap: a dependency and its lockfile stay in one commit. Only the exact file name counts.
const isLockfile = (p) => p.split("/").pop() === "package-lock.json";
export function checkAtomic(commit, { maxFiles = 12, maxLines = 400 } = {}) {
  const out = []; const subject = String(commit.message).split("\n")[0]; const m = SUBJECT.exec(subject); const type = m ? m[1] : null; const files = commit.files ?? [];
  if (WIP.test(subject)) out.push(v("commit-wip", "a wip, fixup or placeholder commit does not belong in the history"));
  if (/;|\s\+\s|\s&\s/.test(m ? m[5] : subject) || (m && SUBJECT.test((m[5].split(/\s(?:and|then)\s/)[1] ?? "") ) ) ) out.push(v("commit-multiple-changes", "the subject describes more than one change; make one commit per logical change"));
  const kinds = new Set(files.map((f) => fileKind(f.path))); const lines = files.filter((f) => !isLockfile(f.path)).reduce((n, f) => n + (f.added ?? 0) + (f.deleted ?? 0), 0);
  if (files.length > maxFiles) out.push(v("commit-too-many-files", `${files.length} files changed (cap ${maxFiles}); split it`));
  if (lines > maxLines) out.push(v("commit-too-many-lines", `${lines} lines changed (cap ${maxLines}); split it`));
  if (type === "docs" && files.some((f) => ["code", "test", "ci"].includes(fileKind(f.path)))) out.push(v("commit-type-mismatch", "a docs commit changes code, tests or CI"));
  if (type === "test" && files.some((f) => fileKind(f.path) !== "test")) out.push(v("commit-type-mismatch", "a test commit changes files that are not tests"));
  if (type === "ci" && files.some((f) => ["code", "test"].includes(fileKind(f.path)))) out.push(v("commit-type-mismatch", "a ci commit changes code or tests"));
  if ((type === "feat" || type === "fix") && files.some((f) => fileKind(f.path) === "code") && !files.some((f) => fileKind(f.path) === "test")) out.push(v("commit-tests-with-code", "code changed without a test change in the same commit"));
  if (kinds.has("ci") && kinds.has("code") && type && type !== "ci" && type !== "build") out.push(v("commit-mixed-concerns", "CI files and code changed together"));
  return out;
}
export function checkSquash(title, body) {
  const out = []; const t = String(title).trim(); const stripped = t.replace(/\s\(#\d+\)$/, "");
  const m = SUBJECT.exec(stripped);
  if (!m) out.push(v("squash-title-format", "the squash title must be a conventional commit subject, optionally ending with (#number)"));
  if (stripped.length > 72) out.push(v("squash-title-length", "the squash title is longer than 72 characters"));
  if (WIP.test(stripped)) out.push(v("squash-title-wip", "the squash title is a wip or placeholder"));
  const b = String(body ?? "").trim();
  if (b.length < 20) out.push(v("squash-body-empty", "the squash body must say what changed and why"));
  if (/^[*-]\s*(?:wip|fixup|squash|merge branch|oops)/im.test(b) || /^(?:wip|fixup!|squash!)/im.test(b)) out.push(v("squash-body-intermediate-commits", "the body lists intermediate wip or fixup commits; write one clean description"));
  for (const p of INTERNAL_PATTERNS) if (p.re.test(t + "\n" + b)) out.push(v(p.id, "internal note, tool or model name, or attribution in the squash message"));
  for (const p of SECRET_PATTERNS) if (p.re.test(t + "\n" + b)) out.push(v("secret:" + p.id, "secret pattern in the squash message"));
  return out;
}
export function readRange(range, cwd = process.cwd()) {
  const git = (...a) => execFileSync("git", a, { cwd, encoding: "utf8", maxBuffer: 50e6, env: withoutGitEnv() });
  return git("rev-list", "--reverse", range).split("\n").filter(Boolean).map((sha) => ({ sha: sha.slice(0, 8), message: git("log", "-1", "--format=%B", sha).trim(),
    files: git("show", "--numstat", "--format=", sha).split("\n").filter(Boolean).map((l) => { const [a, d, ...p] = l.split("\t"); return { path: p.join("\t"), added: Number(a) || 0, deleted: Number(d) || 0 }; }) }));
}

// ---- hygiene: a working repository holds only product, code and timeless documentation (deterministic patterns; they catch the common failures and cannot judge tone) ----
// Rules (codes H1 to H6): H1 dated or report-style file name; H2 date or run stamp in a README; H3 first-person pronoun in documentation; H4 internal or private term;
// H5 to-do or fix-me work marker; H6 status commentary beyond a one-line maturity label. Exceptions: a line `<allow-file>` entry `RULE PATH-GLOB reason` (reason of at least 10 characters), or the marker
// `hygiene-allow: RULE reason` on the same line or the line above (see parseAllow and allowed). A missing reason is itself a violation.
export const HYGIENE_RULES = { H1: "hygiene-dated-name", H2: "hygiene-readme-date", H3: "hygiene-first-person", H4: "hygiene-internal-term", H5: "hygiene-todo", H6: "hygiene-status" };
const MONTH = "(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)";
const ISO_DATE = /\b20\d\d-\d\d-\d\d\b/;
const LONG_DATE = new RegExp(`\\b\\d{1,2}(?:st|nd|rd|th)? ${MONTH}\\.? 20\\d\\d\\b|\\b${MONTH}\\.? (?:\\d{1,2}(?:st|nd|rd|th)?,? )?20\\d\\d\\b`);
const RUN_STAMP = new RegExp(`\\b(?:last[\\s_-]*(?:run|updated)|updated[\\s_-]*on|generated[\\s_-]*on|tested[\\s_-]*on|run[\\s_-]*on|test[\\s_-]*time)\\b|\\bas of (?:\\d|${MONTH}\\b|20\\d\\d)`, "i");
const CODE_EXT = /\.(?:m?[jt]sx?|cjs|py|rb|go|rs|java|kt|swift|c|cc|cpp|h|hpp|sh|bash|sql|css|scss|ya?ml|toml|lock)$/i;
const NAME_EXEMPT = /(?:^|\/)(?:CHANGELOG|RELEASE[-_]?NOTES|release[-_]notes)(?:\.[a-z]+)?$|(?:^|\/)releases?\//;     // a changelog and release notes may carry dates
const PROSE_EXEMPT = /(?:^|\/)(?:CHANGELOG|LICEN[CS]E|NOTICE|CODE_OF_CONDUCT|CODEOWNERS)(?:\.[a-z]+)?$/i;       // legal text and a changelog speak as the project or carry dates
const isDocPath = (p) => /\.(?:md|mdx|txt|rst)$/i.test(p);
const isReadmePath = (p) => /(?:^|\/)README(?:\.[a-z]+)?$/i.test(p);
// A first-person pronoun as a whole word: not part of a path, a hyphenated word or an address (us-east-1, I/O, my.conf), and not a Roman numeral (Part I, a heading "I.").
const PRONOUN = /(?<![\w./@-])(?:I|[Ww]e|[Mm]y|[Mm]e|[Oo]ur|us)(?![\w/@-]|\.\w)/g;
const ROMAN = /\b(?:Part|Chapter|Type|Phase|Step|Class|Level|Tier|Section|Appendix|Option|Annex|Version|Volume|Edition|Grade)\s+I\b|^\s*(?:#+\s*)?I[.)]\s/g;
// Files whose text is scanned for markers and terms: documentation and source (not lock files, JSON data or images). The marker is built from two parts so that this file does not contain it.
const isTextPath = (p) => (isDocPath(p) || CODE_EXT.test(p)) && !/(?:^|[\/.-])lock(?:\.[a-z]+)?$|\.lock$/i.test(p);
// An upper-case marker anywhere, or the word in any case written as a marker (followed by a colon, a bracket or a spaced dash). A plain noun in a sentence (a list of them, or the plural) is not a marker. Built from parts so that this file does not contain the words.
const MARKER_UPPER = new RegExp("\\b(?:" + "TO" + "DO|FIX" + "ME)\\b");
const MARKER_SYNTAX = new RegExp("(?<![\\w-])(?:" + "to" + "do|fix" + "me)(?=\\s*[:(\\[]|\\s+-\\s)", "i");
const workMarker = (t) => MARKER_UPPER.exec(t) ?? MARKER_SYNTAX.exec(t);
// H4 reuses the internal-note patterns of the terms check (not its "~/" path pattern, which documentation uses for ordinary paths) and adds generic process wording and absolute home paths.
// NO name, role title or team name is written in this file: those come from the caller's lists (--terms, or the hashed list --hash-terms), so that the checker itself never carries them.
export const HYGIENE_INTERNAL = [
  { id: "process-wording", re: /\b[Ss]ign(?:s|ed)?[- ]off\b(?!-by)|\bstand-?ups?\b|\bretrospectives?\b/ },
  { id: "home-path", re: /\/Users\/[^\s/]+\/|\/home\/[^\s/]+\/|[A-Za-z]:\\Users\\/ },
];
// The reused patterns, without the "~/" path pattern and without "generated by/with" (a file header such as "Generated by tsc" is ordinary in a repository).
const HYGIENE_REUSED = INTERNAL_PATTERNS.filter((q) => q.id !== "internal-path").map((q) => ({ ...q, re: new RegExp(q.re.source.replace("|ai[- ]generated|generated (?:with|by)", ""), q.re.flags) }));
// H6 (README only): an explicit status phrase. One short line is a maturity label ("Status: work in progress."); a longer line, a second sentence or a second status line is commentary. Table rows are product facts and are skipped.
const STATUS_PHRASE = /\b(?:work in progress|under construction|not (?:yet )?(?:ready|supported|published|stable)|coming soon|being built|early days|nothing here is)\b/i;
const hv = (code, path, line, message) => ({ rule: HYGIENE_RULES[code], code, path, line, message });

/** The lines of a document with what is not prose removed: code fences, quoted blocks, HTML comments, inline code and link targets. Each entry is { n, raw, text } with text "" for a skipped line. */
export function proseLines(text, { comments = false } = {}) {
  let fence = null, comment = false;
  return String(text).replace(/\r/g, "").split("\n").map((raw, i) => {
    const n = i + 1, f = /^\s*(```+|~~~+)/.exec(raw);
    if (fence) { if (f && f[1][0] === fence[0] && f[1].length >= fence.length) fence = null; return { n, raw, text: "" }; }
    if (f) { fence = f[1]; return { n, raw, text: "" }; }
    let t = raw;
    if (comment) { const e = t.indexOf("-->"); if (e < 0) return { n, raw, text: "" }; comment = false; t = t.slice(e + 3); }
    t = comments ? t.replace(/<!--|-->/g, " ") : t.replace(/<!--[\s\S]*?-->/g, " "); const o = comments ? -1 : t.indexOf("<!--"); if (o >= 0) { comment = true; t = t.slice(0, o); }
    if (/^\s*>/.test(t)) return { n, raw, text: "" };
    t = t.replace(/`+[^`]*`+/g, " ").replace(/\]\([^)]*\)/g, "]").replace(/<https?:[^>]*>|https?:\/\/\S+/g, " ");
    return { n, raw, text: t };
  });
}

/** Parses an allow file: one `RULE PATH-GLOB reason` per line (# comments, blank lines ignored). -> { entries: [{ rule, glob, reason }], problems: [violation] } */
export function parseAllow(text, file = ".hygiene-allow") {
  const entries = [], problems = [];
  String(text).split("\n").forEach((l, i) => {
    const line = l.trim(); if (!line || line.startsWith("#")) return;
    const m = /^(H[1-6])\s+(\S+)\s+(\S[\s\S]*)$/.exec(line);
    if (!m || m[3].trim().length < 10) problems.push(hv(m ? m[1] : "H1", file, i + 1, "an allow entry is RULE PATH-GLOB and a reason of at least 10 characters"));
    else entries.push({ rule: m[1], glob: m[2], reason: m[3].trim(), line: i + 1 });
  });
  return { entries, problems };
}
export const globRe = (g) => new RegExp("^" + g.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\?/g, "[^/]").replace(/\*\*\//g, "\u0001").replace(/\*\*/g, "\u0000").replace(/\*/g, "[^/]*").replace(/\u0001/g, "(?:.*/)?").replace(/\u0000/g, ".*") + "$");
const MARKER = /hygiene-allow:\s*(H[1-6])\b\s*(.*)$/;

/** -> the violations of `files` ([{ path, text }]) against rules H1 to H6. `allow` is parseAllow(...).entries; `terms` and `hashTerms` are the private term lists of the terms check (H4). */
export const ALLOW_MAX_FILES = 5, ALLOW_LONG_REASON = 30;     // an allow entry that matches more than this many files needs a reason of at least this many characters; a glob with no literal name in it is never accepted
export function checkHygiene(files, { allow = [], terms = [], hashTerms = new Set(), allowFile = ".hygiene-allow" } = {}) {
  const out = [], rules = allow.map((a) => ({ ...a, re: globRe(a.glob) }));
  for (const a of [...rules]) {                                    // an entry that is refused is a violation of its own and silences nothing
    const n = files.filter((f) => a.re.test(f.path)).length, none = !/[A-Za-z0-9_]/.test(a.glob.replace(/\[[^\]]*\]/g, "")), many = n > ALLOW_MAX_FILES && String(a.reason ?? "").length < ALLOW_LONG_REASON;
    if (none) out.push(hv(a.rule, allowFile, a.line ?? 0, `the allow entry "${a.glob}" names no file: an exception covers named files, not every file`));
    else if (many) out.push(hv(a.rule, allowFile, a.line ?? 0, `the allow entry "${a.glob}" covers ${n} files (more than ${ALLOW_MAX_FILES}): give a reason of at least ${ALLOW_LONG_REASON} characters or name fewer files`));
    if (none || many) rules.splice(rules.indexOf(a), 1);
  }
  for (const { path, text } of files) {
    const found = [], lines = proseLines(text), inc = proseLines(text, { comments: true }), raw = String(text).replace(/\r/g, "").split("\n"), doc = isDocPath(path), prose = doc && !PROSE_EXEMPT.test(path);
    const base = path.split("/").pop();
    if (!NAME_EXEMPT.test(path) && !CODE_EXT.test(base)) {
      if (/(?:^|[-_.])(?:20\d\d-\d\d-\d\d|20\d\d\d\d\d\d)(?:[-_.]|$)/.test(base)) found.push(hv("H1", path, 0, `the file name carries a date (${base}): a working repository holds timeless files`));
      else if (/(?:^|[-_.])(?:results?|reports?|audits?|retro(?:spective)?|run-?logs?)(?:[-_.]|$)/i.test(base)) found.push(hv("H1", path, 0, `the file name is a report or results file (${base}): keep reports out of the repository`));
    }
    if (prose) for (const l of inc) { const t = l.text.replace(ROMAN, " "); const m = [...t.matchAll(PRONOUN)][0]; if (m) found.push(hv("H3", path, l.n, `the first-person word "${m[0]}": write about the product in the third person, without a narrator`)); }
    if (isTextPath(path)) for (const l of doc ? inc : String(text).replace(/\r/g, "").split("\n").map((t, i) => ({ n: i + 1, text: t }))) { const m = workMarker(l.text); if (m) found.push(hv("H5", path, l.n, `a ${m[0]} marker: finish the work or open an issue, and keep the file timeless`)); }
    if (isTextPath(path)) {
      const rawLines = String(text).replace(/\r/g, "").split("\n");
      for (const r of checkTerms(rawLines.join("\n"), { terms, hashTerms })) if (r.rule === "private-term" || r.rule === "hashed-term") found.push(hv("H4", path, r.line, "a name or term from the private list: write about the product, not about people or teams"));
      rawLines.forEach((t, i) => { const p = [...HYGIENE_REUSED, ...HYGIENE_INTERNAL].find((q) => q.re.test(t)); if (p) found.push(hv("H4", path, i + 1, `internal wording (${p.id}): a repository describes the product, not who reviewed it or how the work was run`)); });
    }
    if (isReadmePath(path)) { let seen = 0; for (const l of lines) { if (/^\s*\|/.test(l.text) || !STATUS_PHRASE.test(l.text)) continue; const label = l.text.replace(/[*_#>]/g, "").replace(/^\s*status\s*:\s*/i, "").trim(); seen += 1; if (label.length > 40 || /[.!?]\s+\S/.test(label) || seen > 1) found.push(hv("H6", path, l.n, "status commentary beyond a one-line maturity label: keep one short line such as \"Status: beta\" and leave the story out")); } }
    if (isReadmePath(path)) for (const l of lines) if (l.text && (ISO_DATE.test(l.text) || LONG_DATE.test(l.text) || RUN_STAMP.test(l.text))) found.push(hv("H2", path, l.n, "a date or a run stamp in a README: say what the product does, not when it last ran"));
    for (const f of found) {
      const here = raw[f.line - 1] ?? "", above = raw[f.line - 2] ?? "", m = MARKER.exec(here) ?? (f.line > 1 ? MARKER.exec(above) : null);
      if (m && m[1] === f.code) { if (m[2].replace(/-->|\*\/|\s+/g, " ").trim().length < 10) out.push(hv(f.code, path, f.line, "a hygiene-allow marker needs a reason of at least 10 characters")); continue; }
      if (rules.some((a) => a.rule === f.code && a.re.test(path))) continue;
      out.push(f);
    }
  }
  return out;
}

/** The files of a directory to check: the tracked files when it is a git work tree, else every file below it (not .git or node_modules); text files under 1 MB only. */
export function readHygieneFiles(dir) {
  let names;
  try { names = execFileSync("git", ["-C", dir, "ls-files", "-z"], { encoding: "utf8", maxBuffer: 50e6 }).split("\0").filter(Boolean); }
  catch { names = []; const walk = (d, rel) => { for (const e of readdirSync(d, { withFileTypes: true })) { if (e.name === ".git" || e.name === "node_modules") continue; const r = rel ? rel + "/" + e.name : e.name; if (e.isDirectory()) walk(join(d, e.name), r); else names.push(r); } }; walk(dir, ""); }
  const out = [];
  for (const path of names) { const f = join(dir, path); try { const st = statSync(f); if (!st.isFile() || st.size > 1e6) continue; const text = readFileSync(f, "utf8"); if (!text.includes("\u0000")) out.push({ path, text }); } catch { /* unreadable or removed */ } }
  return out;
}

function main(argv) {
  const [cmd, ...rest] = argv; const opt = (n) => { const i = rest.indexOf(n); return i >= 0 ? rest[i + 1] : null; };
  const pos = rest.filter((x, i) => !x.startsWith("--") && !["--usernames", "--terms", "--hash-terms", "--max-files", "--max-lines", "--allow"].includes(rest[i - 1]));
  let res = [];
  try {
    if (cmd === "commit") res = checkCommit(pos[0]?.startsWith("@") ? readFileSync(pos[0].slice(1), "utf8") : pos[0] ?? "");
    else if (cmd === "branch") res = checkBranch(pos[0] ?? "", (opt("--usernames") ?? "").split(",").filter(Boolean));
    else if (cmd === "pr") res = checkPr(readFileSync(pos[0], "utf8"), { requireTicked: rest.includes("--require-ticked") });
    else if (cmd === "terms") { const terms = opt("--terms") ? readFileSync(opt("--terms"), "utf8").split("\n").map((s) => s.trim()).filter((s) => s && !s.startsWith("#")) : []; const ht = new Set(opt("--hash-terms") ? readFileSync(opt("--hash-terms"), "utf8").split("\n").map((s) => s.trim()).filter((s) => /^[0-9a-f]{64}$/.test(s)) : []);
      for (const f of pos) for (const r of checkTerms(readFileSync(f, "utf8"), { terms, hashTerms: ht })) res.push({ ...r, message: `${f}:${r.line}: ${r.message}` }); }
    else if (cmd === "secrets") for (const f of pos) for (const r of checkSecrets(readFileSync(f, "utf8"))) res.push({ ...r, message: `${f}:${r.line}: ${r.message}` });
    else if (cmd === "repo") res = checkRepo(pos[0] ?? ".");
    else if (cmd === "commits") { const o = { maxFiles: Number(opt("--max-files") ?? 12), maxLines: Number(opt("--max-lines") ?? 400) }; const cs = readRange(pos[0]);
      for (const c of cs) for (const r of [...checkCommit(c.message), ...checkAtomic(c, o)]) res.push({ ...r, message: `${c.sha}: ${r.message}` });
      const files = new Set(cs.flatMap((c) => c.files.map((f) => f.path))).size; if (cs.length > 15 || files > 40) res.push(v("pr-too-large", `${cs.length} commits and ${files} files in one range: a pull request is one change; split it`)); }
    else if (cmd === "squash") res = checkSquash(readFileSync(pos[0], "utf8"), readFileSync(pos[1], "utf8"));
    else if (cmd === "hygiene") { const dir = pos[0] ?? "."; const af = opt("--allow") ?? (existsSync(join(dir, ".hygiene-allow")) ? join(dir, ".hygiene-allow") : null); const allow = af ? parseAllow(readFileSync(af, "utf8"), af) : { entries: [], problems: [] };
      const terms = opt("--terms") ? readFileSync(opt("--terms"), "utf8").split("\n").map((x) => x.trim()).filter((x) => x && !x.startsWith("#")) : []; const ht = new Set(opt("--hash-terms") ? readFileSync(opt("--hash-terms"), "utf8").split("\n").map((x) => x.trim()).filter((x) => /^[0-9a-f]{64}$/.test(x)) : []);
      for (const r of [...allow.problems, ...checkHygiene(readHygieneFiles(dir), { allow: allow.entries, terms, hashTerms: ht, allowFile: af ?? ".hygiene-allow" })]) res.push({ ...r, message: `${r.path}${r.line ? ":" + r.line : ""}: ${r.message} [${r.code}]` }); }
    else { console.error("usage: standards-check <commit|branch|pr|terms|secrets|repo|commits|squash|hygiene> ..."); return 2; }
  } catch (e) { console.error("error: " + e.message); return 2; }
  for (const r of res) console.log(`${cmd}: [${r.rule}] ${r.message}`);
  console.log(`${cmd}: ${res.length} violation(s)`); return res.length ? 1 : 0;
}
if (isMain(import.meta.url)) process.exit(main(process.argv.slice(2)));
