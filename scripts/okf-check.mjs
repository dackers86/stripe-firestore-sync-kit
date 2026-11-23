#!/usr/bin/env node
// okf-check: CI gate for the maintainers' OKF bundle (OKF v0.3, strict profile for this repo). Dependency: `yaml` (dev).
// Usage: node scripts/okf-check.mjs <bundle-dir> [--package package.json] [--now ISO] [--fail-on-stale]
// Errors exit 1; warnings do not. A page past its stale_after is a warning, so a pull request is not blocked by a date; with --fail-on-stale
// (the scheduled run) it is an error, so a page that nobody renewed is found within a week. Checks only files under the bundle; never reads outside it; no network.
import { readdirSync, readFileSync, existsSync, statSync } from "node:fs";
import { join, relative, posix, sep } from "node:path";
import { parse } from "yaml";
import { isMain } from './is-main.mjs';

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
/** A page is warned about this long before its stale_after. */
const RENEWAL_WARNING_MS = 30 * 24 * 60 * 60 * 1000;
const STATUS = new Set(["draft", "stable", "deprecated"]);

export function walk(root) {
  const out = [];
  const rec = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      if (name.startsWith(".")) continue;                      // dot files and folders are not part of the bundle (spec 3.2)
      const p = join(dir, name);
      const st = statSync(p);
      if (st.isDirectory()) rec(p); else out.push(p);
    }
  };
  rec(root);
  return out;
}

function split(text) {
  if (!text.startsWith("---\n")) return { fm: null, body: text };
  const end = text.indexOf("\n---\n", 4);
  if (end < 0) return { fm: undefined, body: text };           // unterminated block
  let fm; try { fm = parse(text.slice(4, end)); } catch { fm = undefined; }
  return { fm, body: text.slice(end + 5) };
}

const isUrl = (v) => /^[a-z][a-z0-9+.-]*:/i.test(v);
const ts = (v) => typeof v === "string" ? v : v instanceof Date ? v.toISOString() : String(v);

