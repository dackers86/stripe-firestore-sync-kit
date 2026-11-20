# Bundle update log

## 2026-11-20
* **Added**: the concept page [Customer portal session](/concepts/portal-session.md).
* **Updated**: [Payment events](/concepts/payment-events.md) covers `charge.dispute.updated` and `charge.dispute.closed` and the stored dispute status.
* **Updated**: [Payment events](/concepts/payment-events.md) covers `payment_intent.canceled`.
* **Updated**: [Webhook handler](/concepts/webhook-handler.md) describes the optional queued flow.
* **Updated**: [Invoice events](/concepts/invoice-events.md) covers `invoice.voided` and `invoice.marked_uncollectible`.
* **Updated**: [Customer records](/concepts/customer-records.md) covers the tax ID events; [Checkout session](/concepts/checkout-session.md) covers the `taxIdCollection` setting.
* **Updated**: [Checkout session](/concepts/checkout-session.md) covers the options per price.
* **Updated**: [Customer on user creation](/concepts/auth-customer.md) describes the user-deleted handler and the bulk-delete limit.
* **Added**: the concept page [Customer records](/concepts/customer-records.md); [Security rules](/concepts/security-rules.md) and [Data model and retention](/concepts/data-model.md) list `stripeCustomerRecords`.
* **Added**: the playbook [Uninstall and clean up](/playbooks/uninstall-and-clean-up.md).
* **Updated**: [Invoice events](/concepts/invoice-events.md) covers `invoice.finalized`, `invoice.payment_action_required` and `invoice.upcoming`.
* **Updated**: [Subscription sync](/concepts/subscription-sync.md) covers the paused, resumed and trial-ending events and the stored trial end.
* **Updated**: [Webhook handler](/concepts/webhook-handler.md) describes the endpoint API version, how to set it, and the logged mismatch.
* **Added**: the concept page [Data model and retention](/concepts/data-model.md); [Webhook handler](/concepts/webhook-handler.md) points to it for the time-to-live policy.
* **Added**: the concept page [Customer on user creation](/concepts/auth-customer.md); [Checkout session](/concepts/checkout-session.md) points to it.
* **Updated**: [Checkout session](/concepts/checkout-session.md) and [Security rules](/concepts/security-rules.md) describe the Firestore customer store and that the mapping is closed to clients.
* **Added**: the concept page [Product and price catalogue](/concepts/catalogue.md); [Checkout session](/concepts/checkout-session.md) says a synced catalogue can sell a price the allowlist lacks.
* **Updated**: [Claims and entitlements](/concepts/claims-and-entitlements.md) states that claims are written back as a whole, so a concurrent write can drop one.
* **Updated**: [Subscription sync](/concepts/subscription-sync.md) describes the optional `afterWrite` hook.
* **Added**: the concept page [Claims and entitlements](/concepts/claims-and-entitlements.md).
* **Updated**: [Payment events](/concepts/payment-events.md) covers the asynchronous payment events and expired Checkout sessions.
* **Updated**: [Payment events](/concepts/payment-events.md) and [Invoice events](/concepts/invoice-events.md) say that the stores were also checked on the emulator for keeping the fields other writes set.
* **Added**: the concept page [Upstream watcher](/concepts/upstream-watcher.md).

## 2026-11-19
* **Added**: the concept page [Security rules](/concepts/security-rules.md); [Run the tests](/playbooks/run-the-tests.md), [Subscription sync](/concepts/subscription-sync.md) and [Checkout session](/concepts/checkout-session.md) no longer say the rules are unchecked.
* **Added**: the concept page [Backfill](/concepts/backfill.md); [Webhook handler](/concepts/webhook-handler.md) names the event processor the webhook and the backfill share.
* **Updated**: [Checkout session](/concepts/checkout-session.md) and [Project scope](/concepts/project-scope.md) record the one smoke run against the Stripe test sandbox and what it does not show.
* **Updated**: [Webhook handler](/concepts/webhook-handler.md) and [Payment events](/concepts/payment-events.md) say that a skipped event keeps its skip code on the record.
* **Updated**: [Run the tests](/playbooks/run-the-tests.md) describes the package contents check and the install rehearsal.
* **Updated**: [Run the tests](/playbooks/run-the-tests.md) describes the emulator tests and the development tools; [Webhook handler](/concepts/webhook-handler.md) and [Subscription sync](/concepts/subscription-sync.md) state what the emulator verified.
* **Updated**: [Invoice events](/concepts/invoice-events.md) shows how the invoice handlers and the subscription sync are joined with `composeHandlers`.
* **Added**: the concept page [Invoice events](/concepts/invoice-events.md): the handled event types, what each writes and what is not handled.
* **Updated**: [Payment events](/concepts/payment-events.md) lists the refund and dispute flags and what is not handled.
* **Updated**: [Webhook handler](/concepts/webhook-handler.md) and [Payment events](/concepts/payment-events.md) explain how several handlers share one event type.
* **Added**: the concept page [Subscription sync](/concepts/subscription-sync.md).
* **Updated**: [Webhook handler](/concepts/webhook-handler.md) describes the function wrapper and what was verified with a fake request.
* **Added**: the concept page [Payment events](/concepts/payment-events.md): the handled event types, what each writes and what is not handled.
* **Updated**: [Webhook handler](/concepts/webhook-handler.md) explains that a handler can skip an event with a code.
* **Updated**: [Webhook handler](/concepts/webhook-handler.md) describes the Firestore event store, what was verified with a fake and what was not.
* **Added**: the concept [Engineering standards](/concepts/engineering-standards.md) and the playbook [Commit and branch](/playbooks/commit-and-branch.md); updated [Raise an issue or a pull request](/playbooks/raise-an-issue-or-pull-request.md) to the three part pull request format (draft).
* **Initialization**: Created the bundle: four playbooks, three concepts and two decisions. All pages are drafts.
* **Added**: the concept page [Webhook handler](/concepts/webhook-handler.md).
* **Added**: the concept page [Checkout session](/concepts/checkout-session.md).
