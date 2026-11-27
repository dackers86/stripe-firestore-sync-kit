import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SOURCES, parseAtom } from '../scripts/upstream-sources.mjs';
import { buildIssue } from '../scripts/upstream-issue.mjs';
import { marker } from '../scripts/upstream-text.mjs';

const fx = (name) => readFileSync(new URL(`./fixtures/upstream/${name}`, import.meta.url), 'utf8');
const source = (id) => SOURCES.find((s) => s.id === id);
const TODAY = '2026-11-20';

describe('an issue built from untrusted text', () => {
  it('builds an issue from hostile feed text that keeps only the source address and carries exactly one marker', () => {
    const entry = parseAtom(fx('hostile.atom'))[0];
    const issue = buildIssue(source('stripe-node'), entry, { today: TODAY, first: false });
    const text = `${issue.title}\n${issue.body}`;
    for (const bad of [
      'evil.example',
      '@someone',
      '@example-owner',
      '<script',
      'alert(1)',
      'aaaaaaaaaaaa',
      'phish',
    ])
      expect(text, bad).not.toContain(bad);
    expect(issue.body).toContain(source('stripe-node').url);
    expect(issue.body.match(/<!-- upstream:[0-9a-f]{12} -->/g)).toEqual([marker(issue.key)]);
    expect(issue.body.match(/```/g)).toHaveLength(2); // only the fence this code adds
    expect(issue.title).toBe('stripe-node v99.0.0 released');
    expect(issue.body).toContain(`Date read: ${TODAY}`);
  });
  it('caps a very long entry', () => {
    const issue = buildIssue(source('stripe-node'), parseAtom(fx('hostile-long.atom'))[0], {
      today: TODAY,
      first: false,
    });
    expect(issue.body.length).toBeLessThan(1500);
  });
  it('writes plain facts only: the change, the source, the part of the kit and the date', () => {
    const entry = parseAtom(fx('stripe-node.atom'))[2];
    const { body, title } = buildIssue(source('stripe-node'), entry, {
      today: TODAY,
      first: false,
    });
    expect(title).toBe('stripe-node v23.2.0 released');
    expect(body).toContain(`Source: ${source('stripe-node').url}`);
    expect(body).toContain(`May affect: ${source('stripe-node').affects}`);
    expect(body).toContain(`Date read: ${TODAY}`);
    expect(`${title}\n${body}`).not.toMatch(
      // hygiene-allow: H4 this test lists the words an issue text must not contain
      /\b(slice|sprint|quality|director|agent|claude|gpt|llm|model)\b/i,
    );
  });
});
