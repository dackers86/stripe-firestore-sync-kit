---
okf_version: "0.3"
title: stripe-firestore-sync-kit maintainers' guide
description: How to download, run, change and release this kit, and the rules every change follows. Use it before editing code, tests or this bundle.
license: Apache-2.0
---
# Playbooks

* [Set up the repository](/playbooks/set-up-the-repository.md) - clone, install and check that everything passes
* [Run the tests](/playbooks/run-the-tests.md) - what runs, in which mode, and what must never run
* [Raise an issue or a pull request](/playbooks/raise-an-issue-or-pull-request.md) - what to include and what CI must pass
* [Update this bundle](/playbooks/update-this-bundle.md) - edit a page, keep trust and freshness honest, run the gate

# Concepts

* [Test mode only](/concepts/test-mode-only.md) - the safety rule for keys, data and tools
* [Clean room provenance](/concepts/clean-room-provenance.md) - what the kit may be written from
* [Project scope](/concepts/project-scope.md) - what the kit is and what is not built yet
* [Webhook handler](/concepts/webhook-handler.md) - verification, answers and the retry rule

# Decisions

* [Why a function kit](/decisions/why-a-function-kit.md) - the packaging choice and its public source
* [Licence](/decisions/licence.md) - the default licence and what is still open
