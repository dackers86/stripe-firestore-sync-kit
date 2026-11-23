/**
 * Remembers which users have been erased, so that an event that arrives after the erasure does not write their records again. It holds no user id
 * in the clear: the Firestore store keeps a hash of the id. A mark is kept until `clear`, which an app calls when it really makes a new user with a
 * reused id.
 */
export interface ErasedUserStore {
  /** True when the user was erased and not cleared since. */
  isErased(uid: string): Promise<boolean>;
  /** Marks the user as erased. Marking twice changes nothing. */
  mark(uid: string): Promise<void>;
  /** Forgets the mark. Clearing a user who is not marked changes nothing. */
  clear(uid: string): Promise<void>;
}
