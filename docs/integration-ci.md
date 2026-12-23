# The weekly integration run

`npm run test:integration` runs the kit against the real Stripe test-mode API (see [integration-tests.md](integration-tests.md)). A workflow, `integration-tests.yml`, can run it once a week on the main branch and open one issue when it fails, so a regression that reaches main is seen. It is off until the owner switches it on.

## What it does

- Starts on a weekly schedule (Tuesdays, 06:23 UTC) or by hand, and never on a push, a pull request or `pull_request_target`. A test checks this.
- Does nothing unless the repository variable `INTEGRATION_CI_ENABLED` is exactly `true` (the kill switch: set it to anything else, or delete it, to stop the run), and only for the main branch, so a manual start from another branch is skipped.
- Checks out main without keeping the token, installs the Stripe CLI at a pinned version after checking its checksum, and runs the suite with the Stripe key in the environment of that one step only. Before any Stripe call the step stops if the key is missing or is not a test-mode secret key; it never prints the key, and the workflow never prints the environment.
- Every object a run creates is tagged and cleaned up as [integration-tests.md](integration-tests.md) says, and the rules for the shared test account are unchanged: an untagged object is never deleted or archived.
- Runs one at a time (a concurrency group), with a time limit of 45 minutes.
- Keeps the result of the run as a build artefact named `integration-result` for 90 days, also when the run fails. It is one JSON file with the test file names, the test names, pass or fail, the counts, the commit and the date. It holds no log, error message, environment value, key or Stripe object id, because anyone signed in to GitHub can download the artefacts of a public repository. A run that stops before the tests start, for example on a missing key, leaves no file.
- On a failure, a separate job with no secret and the permission to write issues opens one issue labelled `integration-ci`, or adds a comment to the one that is open. It holds the address of the run and nothing from its output; close the issue when the cause is fixed.

## The key: rotation and what a leak could do

Rotate the key every 30 days: create a new key in the Stripe Dashboard, replace the secret, delete the old key. The key is for test mode only, so a leak cannot move real money and cannot touch a live account; it could create, change and delete test objects in the account, including the ones of other tests, and read its test data. Revoke it in the Dashboard the moment a leak is suspected.

## The residual risk

A repository secret that is not held in a protected environment can be read by any workflow file on any branch that someone with write access pushes, and this workflow uses no environment. The guards are that pull requests from forks are not given secrets, and that this job runs for main only and starts only on a schedule or by hand. A person with write access who can push a workflow file could still read the secret, which is why the key is for test mode only and short lived.
