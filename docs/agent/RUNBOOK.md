# W7S Core Agent Runbook

## Local Verification

Hosted smoke tooling lives on `test/hosted-wildcard-smoke`, not main. Its runbook describes the guarded temporary-zone workflow and read-only preflight. Successful reference run: [40384437801](https://github.com/w7s-io/w7s-core/actions/runs/40384437801), core `0e66191`, fixture `da85cf1`. The harness requires an empty DNS/route zone, pins the core commit, uses short-lived test credentials, verifies data cleanup, and removes temporary DNS/routes. Do not cancel it during cleanup. Main documentation-only evidence commits do not change the deployed runtime release.

Use Node 22 and `npm ci`. `check` includes type checking, Node tests (including
Miniflare persistence), and `npm run test:durable` inside the Workers runtime.
Feature-branch/PR checks never deploy. Wildcard setup and hosted smoke-test gates
are documented in [wildcard application domains](../wildcard-app-domains.md).

```sh
npm run check
```

## Cloudflare for SaaS Custom Domains

If local OAuth cannot read the SaaS configuration, run `gh workflow run saas-diagnostic.yml -f hostname=example.com`. This read-only workflow uses the existing CI API token and reports the fallback origin plus hostname/certificate status without exposing credentials.

To repair a missing provider origin after authorization, add `-f ensure_origin=true`. The workflow creates proxied `saas-origin.w7s.cloud AAAA 100::`, attaches the zone-level `*/*` route to `w7s-io`, and sets that fallback origin. Existing specific routes retain precedence; conflicting origin DNS, fallback origins, or catch-all routes cause a failure instead of being overwritten. The default workflow remains read-only.

New hostnames use HTTP certificate validation, allowing Cloudflare to serve validation challenges after DNS points to the SaaS target. Redeploy to migrate a non-active TXT certificate created by older W7S versions to HTTP validation. Active certificates are not modified. Confirm hostname and SSL status are active and test the customer URL with TLS verification; a successful deploy alone does not prove readiness.

Configure these GitHub variables for the hosted W7S deploy when customer domains should remain on external DNS providers:

```text
CLOUDFLARE_SAAS_ZONE_ID
CLOUDFLARE_SAAS_CNAME_TARGET
CLOUDFLARE_SAAS_CUSTOM_ORIGIN_SERVER
```

`CLOUDFLARE_SAAS_ZONE_ID` enables fallback Custom Hostname provisioning when W7S cannot find a customer-domain Cloudflare zone. If it is omitted, the generated production config uses the W7S base zone id. The CNAME target is shown in deploy warnings so customers know where to point DNS.

After deployment, verify an external-DNS custom domain by checking the deploy response for `customDomainProvisioning`, then confirm the customer hostname appears under the Cloudflare for SaaS Custom Hostnames page for the W7S SaaS zone.

## Monorepo Application Verification

Give every independently deployed folder a unique `w7s.json` name. Deploy through the reusable action with that folder as `working-directory`, then confirm the response includes `application` and `sourceRepoSlug` and that sibling applications have different deployment keys and Worker or static targets.

For a permanent tenant branch that must not use `w7s.cloud`, use:

```json
{
  "name": "support-api",
  "routing": {
    "defaultDomain": false,
    "customDomainBranchMode": "direct"
  }
}
```

Use a branch-derived custom domain in that app's `CNAME`:

```text
{branch}.omattic.com/api
```

Deploy branch `demo` and confirm the response attaches `demo.omattic.com/api`, not the literal placeholder or another tenant's hostname.

When several apps attach sibling paths on the same tenant hostname, deploy them concurrently and verify every path remains reachable after the last workflow finishes. Inspect `custom_domain_route:v2:<hostname>:` records when a path unexpectedly falls through to the root app; the legacy `custom_domain_routes:v1:<hostname>` aggregate is not the concurrency source of truth.

For framework-generated multi-module Workers, retain the generated `wrangler.json` beside the entrypoint and set `no_bundle: true`. W7S will upload every JavaScript module under that native root, including modules reachable only through dynamic imports. Verify both a lightweight route such as `/health` and an SSR route after deployment.

## Email Binding Verification

Deploy a native backend with:

```json
{
  "bindings": {
    "email": ["EMAIL"]
  }
}
```

Confirm the uploaded Worker metadata includes:

```json
{ "type": "send_email", "name": "EMAIL" }
```

The Cloudflare account must already have Email Service sending enabled for the sender domain. W7S only uploads the Worker binding.

## Usage Limit Investigation

Since the usage-ledger migration, raw `usage_daily:v1:*` KV values contain legacy/provider totals only. Use the authenticated usage API for the combined total, including live SQLite deltas. The `USAGE_LEDGER` binding and `usage-ledger-v1` SQLite class migration are present in both canonical and generated deployment configurations. Missing the production binding would restore the expensive legacy writer and hide existing deltas from quota reads.

Ledger objects are sharded by environment and UTC date. An alarm expires their data after the configured usage retention period (14 days by default, bounded to 1-90 days), measured from the end of the event day. No per-event KV flush is required. The hourly collector continues its low-frequency KV writes for Cloudflare resource totals. Budget for Durable Object requests/storage/compute rather than assuming these operations are free.

Rollback must preserve ledger reads until all retained deltas have expired or been explicitly reconciled into the legacy baseline. Do not remove the binding or deploy pre-ledger code as a blind rollback. Never persist a combined API rollup back to KV: that would count deltas twice.

After deployment, verify `/health` metadata, the live binding, normal app requests and authenticated usage totals. Compare complete hourly/day KV write windows after the Inbox scan fix has settled. Logs can now expose `occurrences` and `lastTimestamp`; they are aggregate entries within one invocation, not missing warnings. The existing 100-record trace cap still applies.

If the hourly usage alert reports `KV PUT failed: 429 Too Many Requests`, retain the reported hour and failure details. The collector retries transient KV throttling after the one-write-per-key window, merges app rollups first, and serializes one aggregate rebuild per environment. Check the deployed release before manually rerunning or editing usage keys.

GitHub Actions deploys `wrangler.generated.jsonc`, not the canonical Wrangler file. Before deploying an operator exemption change, confirm both the workflow environment and `scripts/prepare-cloudflare-config.mjs` carry `W7S_LIMIT_EXEMPT_ORGS` into the generated `vars` object.

List current app suspension state:

```sh
npx wrangler kv key list --namespace-id "$USAGE_KV_NAMESPACE_ID" --prefix "app_limit_state:v1:production:ORG:REPO" --remote
```

Read daily usage:

```sh
npx wrangler kv key get "usage_daily:v1:YYYY-MM-DD:production:ORG:REPO" --namespace-id "$USAGE_KV_NAMESPACE_ID" --remote
```

Read deployment metadata:

```sh
npx wrangler kv key get "deployment:v1:production:ORG:REPO" --namespace-id "$USAGE_KV_NAMESPACE_ID" --remote
```

Check for repo-specific usage policy overrides:

```sh
npx wrangler kv key list --namespace-id "$USAGE_KV_NAMESPACE_ID" --prefix "usage_limit_policy:v1:repo:ORG:REPO" --remote
```

## Analytics Engine Investigation

Query `w7s_platform_events` for `runtime_request` rows by repository, environment, source, host, path, status, and user agent. For scanner incidents, group by minute and user agent first, then inspect top paths.

## Deploy Verification

After deployment, verify backend metadata with:

```sh
curl -fsS https://w7s.io/health
```

The response must expose `branch`, `commitHash`, and `deployedAt`.

Also verify an existing default deployment from both domain families during the compatibility period. The canonical URL is `https://<owner>.w7s.io/<repo>/`; the corresponding `w7s.cloud` URL must return the same deployment until legacy routing is retired.

## Deployment failure diagnostics

For an unexpected `POST /api/v1/deploy` 500, retain the `x-w7s-diagnostic-id` header or `details.diagnosticId` from the JSON response. Using a GitHub token authorized for the affected repository, read the retained record with:

```sh
curl "https://w7s.cloud/api/v1/deploy/failures/<diagnostic-id>" \
  -H "Authorization: Bearer $GITHUB_ACTIONS_OIDC_TOKEN"
```

The record names the failed sub-operation, includes safe deployment metadata and a bounded exception message, and expires after 30 days. Do not paste bearer tokens, archive contents, or application secret values into incident notes.

For shared Email Routing, point the routing rule at the W7S Core Worker. The default target is the `production` environment of `omattic/inbox-gateway`. Set `W7S_EMAIL_GATEWAY_ORG`, `W7S_EMAIL_GATEWAY_REPO`, `W7S_EMAIL_GATEWAY_APPLICATION`, or `W7S_EMAIL_GATEWAY_ENVIRONMENT` only when an alternate deployment is required.

W7S Core passes the single-use raw email stream to the gateway for workspace validation and signing. The gateway returns that signed stream, and Core resolves `https://<workspace>.omattic.com/api/email/inbound/raw` internally through the custom-domain route registry. Never make the gateway fetch that public hostname during the active email event.

## ISO Planning

The hosted W7S ISO readiness workspace is:

```sh
ls docs/iso
```

Start with:

```sh
sed -n '1,220p' docs/iso/execution-plan.md
```

For the first scoped inventory:

```sh
sed -n '1,260p' docs/iso/asset-and-data-inventory.md
```
