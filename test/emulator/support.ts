import { randomUUID } from 'node:crypto';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

/** The real firebase-admin Firestore, pointed at the emulator by the environment that `npm run test:emulator` sets up. */
export function emulatorDb() {
  if (process.env['FIRESTORE_EMULATOR_HOST'] === undefined) {
    throw new Error('run these tests with npm run test:emulator');
  }
  // The emulator needs no credentials; stop the library from looking for Google credentials on a metadata server over the network.
  process.env['METADATA_SERVER_DETECTION'] = 'none';
  if (getApps().length === 0) initializeApp({ projectId: 'demo-stripe-kit' });
  return getFirestore();
}

/** A collection name no other test uses, so tests need no clean-up between them. */
export const uniqueCollection = (prefix: string): string =>
  `${prefix}_${randomUUID().replace(/-/g, '')}`;
