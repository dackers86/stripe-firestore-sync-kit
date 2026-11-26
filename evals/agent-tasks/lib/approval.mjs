// The one guard of every evaluation runner that can ask a model: the flag of the repository owner, and a model of this machine.
export const APPROVAL_FLAG = '--owner-approved-model-run';

/** No model, on this machine or anywhere else, is started unless the run says that the owner approved it. */
export function requireOwnerApproval(options) {
  if (options.approved !== true) {
    throw new Error(
      `a model run needs the approval of the repository owner: it is refused without ${APPROVAL_FLAG}`,
    );
  }
}

/** Throws for a model that is served from elsewhere: such a name ends in `cloud` after `:` or `-`. Only the name is looked at. */
export function assertModelOfThisMachine(model) {
  if (/[:-]cloud$/i.test(model)) throw new Error('the model must run on this machine');
}
