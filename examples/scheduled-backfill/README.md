# Example: a scheduled backfill of missed webhook events

This folder shows one scheduled function, `recoverMissedEvents`, in Stripe test mode. It runs every six hours and recovers the events that Stripe still counts as undelivered, through the same handlers as the webhook, so a failed delivery is not lost after Stripe's retries end.

- It lists events of the last 30 days, the most Stripe keeps.
- An event that the webhook recorded before is skipped, so a run changes nothing the webhook has already done.
- The handler list must match the webhook's: an event of a type that is left out is not recovered.

This folder is an example in the repository. It is not part of the published package.
