// Package contents check: `npm pack --dry-run` must list only dist, LICENSE, NOTICE, README.md, firestore.rules,
// package.json and the documents under docs/ and okf/ (every relative link in a packaged document must resolve to a packaged file), the built entry points must be present, and every target of the exports map must be packed.
// It also checks the manifest (the runtime dependencies of a function kit, firebase-functions as the one peer, the package fields, public access under the next tag, no install-time scripts) and that
// the built library imports only Node's own modules and stripe, and the built functions of the kit also the Firebase SDKs and the library's ./lib entry. Only the reviewed release workflow may publish: every other workflow is held to listed commands, actions, permissions and
// secrets (scripts/workflow-guard.mjs) (publishing needs the owner's explicit go). A copy of the package is prepared as the release prepares
// it and packed, and no script of the package.json inside that tarball may name a file that is not packed (scripts/published-manifest.mjs).
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.mjs';
import { scriptProblems, shippedPackage } from './published-manifest.mjs';
import { RELEASE_WORKFLOW, evaluateReleaseWorkflow } from './release-workflow.mjs';
import { evaluateOtherWorkflow } from './workflow-guard.mjs';

/** The documents that are packed: the installation guide and every page that the packaged documents link to, followed transitively. */
const DOCUMENTS = [
  'docs/installation-guide.md',
  'docs/first-payment-test-mode.md',
  'docs/features.md',
  'docs/client-readable-catalogue.md',
  'docs/user-erasure.md',
  'docs/mobile-payment-sheet.md',
  'docs/operations.md',
  'docs/SOURCES.md',
  'docs/function-kit.md',
  'docs/function-kit-setup.md',
  'okf/concepts/auth-customer.md',
  'okf/concepts/data-model.md',
  'okf/playbooks/uninstall-and-clean-up.md',
];

const REQUIRED = [
  'LICENSE',
  'NOTICE',
  'README.md',
  'firestore.rules',
  'firestore.catalogue-display.rules',
  'package.json',
  'dist/index.js',
  'dist/index.cjs',
  'dist/index.d.ts',
  'dist/index.d.cts',
  'dist/main.js',
  'dist/main.cjs',
  'dist/main.d.ts',
  'dist/main.d.cts',
  ...DOCUMENTS,
];

