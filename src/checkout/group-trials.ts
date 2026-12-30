import type { TrialStore } from './types.js';

/**
 * A trial store for one price that treats the prices held as one as a single trial. `claim` takes the claim of every price of the group with the same
 * id, all or none: a claim already stored for any price of the group, including one stored before groups were set, refuses it, and the claims just
 * taken are given back. `release` frees every price of the group with that id.
 */
export function groupTrial(
  trials: TrialStore,
  uid: string,
  priceId: string,
  mates: readonly string[],
): {
  claim: (claimId: string) => Promise<boolean>;
  release: (claimId: string | undefined) => Promise<void>;
} {
  const group = [priceId, ...mates].sort();
  return {
    async claim(claimId) {
      const taken: string[] = [];
      for (const id of group) {
        let got: boolean;
        try {
          got = await trials.claim(uid, id, claimId);
        } catch (error) {
          await giveBack(trials, uid, taken, claimId);
          throw error;
        }
        if (!got) {
          await giveBack(trials, uid, taken, claimId);
          return false;
        }
        taken.push(id);
      }
      return true;
    },
    async release(claimId) {
      for (const id of group) await trials.releaseClaim(uid, id, claimId);
    },
  };
}

async function giveBack(
  trials: TrialStore,
  uid: string,
  ids: readonly string[],
  claimId: string,
): Promise<void> {
  for (const id of ids) await trials.releaseClaim(uid, id, claimId);
}
