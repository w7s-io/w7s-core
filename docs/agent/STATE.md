# W7S Core Agent State

## Current Runtime State

- 2026-11-27: `w7s.io` is the canonical W7S control-plane and default app domain. Core retains `w7s.cloud` as a compatibility domain while clients migrate. Both domain families resolve the same deployment records, but all generated URLs and official developer guidance use `w7s.io`.
- 2026-11-13 17:58 UTC: runtime `aefbeda` verified through `/health`; Be Fluent Kids apex/www HTTP and HTTPS serve revision 3 and PNG with exact SHA-256 matches. Provider fallback origin `saas-origin.w7s.cloud` is active, with proxied AAAA `100::` and SaaS zone route `*/*` to `w7s-io`. The metadata and certificate fixes below passed live acceptance without changing customer DNS or nameservers.

- 2026-11-13: external-domain provisioning no longer submits unused Cloudflare Custom Metadata. A regression test simulates an account rejecting that field and verifies the W7S mapping persists. Live Be Fluent Kids acceptance must be checked after deploying this fix.
- CNAME-first certificate issuance uses HTTP DCV. Redeploying a hostname with a non-active TXT certificate switches its issuance method to HTTP; active certificates remain unchanged.

- 2026-11-11: `USAGE_LEDGER` stores new W7S usage increments in SQLite Durable Objects sharded by environment/day. App/owner/global updates are atomic and no longer write KV per event. Read paths combine legacy KV baselines with ledger deltas; the hourly collector must only persist legacy/provider totals, never the combined view. Without the binding, local/test environments retain the legacy writer.
- Identical logs within a single invocation are stored once with `occurrences` and `lastTimestamp`; log quota units still count every retained occurrence. Deduplication never crosses tenant or invocation boundaries.
- Verification: typecheck, 200 Node tests and 7 Workers-runtime tests pass, including legacy baseline reconciliation, zero KV writes per event, concurrent increments, retention and quota reads. Live deployment verification is required before treating this as active behavior.

- W7S core routes deployed apps from default domains, repo-prefix paths, and custom domains.
- Runtime usage is accounted through `runtime.request` and app suspension is enforced by W7S cost guards.
- The hourly Cloudflare usage collector merges each app into its daily rollup, then rebuilds shared owner/global aggregates once per environment with serialized KV writes. This avoids Workers KV same-key 429s during fleet scans.
- The `omattic` organization is exempt from W7S-owned daily, burst, suspension, and free-tier deployment-shape enforcement. Usage is still recorded for observability, and Cloudflare platform limits still apply.
- Production config generation must preserve `W7S_LIMIT_EXEMPT_ORGS`. The canonical Wrangler file alone is insufficient because GitHub Actions deploys `wrangler.generated.jsonc`; omitting the variable there causes stale or newly collected limit states to suspend otherwise exempt Omattic leaf applications.
- Short-window `runtime.request` limits can suspend apps when real application traffic exceeds policy.
- Scanner traffic against mapped custom domains can generate W7S-owned `not_found` 404 responses before the app runtime does useful work.

## Active Priorities

- Hosted verification found that custom-host middleware still checked exact mappings only, allowing platform health/API handlers to shadow wildcard application routes. It now uses the same exact-first wildcard resolver as runtime dispatch, with GET/POST control-path regression coverage.
- Hosted SQLite smoke exposed missing uploader support for `cloudflare:workers`. The native uploader now preserves this exact runtime import (including TypeScript and re-exports) without attempting archive resolution. Other unsupported external packages remain rejected. Both live-discovered fixes are deployed and verified.

