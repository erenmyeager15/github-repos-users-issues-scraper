# GitHub Repository Monitor - Releases, Issues & Repos

Monitor **public** repository metadata with the official GitHub REST API: stars, forks, open-issue count, push time, archive/branch/license status, latest release, optional recent issues and pull requests, and bounded private change history. Export dataset rows and Markdown/CSV change reports. No browser, proxies, profile scraping, individual issue/release authors, review/comment bodies, private repositories or credential collection. This repository-only revision disables the legacy user/profile/token/proxy inputs; keep their legacy values empty, false or direct.

## Quick start

Default: one genuine public project, one result, direct unauthenticated API access; no token needed.

Example input:

    {"repos":["openai/openai-node"],"maxResults":1,"includeIssues":false,"includeLatestRelease":true,"trackChanges":true,"monitorName":"github-repository-watchlist","proxyConfiguration":{"useApifyProxy":false}}

The normal default uses repository and latest-release endpoints (a missing release is valid).
Provide exact owner/repo identifiers or supported HTTPS GitHub repository URLs. Search queries use only the official repository search endpoint; explicit inputs and results are deduplicated. Up to 1,000 requested results is an input ceiling, not a promise of volume: this public API actor makes at most 60 HTTP attempts per run and follows server limits, which may stop work much earlier. Search pagination is bounded to ten pages per query. Issue and PR metadata uses one bounded page (up to 100) with recent creation order.

## Watchlist semantics

Set trackChanges and a stable monitorName; keep one schedule per watchlist. The first delivered observation is a baseline. Later delivered observations report changes in metrics, branch/archive, pushes, release tags and newly observed issue/PR numbers created at or after the previous confirmed issue-request second (stable IDs suppress duplicates; same-second timestamps are tied). Turning optional lookup off, an unavailable lookup or changing a result window must not manufacture deletion/new issue alerts. History advances only after a row is accepted for delivery; if storage fails after delivery, the run stops and a later run may repeat an alert rather than suppress an unseen change. Prior partial fields are retained. Unchanged rows are still delivered and billed; there is no changed-only billing option in this revision. The report is not evidence of exhaustive historical issue or release collection.

## Pricing and safety

The public configured price at review time was $0.002 per saved repository and $0.00005 per GB actor start (minimum one), plus any platform usage. Check the current [Pricing tab](https://apify.com/fascinating_lentil/github-repos-users-issues-scraper/pricing). No price rates are modified. Set a maximum-cost limit and small result count. If no product event can be funded, the actor does not make source requests. A source or storage failure can leave previously delivered rows and an honest failed/partial run status.

No redirect, login, token, proxy, or IP-rotation fallback is attempted. HTTP 401, 403, 429 and exhausted rate headers stop further requests. Transient 5xx/timeout retries are bounded and never shorten a valid Retry-After. Only documented repo, releases/latest, recent issues and repository-search paths on api.github.com are accepted; public visibility and record identity must be verified before emission. Repository free text is limited and obvious email/token patterns redacted; author/profile rows are omitted. Respect applicable repository content rights and API [Terms](https://docs.github.com/en/site-policy/github-terms/github-terms-of-service), [rate-limit rules](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api), and [REST API best practices](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api). No use for personal-information resale, spam, harassment or evading restrictions. Watchlist updates are not atomic across concurrent runs; use one schedule per named watchlist.

## Output

- Dataset: repository rows (including release/issue metadata when selected).
- RUN_STATUS: completion, stop or failure diagnostics.
- CHANGE_REPORT: Markdown watchlist report.
- CHANGE_REPORT_CSV: spreadsheet-safe CSV (formula-like text neutralized).

Source validation in this review uses only synthetic local fixtures. A live paid default-input validation is a separate release gate.
