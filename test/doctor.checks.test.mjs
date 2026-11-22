import { describe, expect, it } from 'vitest';
import {
  NODE_MIN,
  checkApiKey,
  checkBuild,
  checkJava,
  checkNode,
  checkTools,
  checkWebhookSecret,
} from '../scripts/doctor.mjs';
import { join } from 'node:path';

// Fake values only. They are assembled from parts so no scanner mistakes them for real ones.
const SECRET = ['whsec', 'doctortest', 'abcdefghijklmnop'].join('_');
const KEY = ['sk', 'test', 'abcdefghijklmnopqrstuvwx'].join('_');
const LIVE = ['sk', 'live', 'abcdefghijklmnopqrstuvwx'].join('_');
const factory = { createWebhookHandler, createMemoryEventStore };
const everything = () => true;
const nothing = () => false;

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

describe('checkApiKey', () => {
  it('fails when the variable is not set or empty, naming the variable only', () => {
    for (const env of [{}, { STRIPE_TEST_SECRET_KEY: '' }, { STRIPE_TEST_SECRET_KEY: '   ' }]) {
      const r = checkApiKey(env);
      expect(r.ok).toBe(false);
      expect(r.text).toContain('STRIPE_TEST_SECRET_KEY');
      expect(r.step).toMatch(/export STRIPE_TEST_SECRET_KEY/);
    }
  });
  it('refuses a live-mode key and any other shape, without printing a value', () => {
    for (const value of [LIVE, 'not-a-key', 'sk_test_', `${KEY} extra`, ` ${KEY}`]) {
      const r = checkApiKey({ STRIPE_TEST_SECRET_KEY: value });
      expect(r.ok, value).toBe(false);
      expect(`${r.text} ${r.step}`).not.toContain(value.trim());
    }
    expect(checkApiKey({ STRIPE_TEST_SECRET_KEY: LIVE }).text).toMatch(/live-mode/);
    expect(checkApiKey({ STRIPE_TEST_SECRET_KEY: LIVE }).step).toMatch(/test-mode key/);
  });
  it('passes a test-mode secret or restricted key and says only the name', () => {
    for (const value of [KEY, ['rk', 'test', 'abcdefghijklmnopqrstuvwx'].join('_')]) {
      const r = checkApiKey({ STRIPE_TEST_SECRET_KEY: value });
      expect(r.ok).toBe(true);
      expect(r.text).not.toContain(value);
    }
  });
});

describe('checkWebhookSecret', () => {
  it('fails when neither variable is set', () => {
    const r = checkWebhookSecret({});
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/STRIPE_WEBHOOK_SECRET or SMOKE_WEBHOOK_SECRET/);
    expect(r.step).toMatch(/stripe listen --print-secret/);
  });
  it('fails on a value that is not a webhook signing secret and never shows it', () => {
    for (const value of ['abc', 'whsec_', 'whsec_short', ` ${SECRET}`, KEY]) {
      const r = checkWebhookSecret({ SMOKE_WEBHOOK_SECRET: value });
      expect(r.ok, value).toBe(false);
      expect(`${r.text} ${r.step}`).not.toContain(value.trim());
      expect(r.text).toContain('SMOKE_WEBHOOK_SECRET');
    }
  });
  it('passes with either variable and names the one it used', () => {
    expect(checkWebhookSecret({ STRIPE_WEBHOOK_SECRET: SECRET }).text).toContain(
      'STRIPE_WEBHOOK_SECRET',
    );
    const r = checkWebhookSecret({ SMOKE_WEBHOOK_SECRET: SECRET });
    expect(r.ok).toBe(true);
    expect(r.text).toContain('SMOKE_WEBHOOK_SECRET');
    expect(r.text).not.toContain(SECRET);
  });
});

describe('checkWebhookSecret: blank variables', () => {
  it('skips a blank variable and uses the next one', () => {
    const r = checkWebhookSecret({ STRIPE_WEBHOOK_SECRET: '', SMOKE_WEBHOOK_SECRET: SECRET });
    expect(r.ok).toBe(true);
    expect(r.text).toContain('SMOKE_WEBHOOK_SECRET');
    expect(
      checkWebhookSecret({ STRIPE_WEBHOOK_SECRET: '   ', SMOKE_WEBHOOK_SECRET: SECRET }).ok,
    ).toBe(true);
  });
});
