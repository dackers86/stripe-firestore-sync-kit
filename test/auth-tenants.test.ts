// A project-level Auth does not see the users of an Identity Platform tenant: the pages and the option comments say so, and a lookup that asks the right tenant works.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  createDeletedUsersCheck,
  createMemoryCustomerStore,
  type AuthUserLookup,
} from '../src/index.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');

describe('users of an Identity Platform tenant', () => {
  it('count as gone for a project-level lookup, and not for a lookup that also asks the tenant', async () => {
    const store = createMemoryCustomerStore();
    await store.putIfAbsent('project-user', 'cus_1');
    await store.putIfAbsent('tenant-user', 'cus_2');
    await store.putIfAbsent('other-tenant-user', 'cus_3');
    const projectAuth: AuthUserLookup = {
      getUsers: (ids) =>
        Promise.resolve({
          users: ids.filter((i) => i.uid === 'project-user'),
          notFound: ids.filter((i) => i.uid !== 'project-user'),
        }),
    };
    expect((await createDeletedUsersCheck({ store, auth: projectAuth })()).gone).toEqual([
      'other-tenant-user',
      'tenant-user',
    ]);
    // a lookup of the caller's own: the project first, then each tenant for the ids that are still missing
    const tenants = [new Set(['tenant-user']), new Set(['other-tenant-user'])];
    const wide: AuthUserLookup = {
      async getUsers(ids) {
        const first = await projectAuth.getUsers(ids);
        let missing = first.notFound as { uid: string }[];
        const users = [...first.users];
        for (const tenant of tenants) {
          users.push(...missing.filter((i) => tenant.has(i.uid)));
          missing = missing.filter((i) => !tenant.has(i.uid));
        }
        return { users, notFound: missing };
      },
    };
    expect((await createDeletedUsersCheck({ store, auth: wide })()).gone).toEqual([]);
  });

  it('are named in the operations page and in the comments of the Auth options', () => {
    expect(read('docs/operations.md')).toContain('Identity Platform tenant');
    expect(read('src/auth/check-deleted-users.ts')).toContain('tenant');
    expect(read('src/claims/types.ts')).toContain('tenant');
    expect(read('okf/concepts/auth-customer.md')).toContain('tenant');
  });
});
