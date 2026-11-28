# Security policy

This is alpha release 0.0.1. Only the latest alpha receives fixes. There is no response time and no production guarantee.

What the kit protects against, and what stays possible, is in [the threat model](docs/threat-model.md).

The kit is not proven in production. It accepts Stripe test and live keys, and reads the mode from each key. Test keys are used only for development, tests and CI. Live use is at your own risk: check the setup in test mode first, and keep test and live data in separate Firebase projects, as the installation guide says.

Report a vulnerability through GitHub's private vulnerability reporting: choose **Report a vulnerability** on the repository's **Security** tab. Do not report it in a public issue, discussion or pull request.

Issues with live keys, live-mode events and live-mode answers are in scope.

Never include a real key, token or card data, or a customer's data, in a report. Use a made-up key in a report.