- Generic wildcard application domains are deployed on main. Single-label wildcard root mounts require DNS authorization; exact hosts take precedence; application/environment replacement is blocked. See `docs/wildcard-app-domains.md` for limitations and rollout gates.
- 2026-10-26: hosted run [40384437801](https://github.com/w7s-io/w7s-core/actions/runs/40384437801) passed first-level Photomattic HTTPS, wildcard/exact routing, unknown-host/auth rejection, dynamic SQLite object isolation, application/environment isolation, and persistence across a real code redeploy. Runtime release `0e661911750c406cb8cc8f324d65c5b2667ce69a`, branch main, deployedAt `2026-10-26T19:10:16Z`. Core checks pass 201 tests; the hosted branch adds 4 local fixture tests (205 total). Synthetic data was cleared, temporary DNS/routes removed, and test Workers disabled; empty namespaces remain. Harness/evidence is on `test/hosted-wildcard-smoke`. Photomattic adoption and branded login deployment remain separate follow-up work.

- Monorepo deployments can declare a stable `name` in each leaf `w7s.json`. W7S scopes every existing repository-based deployment surface through an effective application identity, so sibling folders do not overwrite each other.
- Permanent tenant branches can set `routing.customDomainBranchMode` to `direct` and `routing.defaultDomain` to `false`, attaching only their declared custom hostname without a generated `*.w7s.cloud` route. Direct-mode CNAME hostnames may contain `{branch}`, which resolves to the sanitized source branch so one tenant template can provision `demo.omattic.com`, `inglesconliza.omattic.com`, and later workspaces without branch-specific commits.
- Native deployments receive branch, full commit hash, deployment time, source repository, and application identity as W7S metadata bindings plus legacy health metadata aliases.
- 2026-10-29: Production release `a4b193d136536e2247e92b98bc6993485e9757ff` adds retained, repository-authorized diagnostics for unexpected deployment failures. A 500 now carries `x-w7s-diagnostic-id`, JSON `details.diagnosticId` and `details.stage`; the record captures the failed sub-operation and bounded error text for 30 days. The main deploy workflow [40903516810](https://github.com/w7s-io/w7s-core/actions/runs/40903516810) and public health verification passed; deployedAt `2026-10-29T15:38:17Z`.
- Queue declarations may expose native producer bindings while W7S keeps isolated queue provisioning and HTTP consumer delivery.
- W7S Core dispatches Cloudflare Email Routing events to the standalone `omattic/inbox-gateway` production deployment by default, with environment overrides available when needed.
- The gateway returns a signed raw-envelope stream to W7S Core. Core resolves the tenant custom-domain path and dispatches the stream directly to the tenant Worker, avoiding a recursive public fetch during the Email Routing event.
- Public runtime routing returns 404 for `/_w7s/*`; queue, schedule, workflow, and email delivery reach those routes only through direct platform dispatch.
- Unresolved W7S runtime routes return a W7S-owned `deployment_not_connected` 404 instead of a generic Cloudflare or plain-text error. Browser navigations receive minimal HTML with only the error code and message, while non-navigation requests receive JSON.
- Native Workers whose `wrangler.json` declares `no_bundle: true` upload their complete JavaScript module tree. This preserves framework modules reached only through runtime `import()`, including Nitro SSR services and lazy route chunks.

- Keep custom-domain scanner noise from suspending customer apps when W7S returns cheap `not_found` 404 responses.
- Continue recording `runtime.request` telemetry for all routed requests, including scanner 404s.
- Preserve suspension behavior for actual app/workload traffic and non-rate policy enforcement.
- Keep platform health responses compatible with backend metadata expectations by exposing `branch`, `commitHash`, and `deployedAt`; `commitId` remains present for backward compatibility.
- Native backend manifests support Cloudflare Email Service send bindings through `bindings.email`, uploaded as Worker `send_email` bindings.
- `CNAME` entries can include path prefixes, such as `omattic.com/compress-video`; W7S strips that prefix before serving the app.
- Custom-domain path mappings are merged per hostname. A root hostname redeploy preserves sibling path routes from other repos, such as `www.omattic.com/compress-video`.
- Custom-domain path mappings also persist as independent v2 KV records keyed by hostname and path prefix. Runtime resolution merges these records with the legacy aggregate, preventing concurrent sibling deployments from losing one another through KV read-modify-write races.
- W7S Core's production Worker cron is explicitly configured as `* * * * *`. App-level `w7s.json` schedules are evaluated every minute, and schedule locks are keyed by mapping plus scheduled minute to suppress duplicate delivery for the same minute.
- Front-door custom-domain authority is optional. Path routes work by default, and deploy responses warn when a path under a root hostname is not explicitly allowed by that root repo's `routing.customDomainAuthority`.
- Custom domains can attach through Cloudflare Worker Routes when the customer zone is visible to the W7S API token, or through Cloudflare for SaaS Custom Hostnames when `CLOUDFLARE_SAAS_ZONE_ID` is configured and the customer DNS remains external. The SaaS path provisions Custom Hostnames without requiring W7S `_w7s` TXT allowlists yet.
- ISO readiness planning for hosted W7S lives in `docs/iso/`.
- The first ISO asset and data inventory draft lives at `docs/iso/asset-and-data-inventory.md`.

## Known Incident Context

- As of 2026-09-07, W7S Core includes and deploys the Cloudflare for SaaS custom-hostname fallback path. A Tripolaris retry reached that path and failed with `Unable to provision Cloudflare for SaaS custom hostname tripolarisbarcelona.com: Authentication error`, which means the live W7S Cloudflare token or zone entitlement still needs Custom Hostnames/SSL access before external-DNS custom domains can provision successfully.
- `omattic/seokeywordexplorer-com` received a production suspension notification on 2026-07-11 because `runtime.request` hit the repo short-window policy at `300/300`.
- Live Analytics Engine data showed the burst was custom-domain scanner traffic on `www.seokeywordexplorer.com`, mostly `curl/8.7.1`, probing secret/admin paths and receiving `not_found:custom-domain` 404s.
- The deployed SEO Keyword Explorer commit already returned plain 404s for scanner paths; the remaining issue was W7S suspension enforcement counting cheap W7S-generated 404 bursts as suspendable app traffic.
