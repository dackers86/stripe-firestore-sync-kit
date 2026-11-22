import { describe, expect, it } from 'vitest';
import { NODE_MIN, checkBuild, checkJava, checkNode, checkTools } from '../scripts/doctor.mjs';
import { join } from 'node:path';

const everything = () => true;
const nothing = () => false;

describe('checkNode', () => {
  it('passes at the minimum and above, and says the version', () => {
    for (const v of [`v${String(NODE_MIN)}.0.0`, 'v22.4.1', 'v100.0.0']) {
      const r = checkNode(v);
      expect(r.ok, v).toBe(true);
      expect(r.text).toContain(v);
    }
  });
  it('fails below the minimum, with one next step', () => {
    for (const v of ['v19.9.9', 'v18.0.0', 'v8.0.0']) {
      const r = checkNode(v);
      expect(r.ok, v).toBe(false);
      expect(r.step).toMatch(/Install Node\.js 20 or later/);
    }
  });
  it('fails on a version it cannot read', () => {
    for (const v of ['', 'nonsense', undefined]) expect(checkNode(v).ok).toBe(false);
  });
});

describe('checkBuild and checkTools', () => {
  it('fail with the exact command when the build or the tools are missing', () => {
    const b = checkBuild('/p', nothing);
    expect(b.ok).toBe(false);
    expect(b.step).toBe('Run: npm run build');
    const t = checkTools('/p', nothing);
    expect(t.ok).toBe(false);
    expect(t.step).toBe('Run: npm ci');
  });
  it('pass when the files exist, and look at the right paths', () => {
    const seen = [];
    const spy = (p) => {
      seen.push(p);
      return true;
    };
    expect(checkBuild('/p', spy).ok).toBe(true);
    expect(checkTools('/p', spy).ok).toBe(true);
    expect(seen).toEqual([
      join('/p', 'dist', 'index.js'),
      join('/p', 'node_modules', '.bin', 'firebase'),
    ]);
  });
});

describe('checkJava', () => {
  it('passes with JAVA_HOME set and never prints the path value', () => {
    const r = checkJava({ JAVA_HOME: '/opt/private-folder-name' }, nothing);
    expect(r.ok).toBe(true);
    expect(r.text).not.toContain('private-folder-name');
  });
  it('passes with the Homebrew fallback and fails with neither', () => {
    expect(checkJava({}, everything).ok).toBe(true);
    const r = checkJava({}, nothing);
    expect(r.ok).toBe(false);
    expect(r.step).toMatch(/Set JAVA_HOME to a JDK 21 folder/);
  });
});