function exportTargets(node, out = []) {
  if (typeof node === 'string') out.push(node.replace(/^\.\//, ''));
  else if (node && typeof node === 'object')
    for (const v of Object.values(node)) exportTargets(v, out);
  return out;
}

/** -> [problem strings] for a list of packed paths and the parsed package.json. */
export function evaluatePack(paths, pkg) {
  const problems = [];
  for (const p of paths) {
    if (!(
      p === 'LICENSE' ||
      p === 'NOTICE' ||
      p === 'firestore.rules' ||
      p === 'firestore.catalogue-display.rules' ||
      p === 'README.md' ||
      p === 'package.json' ||
      DOCUMENTS.includes(p) ||
      /^dist\/[^/]+\.(?:js|cjs|d\.ts|d\.cts)$/.test(p)
    )) {
      problems.push(`unexpected file in the package: ${p}`);
    }
  }
  for (const r of REQUIRED) if (!paths.includes(r)) problems.push(`missing from the package: ${r}`);
  for (const t of exportTargets(pkg.exports ?? {})) {
    if (!paths.includes(t)) problems.push(`exports target not packed: ${t}`);
  }
  return problems;
}

/**
 * -> [problem strings]: every relative markdown link in a packaged document must name a packaged file. `files` maps a packed .md path to its text.
 * Links with a scheme (https:, mailto:) and fragments alone are ignored; a link inside the okf bundle that starts with a slash is read from
 * the bundle root (`okf/`), as the bundle's own check does; links in fenced code and inline code spans are ignored.
 * Checked: HTML `href` and `src` of links and images, inline links with an optional title (double quotes, single quotes or parentheses), angle-bracket targets that may contain spaces,
 * percent-encoded targets, and every reference-style definition (`[ref]: target "title"`), used or not. Not checked: a `[text][ref]` whose ref has no
 * definition (Markdown does not render it as a link), footnote definitions, and autolinks and HTML links.
 */
export function evaluateLinks(files, paths) {
  const problems = [];
  const TITLE = String.raw`(?:\s+(?:"[^"\n]*"|'[^'\n]*'|\([^)\n]*\)))?`;
  const TARGET = String.raw`(<[^>\n]*>|[^\s)<]+)`;
  const inline = new RegExp(String.raw`\]\(\s*${TARGET}${TITLE}\s*\)`, 'g');
  const definition = new RegExp(
    String.raw`^ {0,3}\[(?!\^)[^\]\n]+\]:[ \t]*${TARGET}${TITLE}[ \t]*$`,
    'gm',
  );
  for (const [file, text] of Object.entries(files)) {
    const prose = text
      .replace(/^```[^\n]*\n[\s\S]*?^```[^\n]*$/gm, '')
      .replace(/(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g, '');
    // HTML links and images: href and src of an element (a quoted value, double or single quotes)
    const html = /<(?:a|img|link|source)\b[^>]*?\s(?:href|src)\s*=\s*(?:"([^"\n]*)"|'([^'\n]*)')/gi;
    const htmlTargets = [...prose.matchAll(html)].map((m) => m[1] ?? m[2]);
    const links = [...prose.matchAll(inline), ...prose.matchAll(definition)]
      .map((m) => m[1])
      .concat(htmlTargets);
    for (const raw of links) {
      let link = raw.startsWith('<') ? raw.slice(1, -1) : raw;
      link = link.replace(/[#?].*$/, '');
      try {
        link = decodeURIComponent(link);
      } catch {
        /* keep the link as written */
      }
      if (link === '' || /^[a-z][a-z0-9+.-]*:/i.test(link)) continue;
      const target = link.startsWith('/')
        ? posix.normalize(`okf${link}`)
        : posix.normalize(posix.join(posix.dirname(file), link));
      if (!paths.includes(target))
        problems.push(`${file}: link to ${target} is not in the package`);
    }
  }
  return problems;
}

/** The runtime dependencies of the package, as an official function kit declares them: the Firebase SDKs and stripe. */
const DEPENDENCIES = ['firebase-admin', 'firebase-functions', 'stripe'];
const INSTALL_SCRIPTS = [
  'preinstall',
  'install',
  'postinstall',
  'prepublish',
  'prepublishOnly',
  'prepack',
  'postpack',
  'publish',
  'postpublish',
];

/** The fields a package page and its users need. */
const FIELDS = [
  'name',
  'version',
  'description',
  'license',
  'repository',
  'homepage',
  'bugs',
  'keywords',
  'engines',
];

/** The only publish settings either package may carry: public access, and the first publish under the `next` tag (the version is later promoted to `latest` without a change here). */
export const PUBLISH_CONFIG = { access: 'public', tag: 'next' };

/** -> [problem strings] for a parsed package.json: what a consumer installs and what could run when it is installed or published. */
export function evaluateManifest(pkg) {
  const problems = [];
  for (const field of ['optionalDependencies', 'bundledDependencies', 'bundleDependencies']) {
    if (pkg[field] !== undefined) problems.push(`the package must have no ${field}`);
  }
  const dependencies = Object.keys(pkg.dependencies ?? {}).sort();
  if (dependencies.join() !== DEPENDENCIES.join())
    problems.push(`dependencies must be exactly ${DEPENDENCIES.join(', ')}`);
  if (
    Object.keys(pkg.peerDependencies ?? {}).join() !== 'firebase-functions' ||
    pkg.peerDependencies['firebase-functions'] !== pkg.dependencies?.['firebase-functions']
  )
    problems.push('peerDependencies must be exactly firebase-functions, with its dependency range');
  if (pkg.peerDependenciesMeta !== undefined)
    problems.push('the package must have no peerDependenciesMeta: no peer is optional');
  for (const name of INSTALL_SCRIPTS) {
    if (pkg.scripts?.[name] !== undefined)
      problems.push(`the script ${name} runs when the package is installed or published`);
  }
  if (pkg.private !== undefined) problems.push('private must not be set: the library is published');
  if (JSON.stringify(pkg.publishConfig) !== JSON.stringify(PUBLISH_CONFIG))
    problems.push(`publishConfig must be exactly ${JSON.stringify(PUBLISH_CONFIG)}`);
  for (const field of FIELDS) {
    if (pkg[field] === undefined || pkg[field] === '')
      problems.push(`the field ${field} must be set`);
  }
  return problems;
}

/** What the built functions of the kit may import besides Node's own modules and stripe: the Firebase SDKs and the library's ./lib entry. */
export const KIT_IMPORTS = [
  'firebase-admin',
  'firebase-functions',
  '@dacks_developer/stripe-firestore-sync-kit/lib',
];

/** -> [problem strings] for the text of a built file: the library (dist/index.*) may import only Node's own modules and stripe; the functions
 * of the kit (dist/main.*) also the packages in KIT_IMPORTS, a Firebase SDK by any of its paths. */
export function evaluateImports(file, source) {
  const kit = /^dist\/main\.c?js$/.test(file);
  const problems = [];
  const specifiers = new Set();
  for (const m of source.matchAll(
    /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\(\s*)["']([^"']+)["']/g,
  ))
    specifiers.add(m[1]);
  for (const spec of specifiers) {
    const node = spec.startsWith('node:') || builtinModules.includes(spec.split('/')[0]);
    const allowed =
      kit &&
      KIT_IMPORTS.some((name) =>
        name.startsWith('firebase-') ? spec === name || spec.startsWith(`${name}/`) : spec === name,
      );
    if (!node && spec !== 'stripe' && !allowed)
      problems.push(`${file} imports ${spec}, which is not a declared dependency`);
  }
  return problems;
}

const PUBLISH_PATTERNS = [
  [/\b(?:npm|pnpm|yarn)\s+publish\b/, 'a publish command'],
  [/\b(?:NODE_AUTH_TOKEN|NPM_TOKEN)\b/, 'a registry token'],
  [/\bid-token\s*:\s*write\b/, 'the id-token write permission'],
];

/**
 * -> [problem strings] for the text of one workflow file. The release workflow must be exactly the reviewed text
 * (scripts/release-workflow.mjs). Every other workflow must hold no publish command or registry credential and keep to the lists in
 * scripts/workflow-guard.mjs.
 */
export function evaluateWorkflow(file, text) {
  if (posix.basename(file) === RELEASE_WORKFLOW) return evaluateReleaseWorkflow(file, text);
  const found = PUBLISH_PATTERNS.filter(([re]) => re.test(text)).map(
    ([, what]) => `${file} contains ${what}: no workflow may publish`,
  );
  return found.length > 0 ? found : evaluateOtherWorkflow(file, text);
}

/** -> [problem strings]: every script of the package.json that would ship from `root` must name packed files only. */
export function evaluateShipped(root, prepare) {
  const { manifest, paths } = shippedPackage(root, prepare);
  return scriptProblems(manifest, paths);
}

function main() {
  const root = join(fileURLToPath(new URL('.', import.meta.url)), '..');
  let out;
  try {
    out = execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    console.error('pack:check: npm pack failed (run the build first)');
    return 2;
  }
  const paths = JSON.parse(out)[0].files.map((f) => f.path);
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const problems = [...evaluatePack(paths, manifest), ...evaluateManifest(manifest)];
  const documents = Object.fromEntries(
    paths.filter((p) => p.endsWith('.md')).map((p) => [p, readFileSync(join(root, p), 'utf8')]),
  );
  problems.push(...evaluateLinks(documents, paths));
  problems.push(...evaluateShipped(root));
  const dir = join(root, '.github', 'workflows');
  for (const f of existsSync(dir) ? readdirSync(dir).filter((n) => /\.ya?ml$/.test(n)) : []) {
    problems.push(
      ...evaluateWorkflow(`.github/workflows/${f}`, readFileSync(join(dir, f), 'utf8')),
    );
  }
  for (const f of paths.filter((p) => /^dist\/[^/]+\.c?js$/.test(p))) {
    problems.push(...evaluateImports(f, readFileSync(join(root, f), 'utf8')));
  }
  for (const p of problems) console.error(p);
  console.log(`pack:check: ${String(paths.length)} files: ${paths.join(', ')}`);
  return problems.length ? 1 : 0;
}

if (isMain(import.meta.url)) {
  process.exitCode = main();
}
