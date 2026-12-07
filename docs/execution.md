# OnlyTraffic execution engine

This build routes paid operations through the founder’s database-backed queue. The previous local campaign approval workflow stays separate. Production deployment and live provider charges were outside this verification run.

## Preview setup

1. Apply the existing founder migrations, then `20261206000000_execution_engine.sql` to a dedicated Supabase preview database. It adds execution settings, queued operations, and provider reports, and creates the private `np-creative-assets` Storage bucket. The service role owns all access. Keep an existing database backup before applying migrations to production.
2. Set an active Studio key as `NP_ONLYTRAFFIC_API_KEY`, configure the existing founder environment, and sign in. Test the connection from **Traffic Engine → Execute in OnlyTraffic**. Provider reads and writes use the fixed Studio HTTPS origin. [API contract](https://onlytraffic.com/docs/api/introduction)
3. For images, set `NP_OPENAI_API_KEY` and optionally `NP_OPENAI_IMAGE_MODEL`. **Content Studio → Generate campaign images** stores a private PNG batch. Use the resulting image in Traffic Engine, submit it with public copy to OnlyTraffic, and select the provider creative after its status becomes active. [Image API](https://developers.openai.com/api/reference/resources/images/methods/generate) · [OnlyTraffic creative API](https://onlytraffic.com/docs/api/cpc-creatives-create)
4. Start `npm run worker` as a separate long-lived Node 24 process with the same server environment. Supply environment variables through the host or process manager. In a local shell, `node --env-file=.env.local server/execution-worker.mjs` loads the preview values. Vercel hosts the HTTP app and does not keep this process running. Run a single worker per founder to avoid redundant report polling. Database claims serialize submitted commitments across workers.
5. In **Settings → Media buying permissions**, set the per-operation, daily UTC, and monthly UTC commitment limits. Resume planning from Founder controls. One-off submissions can be processed immediately through the app. Scheduled and recurring submissions need the worker and the scheduling permission. Spending and automatic optimization start disabled.

## Provider operations

| Operation | Integration |
| --- | --- |
| Wallet, accounts, CPL offers, order status, CPL payment ledger | Read through Studio API. The worker refreshes wallet/CPC metrics and checks known provider IDs. |
| Fixed-price CPC | Quotes and creates orders with an explicit price per click and fixed click count. The worker re-quotes at execution and verifies the expected charge. A finite recurring series can schedule the next order after provider submission. |
| Budgeted CPC | Creates, pauses, archives, or resumes with explicit daily and total budgets and max bid. A budget update reserves its whole campaign cap against the owner’s commitment limits. |
| CPL purchase | Returns Studio quote and eligibility. Checkout opens Studio because the initial create call reprices server-side and has no client maximum-price or locked-quote field. The separate auto-renewal price ceiling does not constrain the first order. [CPL creation contract](https://onlytraffic.com/docs/api/cpl-orders-create) |
| CPL cancellation and CPC stop | Queued as owner-initiated provider actions. |
| CPC performance and optimization | Reads lifetime totals and budget utilization. Refresh reports on command or from the worker. The owner can allow automatic pauses only when measured spend and clicks pass their thresholds with confirmed zero conversions. |

## Reconciliation and limits

Request IDs make resubmitting the same request safe. A matching pending or uncertain request also blocks duplicate purchases under a different ID. A transport timeout or unconfirmed response becomes **Review** and holds its reservation. The worker does not automatically retry it. Verify it in Studio and record the provider ID or evidence that the original submission is absent. Read snapshots use bounded exponential backoff.

Limits cover new commitments submitted by Naughty Pilot. Existing provider commitments can continue accruing spend according to their provider budgets. Emergency pause invalidates previously queued paid and automatic jobs and stops new paid submission. A request already dispatched to the provider can still settle. Use the campaign-specific pause and stop controls to change provider delivery.

## Scope and verification

PostgreSQL and browser suites exercise the queue and founder workspace with labeled fixtures. Browser tests exercise authorization and a confirmed fixture launch on desktop and mobile. No live purchase or deployment was made. Live acceptance needs an active Studio key, funded eligible account, approved creative, and an owner-selected budget.

Still pending: live deployment and charge reconciliation, direct first-order CPL with an enforceable upstream price ceiling, provider wallet funding, external notifications, provider-side CPL renewal settings, advanced bid optimization and creative rotation, storage of historical provider snapshots, and Perchance integration once its source is supplied. The worker analyzes up to five pages per pass and stores the latest report. Recurrence stops on failure, uncertainty, a changed quote, or revoked authority.
