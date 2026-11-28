import {
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
} from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
// hygiene-allow: H4 the folder name that agent clients discover skills in
// the real folders: agent clients that read .agents/skills (Codex) and, through the links below, Claude Code
const SKILLS = join(ROOT, '.agents', 'skills');
// hygiene-allow: H4 the folder name that agent clients discover skills in
const LINKS = join(ROOT, '.claude', 'skills');
const NAMES = [
  'kit-add-stripe-event-handler',
  'kit-level2-deploy',
  'kit-okf-update',
  'kit-ship-a-change',
  'kit-triage-upstream-change',
  'kit-write-emulator-test',
];
/** What an agent reads on every turn: AGENTS.md and the front matter (name and description) of each skill. */
const ALWAYS_LOADED_BYTES = 8192;
const SKILL_BYTES = 2400;
const SKILL_LINES = 60;

const read = (name: string): string => readFileSync(join(SKILLS, name, 'SKILL.md'), 'utf8');
const frontMatter = (text: string): string => /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1] ?? '';

describe('agent skills', () => {
  it('are the six skills, each in its own folder with a SKILL.md, and the old skills folder is gone', () => {
    expect(existsSync(SKILLS)).toBe(true);
    expect(readdirSync(SKILLS).sort()).toEqual(NAMES);
    expect(existsSync(join(ROOT, 'skills'))).toBe(false);
    for (const name of NAMES) expect(existsSync(join(SKILLS, name, 'SKILL.md')), name).toBe(true);
  });

  it('has one relative symbolic link per skill in the second skills folder, each resolving to its folder in .agents/skills', () => {
    expect(readdirSync(LINKS).sort()).toEqual(NAMES);
    for (const name of NAMES) {
      const link = join(LINKS, name);
      expect(lstatSync(link).isSymbolicLink(), name).toBe(true);
      expect(readlinkSync(link), name).toBe(join('..', '..', '.agents', 'skills', name));
      expect(realpathSync(link), name).toBe(realpathSync(join(SKILLS, name)));
      expect(existsSync(join(link, 'SKILL.md')), name).toBe(true);
    }
  });

  it.each(NAMES)('%s has its name and a "Use when" description in the front matter', (name) => {
    const head = frontMatter(read(name));
    expect(head).toMatch(new RegExp(`^name: ${name}$`, 'm'));
    const description = /^description: (.+)$/m.exec(head)?.[1] ?? '';
    expect(description).toContain('Use when');
    expect(description.length).toBeLessThanOrEqual(300);
  });

  it.each(NAMES)('%s stays within the line and size limits', (name) => {
    const text = read(name);
    expect(text.split('\n').length).toBeLessThanOrEqual(SKILL_LINES);
    expect(Buffer.byteLength(text, 'utf8')).toBeLessThanOrEqual(SKILL_BYTES);
  });

  it('keeps the guidance that is always loaded under the limit', () => {
    let bytes = Buffer.byteLength(readFileSync(join(ROOT, 'AGENTS.md'), 'utf8'), 'utf8');
    for (const name of NAMES) bytes += Buffer.byteLength(frontMatter(read(name)), 'utf8');
    expect(bytes).toBeLessThanOrEqual(ALWAYS_LOADED_BYTES);
  });

  it.each(NAMES)('%s does not restate a rule that the checker and the template hold', (name) => {
    const text = read(name);
    for (const phrase of [
      'feat, fix, docs',
      '72 characters',
      'three parts',
      'MUST rules',
      'at most three words',
      'COMMITS ARE',
    ])
      expect(text, phrase).not.toContain(phrase);
  });

  it.each(NAMES)('%s names only files and commands that exist', (name) => {
    const text = read(name);
    const paths = [
      ...text.matchAll(/`((?:scripts|okf|docs|test|src|evals|\.github)\/[A-Za-z0-9_./-]+)`/g),
    ]
      .map((m) => m[1] ?? '')
      .filter((p) => !p.endsWith('/') || existsSync(join(ROOT, p)));
    for (const path of paths) expect(existsSync(join(ROOT, path)), path).toBe(true);
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    const scripts = pkg.scripts;
    for (const m of text.matchAll(/`npm run ([a-z:-]+)/g))
      expect(scripts[m[1] ?? ''], m[1]).toBeDefined();
  });

  it('are not pointed to as the old skills folder in AGENTS.md, and the evals guidance list names the new folder', () => {
    expect(readFileSync(join(ROOT, 'AGENTS.md'), 'utf8')).not.toContain('`skills/`');
    expect(readFileSync(join(ROOT, 'evals/agent-tasks/lib/workdir.mjs'), 'utf8')).toContain(
      "'.agents/skills'",
    );
  });

  it('tells the shipping skill how to choose a scope and a type, in the skill and not in AGENTS.md', () => {
    const ship = read('kit-ship-a-change').replace(/\s+/g, ' ');
    expect(ship).toContain('the scope is the folder or area that the change touches');
    expect(ship).toContain('the type follows the files');
    expect(ship).toContain('only documentation files is `docs`');
    expect(ship).toContain('only workflow files is `ci`');
    expect(ship).toContain('or `*` for a change generic across all modules');
    expect(ship).toContain('never `*` for a change to one module');
    const agents = readFileSync(join(ROOT, 'AGENTS.md'), 'utf8');
    expect(agents).not.toContain('the scope is the folder');
  });
});
