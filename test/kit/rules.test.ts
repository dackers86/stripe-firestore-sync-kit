import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..', '..');
const text = (path: string) => readFileSync(join(root, path), 'utf8');

describe('function kit rules and time-to-live step', () => {
  it('ships the rules of the library, byte for byte', () => {
    expect(text('function-kit/rules/firestore.rules')).toBe(text('firestore.rules'));
  });

  it('says that the rules are merged by hand, because a deploy replaces what is there', () => {
    const readme = text('function-kit/README.md');
    expect(readme).toContain('(rules/firestore.rules)');
    expect(readme).toContain('The kit never deploys rules.');
    expect(readme).toContain('replaces the rules of the project');
    expect(readme).toContain('https://firebase.google.com/docs/rules/manage-deploy');
  });

  it('gives the time-to-live command of the installation guide for the event records', () => {
    const command =
      "gcloud firestore fields ttls update expiresAt --collection-group=stripeEvents --enable-ttl --database='(default)' --project=";
    expect(text('function-kit/README.md')).toContain(`${command}PROJECT_ID`);
    expect(text('docs/installation-guide.md')).toContain(command);
    expect(text('function-kit/README.md')).toContain(
      'https://firebase.google.com/docs/firestore/ttl',
    );
  });
});
