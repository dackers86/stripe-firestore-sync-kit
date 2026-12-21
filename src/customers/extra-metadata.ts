import { createHash } from 'node:crypto';

/**
 * Metadata the server adds to every customer the kit creates, beside `firebaseUid`. Give the same value to every function that creates
 * customers. At most 49 entries; a key of 1 to 40 characters without square brackets, not `firebaseUid`; a value of 1 to 500 characters.
 */
export type CustomerMetadata = Readonly<Record<string, string>>;

/** A checked copy of the setting, so editing the object passed in later cannot change what is sent. Throws a `TypeError` when it is not valid. */
export function checkedCustomerMetadata(input: unknown): CustomerMetadata | undefined {
  if (input === undefined) return undefined;
  const fail = (): never => {
    throw new TypeError(
      'customerMetadata must hold at most 49 text values of 1 to 500 characters, with keys of 1 to 40 characters without square brackets, and not firebaseUid',
    );
  };
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return fail();
  const entries = Object.entries(input as Record<string, unknown>);
  if (entries.length > 49) return fail();
  return Object.fromEntries(
    entries.map(([key, value]): [string, string] => {
      if (key === 'firebaseUid' || key.length < 1 || key.length > 40 || /[[\]]/.test(key))
        return fail();
      if (typeof value !== 'string' || value.length < 1 || value.length > 500) return fail();
      return [key, value];
    }),
  );
}

/** What the idempotency key of a customer creation gains, so a changed setting never reuses a key with other parameters. */
export function customerMetadataKeyPart(metadata: CustomerMetadata | undefined): string {
  const entries = Object.entries(metadata ?? {}).sort(([a], [b]) => (a < b ? -1 : 1));
  if (entries.length === 0) return '';
  return `-m-${createHash('sha256').update(JSON.stringify(entries)).digest('hex').slice(0, 16)}`;
}
