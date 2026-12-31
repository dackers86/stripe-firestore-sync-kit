# Example: scheduled functions for the Stripe kit

This folder shows two scheduled functions in Stripe test mode:

- `recoverMissedEvents` runs every six hours and recovers the events that Stripe still counts as undelivered, through the same handlers as the webhook, so a failed delivery is not lost after Stripe's retries end.
- `refreshCatalogueDaily` runs every day and checks the public price list (the display catalogue) against Stripe. It logs a warning for each product Stripe does not know (deleted, or an id of another account or mode); an archived product is removed from the public list and is not logged. A run reads at most 1,000 products and may stop at the function's time limit; it resumes from the saved cursor on the next run. It needs the display collection described in [the client-readable catalogue](../../docs/client-readable-catalogue.md).

- It lists events of the last 30 days, the most Stripe keeps.
- An event that the webhook recorded before is skipped, so a run changes nothing the webhook has already done.
- The handler list must match the webhook's: an event of a type that is left out is not recovered.

This folder is an example in the repository. It is not part of the published package.