export function check(root, { now = new Date(), pkg = null, failOnStale = false } = {}) {
  const errors = [], warnings = [];
  const err = (f, m) => errors.push(`${f}: ${m}`), warn = (f, m) => warnings.push(`${f}: ${m}`);
  const files = walk(root).map((p) => relative(root, p).split(sep).join("/"));
  const md = files.filter((f) => f.endsWith(".md"));
  const exists = (rel) => files.includes(rel) || files.some((f) => f.startsWith(rel.replace(/\/$/, "") + "/"));
  const scripts = pkg ? new Set(Object.keys(JSON.parse(readFileSync(pkg, "utf8")).scripts ?? {})) : null;
  let concepts = 0;

  if (!files.includes("index.md")) err("index.md", "bundle root index.md is required");
  for (const f of md) {
    const text = readFileSync(join(root, f), "utf8");
    const { fm, body } = split(text);
    const base = posix.basename(f), dir = posix.dirname(f);
    if (base === "index.md") {
      if (f === "index.md") {
        if (!fm || typeof fm !== "object") err(f, "root index.md needs frontmatter with okf_version");
        else if (String(fm.okf_version) !== "0.3") err(f, 'okf_version must be the quoted string "0.3"');
        else if (typeof fm.okf_version !== "string") err(f, 'okf_version must be quoted ("0.3")');
      } else if (fm !== null) err(f, "index.md in a subdirectory has no frontmatter");
    } else if (base === "log.md") {
      if (fm !== null) err(f, "log.md has no frontmatter");
      const dates = [...body.matchAll(/^##\s+(.+)$/gm)].map((m) => m[1].trim());
      for (const d of dates) if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) err(f, `log heading "${d}" is not YYYY-MM-DD`);
      const sorted = [...dates].sort().reverse();
      if (dates.join() !== sorted.join()) err(f, "log dates must be newest first");
    } else {
      concepts++;
      if (!fm || typeof fm !== "object") { err(f, "concept needs frontmatter with a non-empty type"); }
      else {
        if (!fm.type || typeof fm.type !== "string") err(f, "missing non-empty type");
        for (const k of ["title", "description"]) if (!fm[k]) err(f, `missing ${k} (required by this repo's profile)`);
        if (fm.status !== undefined && !STATUS.has(fm.status)) err(f, `status "${fm.status}" is not draft, stable or deprecated`);
        const times = [["generated.at", fm.generated?.at], ["stale_after", fm.stale_after]];
        const ver = fm.verified === undefined ? [] : Array.isArray(fm.verified) ? fm.verified : [fm.verified];
        ver.forEach((v, i) => { if (!v || !v.by || !v.at) err(f, `verified[${i}] needs by and at`); else times.push([`verified[${i}].at`, v.at]); if (v?.by && !/^(human:|team:|process:)\S+|^\S+\/\S+$/.test(v.by)) err(f, `verified[${i}].by "${v.by}" is not an actor (human:id, team:id, process:id or producer/version)`); });
        for (const s of fm.sources ?? []) if (s?.last_modified) times.push(["sources.last_modified", s.last_modified]);
        for (const [k, v] of times) if (v !== undefined && !ISO.test(ts(v))) err(f, `${k} must be an ISO 8601 timestamp with Z or an offset`);
        if (fm.stale_after !== undefined && ISO.test(ts(fm.stale_after)) && new Date(ts(fm.stale_after)) <= now) (failOnStale ? err : warn)(f, `STALE: stale_after ${ts(fm.stale_after)} has passed; review and renew it (see playbooks/update-this-bundle.md)`);
        else if (fm.stale_after !== undefined && ISO.test(ts(fm.stale_after)) && new Date(ts(fm.stale_after)) <= new Date(now.getTime() + RENEWAL_WARNING_MS)) warn(f, `RENEWAL DUE: stale_after ${ts(fm.stale_after)} is within 30 days; review the page against its sources and renew it (see playbooks/update-this-bundle.md)`);
        if (fm.generated && !fm.generated.by) err(f, "generated.by is required when generated is present");
        const paths = [["resource", fm.resource], ["superseded_by", fm.superseded_by], ...(fm.sources ?? []).map((s, i) => [`sources[${i}].resource`, s?.resource])];
        for (const [k, v] of paths) {
          if (v === undefined || v === null) continue;
          if (typeof v !== "string") { err(f, `${k} must be a string`); continue; }
          if (isUrl(v) || !v.startsWith("/") && k !== "superseded_by" && /\s/.test(v)) continue;   // URLs and scope descriptors are allowed
          if (!v.startsWith("/")) { err(f, `${k} "${v}": use a path with a leading slash (resolves the same in OKF v0.2 and v0.3)`); continue; }
          if (!exists(v.slice(1))) err(f, `${k} "${v}" does not exist in the bundle`);
        }
        const ids = new Set((fm.sources ?? []).map((s) => s?.id).filter(Boolean));
        for (const m of body.matchAll(/\[\^([^\]]+)\](?!:)/g)) if (!ids.has(m[1])) warn(f, `footnote [^${m[1]}] has no sources[].id`);
      }
    }
    for (const m of body.matchAll(/(?<!\!)\[[^\]]*\]\(([^)\s]+)\)/g)) {
      const raw = m[1].split("#")[0];
      if (!raw || isUrl(raw)) continue;
      if (!raw.startsWith("/")) { err(f, `link "${m[1]}": use a leading slash path from the bundle root`); continue; }
      if (!exists(raw.slice(1))) err(f, `link "${m[1]}" does not resolve in the bundle`);
    }
    if (scripts) for (const m of body.matchAll(/npm (?:run(?:-script)? )?([a-z][\w:-]*)/g)) {
      const name = m[1];
      if (["ci", "install", "i", "audit", "pack", "publish", "version", "init"].includes(name) && !/npm run /.test(m[0])) continue;
      if (!scripts.has(name)) err(f, `command "${m[0]}" names a script that package.json does not define`);
    }
  }
  // Every folder that holds pages has an index.md, the index lists each of its pages, and the root index links each folder index.
  const rootBody = files.includes("index.md") ? split(readFileSync(join(root, "index.md"), "utf8")).body : "";
  const folders = [...new Set(md.map((f) => posix.dirname(f)).filter((d) => d !== "." && !d.startsWith(".")))];
  for (const d of folders) {
    const idx = `${d}/index.md`;
    if (!files.includes(idx)) { err(d, "has pages but no index.md"); continue; }
    const listed = split(readFileSync(join(root, idx), "utf8")).body;
    for (const f of md.filter((p) => posix.dirname(p) === d)) {
      const base = posix.basename(f);
      if (base === "index.md" || base === "log.md") continue;
      if (!listed.includes(`(/${f})`)) err(f, "not listed in its folder index");
    }
    if (!rootBody.includes(`(/${idx})`)) err("index.md", `the root index does not link ${idx}`);
  }
  return { errors, warnings, files: files.length, concepts };
}

if (isMain(import.meta.url)) {
  const a = process.argv.slice(2), opt = (n) => { const i = a.indexOf(n); return i >= 0 ? a[i + 1] : null; };
  const root = a.find((x, i) => !x.startsWith("--") && !["--package", "--now"].includes(a[i - 1]));
  if (!root || !existsSync(root)) { console.error("usage: okf-check <bundle-dir> [--package package.json] [--now ISO] [--fail-on-stale]"); process.exit(2); }
  const r = check(root, { now: opt("--now") ? new Date(opt("--now")) : new Date(), pkg: opt("--package"), failOnStale: a.includes("--fail-on-stale") });
  for (const w of r.warnings) console.log("warning " + w);
  for (const e of r.errors) console.log("error " + e);
  console.log(`${r.files} files, ${r.concepts} concepts, ${r.errors.length} errors, ${r.warnings.length} warnings`);
  process.exit(r.errors.length ? 1 : 0);
}
