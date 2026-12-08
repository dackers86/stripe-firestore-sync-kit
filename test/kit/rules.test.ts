import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..', '..');
const text = (path: string) => readFileSync(join(root, path), 'utf8');

describe('function kit rules and time-to-live step', () => {
  it('ships the rules in the package, as its ./firestore.rules entry', () => {
    const manifest = JSON.parse(text('package.json')) as {
      files: string[];
      exports: Record<string, unknown>;
    };
    expect(manifest.files).toContain('firestore.rules');
    expect(manifest.exports['./firestore.rules']).toBe('./firestore.rules');
  });

  it('says that the rules are merged by hand, because a deploy replaces what is there', () => {
    const readme = text('docs/function-kit.md');
    expect(readme).toContain('(../firestore.rules)');
    expect(readme).toContain('The kit never deploys rules.');
    expect(readme).toContain('replaces the rules of the project');
    expect(readme).toContain('https://firebase.google.com/docs/rules/manage-deploy');
  });

  it('gives the time-to-live command of the installation guide for the event records', () => {
    const command =
      "gcloud firestore fields ttls update expiresAt --collection-group=stripeEvents --enable-ttl --database='(default)' --project=";
    expect(text('docs/function-kit.md')).toContain(`${command}PROJECT_ID`);
    expect(text('docs/installation-guide.md')).toContain(command);
    expect(text('docs/function-kit.md')).toContain(
      'https://firebase.google.com/docs/firestore/ttl',
    );
  });
});
