# Naughty Pilot X restoration

The subsequent [execution engine build](execution.md) supersedes this milestone's OnlyTraffic handoff and background-worker status.

The restoration branch is `restoration/naughty-pilot-x`. The `restoration/baseline` branch preserves the starting source at `52d9989`. No production database changes were made. This slice uses the existing tables and migrations.

## Recovered and connected

- Reused the campaign generator, creative text generator, OpenAI Responses API adapter, landing page analyzer and deterministic forecast engine. Their earlier implementation can be traced through `38f5279`, `f2c9c02`, `6a7e189`, and `967657e`. The current modules live in `server/`; Vercel continues to expose one guarded API function.
- Reconnected the 20 historical intelligence definitions as named tools. Each runs through a shared structured-output path using the founder's recent campaign metrics and content titles. The original Markdown remains available. Forecast calculations run locally from explicit inputs. AI campaign plans can open the existing campaign draft form.
- Added Command Center, Content Studio, Traffic Engine and Intelligence to the signed-in founder workspace. Older campaign, tracking, profile, content and settings tools remain accessible. Removed the sample-data flag from the Vercel build configuration.
- Added OnlyTraffic Studio wallet balance, attached OnlyFans account selection, paginated CPL offers and orders, CPC campaign reports, and eligibility and pricing quotes. Provider amounts retain their original units until display. Unmeasured subscribers and revenue remain unavailable. Command Center shows CPC lifetime aggregates only when the complete provider campaign list fits on one page.
- Results and saved creative copies use existing founder storage. Saving again returns the same library record and preserves user edits. The existing pause and generation cap still apply. Local SQLite continues serving its original workflows.

## Setup and deployment

1. Install Node.js 24 and run `npm ci`. Use `npm run dev` for the existing SQLite development workspace. For the restored founder workspace, use the dedicated Supabase project and the setup in [founder-deployment.md](founder-deployment.md). Apply the existing migrations if the target project is new.
2. Set `NP_OPENAI_API_KEY` and optionally `NP_OPENAI_MODEL`, `NP_OPENAI_MAX_OUTPUT_TOKENS` and `NP_OPENAI_TIMEOUT_MS` in server configuration. Larger batches depend on the selected model and output budget. Generation is synchronous in this slice. See [OpenAI Responses](https://developers.openai.com/api/reference/responses/overview).
3. Set `NP_ONLYTRAFFIC_API_KEY` as a server secret using an active OnlyTraffic Studio key authorized for the account. The adapter uses the documented `X-API-Key` header and fixed HTTPS Studio origin. Validate wallet balance and campaign reporting against Studio on a protected preview. See [OnlyTraffic API](https://onlytraffic.com/docs/api/introduction) and [CPL quote](https://onlytraffic.com/docs/api/cpl-orders-quote).
4. Run the checks below. Deploy a preview from the restoration branch and set `NP_BASE_URL` to that preview's origin. Sign in as the founder and verify the live providers before promoting.

```sh
npm run typecheck
npm run build
npm test
npm run test:e2e
npm run test:e2e:founder
```

## Verification boundaries

- The previously connected OnlyTraffic Studio integration reported an inactive key. The REST client and UI are verified against fixtures. A live key is needed to verify the customer's data. OpenAI contract tests exercise the request and response path with fixtures.
- Ordering and launching hand off to Studio. Live provider writes, spending permissions, reconciliation, and background optimization are still pending. First-party links and signed conversion ingestion remain available through the existing backend.
- Landing analysis inspects the fetched HTML. Browser rendering, accessibility audits, and crawling are pending. The fetch accepts final public HTTPS URLs and rejects redirects and nonpublic destinations.
- The 20 skills share one generation runner and completed-run history. Dedicated skill chains, provider-selectable AI, image and file inputs, asset versioning, publishing agents, background workers, and persistent learning are pending.
- Additional candidates with published advertiser APIs include [ExoClick](https://docs.exoclick.com/), [TrafficJunky](https://api.trafficjunky.com/api/documentation), [TrafficStars](https://trafficstars.com/blog/how-to-use-trafficstars-api), and [Adsterra](https://adsterra.com/api/). [JuicyAds](https://help.juicyads.com/hc/en-us/categories/203800507-Advertiser-FAQ) documents dashboard workflows and conversion postbacks. Account eligibility and campaign acceptance require provider verification. These candidates have no implemented adapter in this branch.
- Perchance requires the owner's existing source or supported integration details.
