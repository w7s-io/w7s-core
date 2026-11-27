# W7S Core Agent Decisions

## 2026-11-27: W7S uses w7s.io as its canonical platform domain

The control plane is `https://w7s.io/api/v1/*`, and default application URLs use `https://<owner>.w7s.io/<repo>/`. The existing W7S docs deployment continues to own the non-platform paths on the `w7s.io` apex. Core reserves platform control paths before application dispatch. `w7s.cloud` remains attached as a compatibility domain so existing deployments and pinned clients keep working while official tooling and documentation migrate to `w7s.io`.

## 2026-11-13: SaaS provisioning does not require Custom Metadata

Omit `custom_metadata` from Custom Hostname creation. Cloudflare gates that optional feature behind an account entitlement; including it blocked external-domain deployment for Be Fluent Kids. W7S stores repository, environment, and path routing in its own domain mappings and does not consume `request.cf.hostMetadata`. Existing hostname reuse, certificate validation, ownership checks, and optional custom origins remain unchanged.

New non-wildcard SaaS hostnames use HTTP DCV for the CNAME-first workflow. Redeployment migrates an existing non-active TXT certificate to HTTP DCV; active certificates are left untouched. Domain ownership and certificate validation still must complete at Cloudflare. See https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/security/certificate-management/issue-and-validate/validate-certificates/http/.

## 2026-11-09: Hourly usage aggregate writes are consolidated

The hourly Cloudflare collector writes per-app hourly and daily records during the fleet scan, then rebuilds owner and global daily aggregates once per environment after the scan. Aggregate writes are serialized and KV 429 retries wait at least one second before retrying. Workers KV limits writes to the same key to one per second, so this avoids repeated concurrent writes to shared aggregate keys while retaining an explicit alert if a collection or aggregate rebuild still fails.

## 2026-10-29: Retained diagnostics for unexpected deployment failures

Unexpected deployment failures must return a structured 500 with a diagnostic ID, failed sub-operation, and an `x-w7s-diagnostic-id` header. W7S retains a bounded record in the deployments KV namespace for 30 days, and exposes it only to a GitHub token authorized for the recorded source repository. This gives deployers actionable incident evidence without retaining uploaded archives, bearer tokens, or secret binding values.

## 2026-10-26: Generic wildcard routes, application-owned object models

W7S provides generic wildcard domains and existing SQLite Durable Object namespaces.
Applications own object IDs, tenant registries, authorization, SQL schemas, and
business lifecycle operations. No studio concepts belong in W7S. Exact hosts
override single-label wildcard matches. Wildcards require DNS authorization and
an accessible Cloudflare zone; SaaS wildcards are deferred. Existing KV claim checks
are not a transactional domain ownership lock.

## 2026-09-07: External-DNS Custom Domains Use Cloudflare for SaaS

W7S supports a second custom-domain provider for domains whose Cloudflare zones are not visible to the W7S API token. The existing Worker Route path remains the default whenever W7S can find the customer's Cloudflare zone. If no matching zone is visible and `CLOUDFLARE_SAAS_ZONE_ID` is configured, W7S provisions a Cloudflare for SaaS Custom Hostname in the provider zone and stores the normal W7S runtime mapping.

The SaaS path does not require W7S `_w7s` TXT allowlists yet. Cloudflare certificate validation still applies through the Custom Hostname validation records returned by Cloudflare. Ownership enforcement can be tightened later without changing the basic provider abstraction.

## 2026-09-04: Core Schedule Dispatch Runs Every Minute

W7S Core's production Cloudflare Cron Trigger is explicitly configured as `* * * * *`. App-declared five-field UTC cron schedules are evaluated on that per-minute tick and delivered to their configured backend paths when due. Schedule duplicate suppression remains keyed by deployment mapping plus scheduled minute, so repeated platform invocations in the same minute do not dispatch the same app schedule twice.

## 2026-09-01: W7S Owns Unresolved Runtime Route Errors

When a request reaches W7S but no deployment is attached to the resolved route, W7S returns a `deployment_not_connected` 404 from the platform Worker.

Top-level browser navigations, identified by `Sec-Fetch-Mode: navigate`, receive a minimal HTML page with only the error code and message. Other requests receive JSON with the same error code, host, and path. This keeps customer-facing misses owned by W7S while preserving machine-readable behavior for API clients, fetch requests, scanners, and scripts.

## 2026-08-31: Organization-Level W7S Limit Exemptions

`W7S_LIMIT_EXEMPT_ORGS` is a comma-separated list of GitHub organization slugs that bypass W7S-owned daily usage limits, short-window burst limits, app suspension enforcement, and free-tier deployment-shape caps. W7S continues collecting usage telemetry for exempt organizations. Cloudflare account and product limits remain outside this exemption.

The hosted control plane configures `omattic` as exempt because Omattic is the operator-owned product fleet and its tenant workloads should not be suspended by W7S free-tier protection.

## 2026-08-30: No-Bundle Workers Upload Their Complete Module Tree

When a native Worker's adjacent `wrangler.json` declares `no_bundle: true`, W7S uploads every JavaScript module under that Worker root instead of limiting the upload to the statically discovered import graph.

Framework output such as Nitro uses runtime `import()` for SSR services and lazy route modules. Omitting those modules can produce a successful deployment that fails every runtime request. The generated Wrangler configuration is the source of truth for this packaging mode.

## 2026-08-30: Leaf Manifests Own Application Identity

