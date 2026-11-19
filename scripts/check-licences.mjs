// Licence check of installed dependencies (standard library only). Every package in node_modules (nested and
// scoped included) must carry a licence from the allowlist. SPDX expressions: "A OR B" passes when one side
// passes, "A AND B" when both do. A package may be excepted only by an explicit, reasoned entry in
// scripts/licence-exceptions.json.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const ALLOWED = [
  'MIT',
  'ISC',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'Apache-2.0',
  '0BSD',
  'BlueOak-1.0.0',
  'Python-2.0',
];

/** Evaluate an SPDX-style expression against an allowlist. */
export function allowedExpression(expr, allow = ALLOWED) {
  const toks = expr.replace(/\(/g, ' ( ').replace(/\)/g, ' ) ').split(/\s+/).filter(Boolean);
  let i = 0;
  let malformed = false;
  const parseOr = () => {
    let v = parseAnd();
    while (toks[i]?.toUpperCase() === 'OR') {
      i += 1;
      const r = parseAnd();
      v = v || r;
    }
    return v;
  };
  const parseAnd = () => {
    let v = parseAtom();
    while (toks[i]?.toUpperCase() === 'AND') {
      i += 1;
      const r = parseAtom();
      v = v && r;
    }
    return v;
  };
  const parseAtom = () => {
    const t = toks[i];
    if (t === undefined) malformed = true; // a dangling operator
    i += 1;
    if (t === '(') {
      const v = parseOr();
      if (toks[i] === ')') i += 1;
      return v;
    }
    return t !== undefined && allow.includes(t);
  };
  const v = parseOr();
  return !malformed && i >= toks.length && v;
}

/** The licence text declared by a package.json: a string, {type}, or the legacy licenses array. */
export function declaredLicence(pkg) {
  const l = pkg.license;
  if (typeof l === 'string') return l;
  if (l && typeof l === 'object' && typeof l.type === 'string') return l.type;
  if (Array.isArray(pkg.licenses)) {
    const t = pkg.licenses.map((x) => (typeof x === 'string' ? x : x?.type)).filter(Boolean);
    if (t.length) return t.join(' OR ');
  }
  return 'NONE';
}

function globMatch(pattern, name) {
  return pattern.endsWith('*') ? name.startsWith(pattern.slice(0, -1)) : name === pattern;
}

function* packages(dir) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir)) {
    if (entry.startsWith('.')) continue;
    const p = join(dir, entry);
    if (!statSync(p).isDirectory()) continue;
    if (entry.startsWith('@')) {
      yield* packages(p);
      continue;
    }
    const pj = join(p, 'package.json');
    if (existsSync(pj)) yield { dir: p, pkg: JSON.parse(readFileSync(pj, 'utf8')) };
    yield* packages(join(p, 'node_modules'));
  }
}

/**
 * -> { checked, failures: [{ name, version, licence }], excepted: [{ name, version, licence, reason }] }
 * An exception with a `version` applies to that exact version only, so a version bump re-opens the question. An exception marked
 * `devOnly` never applies to a package named in `runtime` (the runtime dependencies), so a runtime dependency is never excused by it.
 */
export function checkLicences(nodeModules, allow = ALLOWED, exceptions = [], runtime = []) {
  const seen = new Set();
  const failures = [];
  const excepted = [];
  let checked = 0;
  for (const { pkg } of packages(nodeModules)) {
    const name = typeof pkg.name === 'string' ? pkg.name : '(unnamed)';
    const version = typeof pkg.version === 'string' ? pkg.version : '?';
    const key = `${name}@${version}`;
    if (seen.has(key)) continue;
    seen.add(key);
    checked += 1;
    const licence = declaredLicence(pkg);
    if (allowedExpression(licence, allow)) continue;
    const ex = exceptions.find(
      (e) =>
        globMatch(e.package, name) &&
        e.licence === licence &&
        (e.version === undefined || e.version === version) &&
        !(e.devOnly === true && runtime.includes(name)),
    );
    if (ex) excepted.push({ name, version, licence, reason: ex.reason });
    else failures.push({ name, version, licence });
  }
  return { checked, failures, excepted };
}

function main() {
  const root = join(fileURLToPath(new URL('.', import.meta.url)), '..');
  let exceptions = [];
  const exFile = join(root, 'scripts', 'licence-exceptions.json');
  if (existsSync(exFile)) exceptions = JSON.parse(readFileSync(exFile, 'utf8'));
  const own = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const runtime = Object.keys(own.dependencies ?? {}).length;
  const r = checkLicences(
    join(root, 'node_modules'),
    ALLOWED,
    exceptions,
    Object.keys(own.dependencies ?? {}),
  );
  for (const f of r.failures)
    console.error(`${f.name}@${f.version}: ${f.licence} is not on the allowlist`);
  for (const e of r.excepted)
    console.log(`excepted: ${e.name}@${e.version} (${e.licence}): ${e.reason}`);
  console.log(
    `licence:check: ${String(r.checked)} packages, ${String(runtime)} runtime dependencies, ${String(r.failures.length)} failure(s), ${String(r.excepted.length)} exception(s)`,
  );
  return r.failures.length || r.checked === 0 ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}
