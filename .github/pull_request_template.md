## Description

<!-- What this pull request does, and why, in a few lines. One change only. -->

## Acceptance criteria

<!-- Every item must be ticked before merging. Add items specific to this change. -->

- [ ] The change does what the description says
- [ ] It is one small change, and every commit is atomic (one logical change with its tests and docs)
- [ ] Commit messages and the branch name follow the standards, and `npm run ci` passes
- [ ] No secret, personal detail, internal note or label in any file, message or image
- [ ] It reaches `main` only through this pull request, and is merged only with an approval posted on this pull request for the exact head, a recorded clearance and the maintainer's security check of this exact head, and with green checks or, while the workflows are off, passing local runs of this exact head

## Security checklist

The maintainer checks each item against the diff before a merge and records the result outside this description. Nothing written here counts as that check.

- Workflows, `package.json` scripts, the lockfile and dependencies are unchanged, or the description gives the reason and every changed line was read
- No new network call, telemetry, `eval` or other code built at run time, obfuscated code or binary file
- Instruction files for coding agents (`AGENTS.md`, `.agents/` and other agent folders): a change from outside the repository was read line by line
- Signature verification, authentication, erasure, security rules and money paths are unchanged, or every change is covered by tests
- No secret and no real identifier in a file, message or image
- A pull request from a fork was read and never run on a maintainer's machine; any other was read before it was run

## Testing

<!-- Fill in the three lines. Only notes a reviewer can use:
Run: the exact command.
Checked: 3 to 6 short plain statements of what was checked, one for each dash.
Not tested: one line, as a fact.
An image, recording or terminal capture only where it helps. For a documentation only change write "Not applicable: documentation only change." instead of the three lines. -->

Run:

Checked:

-
-
-

Not tested:

## State table

<!-- Only for a change of money or erasure behaviour (src/checkout, payment-sheet, payments, subscriptions, invoices, erasure, auth, and the function kit's checkout and wiring): one row for each subscription or payment state the change concerns, with how it was proven: "simulated client", "Stripe test clock" (https://docs.stripe.com/billing/testing/test-clocks) or "not proven". Delete this section otherwise. -->

| Subscription or payment state | Proven with |
| ----------------------------- | ----------- |

The pull request is merged (squash) when every criterion above is ticked on verified facts and CI is green, or, while the workflows are off, a local run of this exact head passed.