Second-level deployable folders may each contain a `w7s.json` with a stable `name`. The deployment API validates the `x-w7s-application` action header against that manifest name and derives an isolated internal identity from the source repository plus application.

All existing repository-scoped systems reuse that isolated identity, including Worker scripts, static assets, managed resources, queues, schedules, workflows, custom-domain mappings, usage, logs, suspension state, and cleanup. Repositories without a manifest name keep their legacy identity.

Permanent tenant branches may opt into direct custom domains with `routing.customDomainBranchMode: "direct"`. The default remains branch-prefixed custom domains for backward compatibility.

Direct-mode CNAME entries may use a `{branch}` hostname placeholder. W7S expands it with the sanitized source branch before validation and route attachment. This keeps one monorepo template deployable to permanent tenant hostnames without per-branch CNAME rewrites, while literal direct CNAME entries preserve their existing behavior.

Custom-domain route ownership is stored independently per hostname and path prefix in v2 KV records. The legacy per-host aggregate remains populated for compatibility, but runtime routing merges both forms. Parallel sibling app deployments can therefore update different paths without a last-writer-wins loss in the aggregate KV record.

W7S injects `W7S_BRANCH`, `W7S_COMMIT_HASH`, `W7S_DEPLOYED_AT`, `W7S_SOURCE_REPOSITORY`, and `W7S_APPLICATION` into native deployments. It also injects `GIT_BRANCH`, `GIT_COMMIT_HASH`, `BRANCH`, `COMMIT_HASH`, and `DEPLOYED_AT` aliases so migrated Workers expose complete health metadata without repository-specific deploy wrappers.

## 2026-08-30: Native Queue Producers And Shared Email Ingress

A queue object may declare `binding`. W7S binds that name as a native Cloudflare Queue producer while retaining W7S-owned provisioning, isolation, and HTTP consumer dispatch. Apps that use ordinary `Queue.send` and `Queue.sendBatch` therefore migrate without a custom producer API.

The W7S Core email handler dispatches raw Email Routing events to the standalone `omattic/inbox-gateway` production deployment by default. An application-scoped target remains configurable for compatibility. The gateway remains stateless and tenant storage stays inside the selected tenant deployment.

Email Routing uses a two-stage direct dispatch. W7S sends the raw stream to the gateway for recipient resolution and signing, then dispatches the returned envelope directly to the tenant route. Public custom-domain requests cannot access `/_w7s/*` internal delivery paths.

## 2026-07-12: Scanner Not-Found Bursts Do Not Suspend Apps

W7S records all routed requests as usage, including W7S-generated `not_found` 404 responses on mapped custom domains.

For short-window rate enforcement only, W7S suppresses app suspension for:

- `static_fallback`
- `not_found`

Rationale: these responses are cheap platform-generated outcomes commonly caused by external scanners. They should remain visible in telemetry and usage counters, but they should not make a customer app unavailable when no customer runtime work is being performed.

Non-rate policy enforcement and real app traffic remain suspendable.

## 2026-07-16: Email Service Bindings Are Native Backend Runtime Bindings

W7S supports Cloudflare Email Service send bindings through `bindings.email` in `w7s.json`.

Declarations are uploaded as Worker metadata bindings with `type: "send_email"`. W7S passes through optional binding restrictions:

- `destinationAddress`
- `allowedDestinationAddresses`
- `allowedSenderAddresses`

W7S does not onboard Email Service sending domains. The Cloudflare account must already have sending enabled for the sender domain before app code calls `env.EMAIL.send(...)`.

## 2026-07-21: CNAME Supports Path-Based Custom Routes

W7S accepts CNAME entries as either host-only routes or host plus path-prefix routes.

Examples:

- `www.example.com`
- `omattic.com/compress-video`

Path routes attach Cloudflare Worker routes like `omattic.com/compress-video*` and store path-aware KV route mappings. At runtime, W7S chooses the longest matching path prefix for the hostname and strips that prefix before dispatching to the app, so the target app can keep normal root-relative routes and assets.

## 2026-08-10: Front-Door Path Authority Is Advisory By Default

W7S keeps path-based custom-domain routing low-friction. A repo can attach a path route under a hostname owned by another repo without a blocking front-door policy, so existing deployments continue to work by default.

Root hostname repos can declare `routing.customDomainAuthority` in `w7s.json` to explicitly allow delegated path prefixes by repository. When a path route is not covered by that optional authority, the deploy response returns a warning instead of blocking the deployment.

Rationale: W7S should support an Omattic-style root site that acts as the security front door for path-mounted tools, but guard adoption should be incremental. Warnings promote the safer topology without breaking path routing during migration.

## 2026-08-11: ISO Readiness Plan Lives In W7S Core

The ISO 27001, ISO 27018, and ISO 27701 readiness planning workspace lives under `docs/iso/` in `w7s-core`.

Rationale: the plan is directly about hosted W7S core platform compliance and should live in the primary platform repository.

## 2026-11-11 Durable usage deltas and invocation log deduplication

Move new usage increments from three read-modify-write KV operations to one RPC that transactionally updates app, owner and global daily rollups in an environment/day SQLite Durable Object. Preserve KV as the pre-cutover baseline and hourly provider snapshot store. Combine the two only on reads so collector rebuilds cannot replay live increments. This improves increment consistency but does not make the separate quota-check and subsequent event recording an atomic reservation protocol; billing delivery semantics are unchanged.

Deduplicate only exact normalized log records from the same invocation. Preserve occurrence counts for quota accounting and a last-occurrence timestamp for diagnosis. Keep distinct messages and separate invocations independently observable.
