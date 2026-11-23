---
okf_version: "0.3"
title: stripe-firestore-sync-kit maintainers' guide
description: How to download, run, change and release this kit, and the rules every change follows. Use it before editing code, tests or this bundle.
license: Apache-2.0
---
# Playbooks

* [Playbooks index](/playbooks/index.md) - every playbook page, with its folder
* [Set up the repository](/playbooks/set-up-the-repository.md) - clone, install and check that everything passes
* [Run the tests](/playbooks/run-the-tests.md) - what runs, in which mode, and what must never run
* [Raise an issue or a pull request](/playbooks/raise-an-issue-or-pull-request.md) - what to include and what CI must pass
* [Update this bundle](/playbooks/update-this-bundle.md) - edit a page, keep trust and freshness honest, run the gate
* [Commit and branch](/playbooks/commit-and-branch.md) - small atomic commits, semantic messages, short branch names
* [Uninstall and clean up](/playbooks/uninstall-and-clean-up.md) - what to remove when the kit is no longer used

# Concepts

* [Concepts index](/concepts/index.md) - every concept page, with its folder
* [Test mode only](/concepts/test-mode-only.md) - the safety rule for keys, data and tools
* [Project scope](/concepts/project-scope.md) - what the kit is and what is not built yet
* [Engineering standards](/concepts/engineering-standards.md) - the rules for commits, branches and pull requests
* [Webhook handler](/concepts/webhook-handler.md) - verification, answers and the retry rule
* [Payment events](/concepts/payment-events.md) - one-off payments: what is handled, written and not handled
* [Subscription sync](/concepts/subscription-sync.md) - re-fetch, stored fields and ordering
* [Claims and entitlements](/concepts/claims-and-entitlements.md) - an optional custom claim and stored entitlements
* [Product and price catalogue](/concepts/catalogue.md) - products and prices in Firestore, and Checkout from the catalogue
* [Upstream watcher](/concepts/upstream-watcher.md) - what it reads, how it avoids repeats, what it opens
* [Security rules](/concepts/security-rules.md) - what clients may read and write
* [Backfill](/concepts/backfill.md) - recovering missed events
* [Invoice events](/concepts/invoice-events.md) - invoices: what is handled, written and not handled
* [Checkout session](/concepts/checkout-session.md) - allowlists, answers and what is unproven
* [Customer portal session](/concepts/portal-session.md) - the portal url, the allowlist and the Dashboard step
* [Customer records](/concepts/customer-records.md) - the optional customer event sync
* [Customer on user creation](/concepts/auth-customer.md) - the optional Auth trigger and its Preview status
* [Data model and retention](/concepts/data-model.md) - collections and how long event records are kept

# Decisions

* [Decisions index](/decisions/index.md) - every decision page, with its folder
* [Why a function kit](/decisions/why-a-function-kit.md) - the packaging choice and its public source
* [Licence](/decisions/licence.md) - the licence and the copyright holder
