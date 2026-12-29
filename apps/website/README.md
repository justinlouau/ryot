# Website

Route modules connect React Router to the website’s account, billing, contact, marketing, and support features.
Paddle and Polar webhook adapters verify the request and translate it into a billing event.
The billing service owns fulfillment, renewal, and revocation. The website calls the instance
admin API through `@ryot-io/instance-contract`.

Billing events are keyed by provider and event ID. A PostgreSQL advisory lock serializes processing
per customer. The website checkpoints provisioned resources and enrollment email progress so a
provider retry can resume after a failure. For Cloud enrollment, the website saves the request ID
before contacting the instance. The instance commits the user, sign-in identity and replay receipt
together. If a cancellation follows an interrupted enrollment, the instance disables the existing
account or records that the request ID can never create one. A signed cancellation can settle a
matching pending event during a payment provider outage once the instance confirms revocation.
Pending email data is encrypted with a key derived from
`SERVER_ADMIN_ACCESS_TOKEN` and cleared after delivery. Changing that token invalidates active website
and support admin sessions and prevents decryption of pending billing and deletion emails.

Support tickets live on the website. Customers sign in to open and answer tickets at `/support`. The
support admin unlocks `/admin` with `SERVER_ADMIN_ACCESS_TOKEN`. Customers select Cloud, self-hosted
or general when opening a ticket. The form defaults to the only product in their purchase history,
or general otherwise. Notification emails contain the ticket number, its subject, the new message
and a link. Closed tickets disappear after 90 days. Cleanup runs at startup and hourly.
Reopening stops expiry until the next close.

## Independent purchases

Each customer can hold one open Cloud plan and one open self-hosted Pro purchase. Checkout uses the
customer's preferred provider. A subscription is identified by its provider and subscription ID.
Lifetime sales use the Paddle transaction ID or Polar order ID. Reviewed lifetime grants for both
products have no payment details. Checkout reuses an unpaid session for the same product.

Startup applies migrations before serving requests and starts reconciliation. Every six hours
the website retries pending events and refreshes subscriptions from Paddle and
Polar. Subscription webhooks use the same provider lookup. A scheduled cancellation keeps access
through the provider's end date.

## Website analytics

The production website and documentation send cookie-free events to separate Umami properties.
The public website ID is sufficient for collection. Management tokens belong outside the builds.
Use Search Console for queries and impressions, then compare landing pages and referrers in Umami.

- **Ryot Landing** records the homepage, pricing promise and published articles. Compare section and
  FAQ views with trial, demo and installation clicks by placement. Views count a heading visible for
  one second. `blog-read` means the last article element was visible. The sign-in and Cloud funnels
  end in the browser. Use Journeys to explore routes and Attribution to compare checkout starts.
- **Ryot Docs** uses canonical paths without HTML extensions. Compare `search-completed`,
  `search-empty` and `search-result-clicked` by page. Result counts describe the displayed list
  and stop at five. The installation funnel follows a Compose copy through to First steps. Copies
  measure interest and cannot confirm an installation. Neither search text nor copied code is sent.
- Both properties send performance samples for the first document and group missing links under
  `/404`. There is no shared visitor ID across sites. Keep campaign tags public and non-personal,
  for example `?utm_source=reddit&utm_medium=social&utm_campaign=launch`. Values start with a
  letter and allow letters, digits, underscores and hyphens up to 48 characters.

The website remembers the first tagged campaign or recognized referrer in the tab for 30 minutes.
An unpaid checkout retains those labels through a trial. Fulfillment consumes the matching checkout
and clears trial attribution at payment or cancellation. Successful production fulfillment sends
`trial-activated` or `purchase-completed` separately from browser activity. Count events by
campaign, product, plan and provider. Group revenue by currency. Amounts are gross first charges
from Paddle or Polar, excluding renewals and without deductions for later refunds. Delivery is
best effort after commit. Use the provider records for accounting.

## Documentation feedback

The docs submit ratings to `POST /api/documentation-feedback`. Only the docs origin can submit
through the browser. The form sends no credentials and its contents stay out of Umami. Open **Docs
feedback** from the support admin to see pages with the most negative ratings first. Filter by page
or reason and mark items reviewed to remove them from the queue. All ratings still count toward the
page totals.

## Tests

Run the website checks and tests from the repository root. The e2e task builds the production website
and uses the shared PostgreSQL test container. Install Playwright Chromium in the website workspace
before running browser tests. The tests use a local SMTP inbox and fake provider endpoints.

```sh
bun turbo --filter=@ryot-io/website check
bun turbo --filter=@ryot-io/website test test:e2e
bun turbo --filter=@ryot-io/e2e test:e2e -- src/api/website/cloud-purchase.test.ts
```

## Account deletion

The public `/delete-account` page requires a new website sign-in. An app handoff expires after
15 minutes and must match the linked Cloud account. Confirmation expires after five minutes.
The website records the target under the customer lock, starts instance deletion to revoke access,
and cancels only that customer's open Cloud subscription. Startup and a 30-second retry loop resume
unfinished requests. For a failed or unknown operation, the website resubmits the original user ID
and saves the returned operation. If both the user and deletion record are missing, the website logs
a reconciliation error. Check the customer and operation against instance backups and restore the
missing records before retrying. Only a completed deletion permits unlinking.

Retired purchase references prevent old billing events from restoring access. Keep transaction and
provider references for accounting and applicable statutory retention requirements. Refunds follow
the existing terms. Deletion removes contact submissions and Cloud tickets. Any self-hosted purchase,
including an expired one, preserves the website login, self-hosted and general tickets, purchase
history and Pro keys. Otherwise all tickets are removed and the website identity is anonymized.
The same transaction queues the encrypted recipient for confirmation. The email worker retries
delivery for up to 24 hours. Delivery failures cannot undo deletion or prevent a new Cloud purchase.

Restores must reapply completed deletions before serving traffic.

## Ryo reports

The production server accepts anonymous JSON at `POST /api/ryo-reports`. Configure
`TRUSTED_PROXIES` for the reverse proxy and disable request body logging there. Each process
limits an IP to five attempts per minute in memory. The website stores only the reason, optional
explanation and excerpt, a random report ID, creation time and review outcome.

Open `/admin/reports` with the support admin session. Treat excerpts as untrusted. Reproduce
harmful cases with synthetic data, improve the prompt or tool safeguards and add a regression test
before marking the report addressed. Dismiss spam or invalid cases. Never copy submitted text into
logs, issues or fixtures. The queue hides expired reports immediately. At startup and hourly,
one database statement replaces reports aged 90 days or more with totals by reason and outcome.
