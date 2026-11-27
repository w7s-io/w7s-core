import type { DeployArchive } from "./archive";
import { readTextFile } from "./archive";
import type { Env } from "../env";
import { normalizeSlug } from "../names";
import { getPlatformBaseDomains } from "../runtime/host";
import {
  loadCustomDomainMapping,
  loadCustomDomainRouteMapping,
  loadDeploymentRecord,
  wildcardHostnameFor,
  type DeploymentRecord
} from "../storage/deployments";

const CNAME_PATHS = [
  "CNAME",
  "frontend/CNAME",
  "frontend/dist/CNAME",
  "dist/client/CNAME",
  "dist/CNAME",
  "build/CNAME",
  "out/CNAME"
];
const DEFAULT_WORKER_NAME = "w7s-io";
const HOSTNAME_PATTERN =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])$/;
const TXT_TOKEN_PATTERN =
  /^[a-z0-9](?:[a-z0-9._-]{0,99})(?:\/[a-z0-9](?:[a-z0-9._-]{0,99}))?$/;

export type CustomDomainWarning = {
  hostname: string;
  pathPrefix?: string;
  domain: string;
  txtName: string;
  txtValue: string;
  provider?: "worker_route" | "cloudflare_for_saas";
  customHostnameId?: string;
  status?: string;
  sslStatus?: string;
  dnsTarget?: string;
  ownershipVerification?: Record<string, unknown>;
  ownershipVerificationHttp?: Record<string, unknown>;
  validationRecords?: Record<string, unknown>[];
  currentRepository?: string;
  frontDoorRepository?: string;
  message: string;
};

export type BlockedCustomDomain = {
  hostname: string;
  pathPrefix?: string;
  domain: string;
  reason: "txt_allowlist_mismatch" | "wildcard_claim_conflict";
  txtName: string;
  txtValue: string;
  currentRepository?: string;
  message: string;
};

export type CustomDomainPlan = {
  attached: AttachedCustomDomainRoute[];
  warnings: CustomDomainWarning[];
  blocked: BlockedCustomDomain[];
  provisioning: CustomDomainProvisioning[];
};

export type CustomDomainRoute = {
  hostname: string;
  pathPrefix: string;
};

export type AttachedCustomDomainRoute = CustomDomainRoute & {
  provider: "worker_route" | "cloudflare_for_saas";
  provisioning?: CustomDomainProvisioning;
};

export type CustomDomainProvisioning = {
  provider: "cloudflare_for_saas";
  hostname: string;
  pathPrefix?: string;
  id?: string;
  status?: string;
  sslStatus?: string;
  dnsTarget?: string;
  ownershipVerification?: Record<string, unknown>;
  ownershipVerificationHttp?: Record<string, unknown>;
  validationRecords?: Record<string, unknown>[];
};

export const customDomainRouteDisplay = (route: CustomDomainRoute) =>
  route.pathPrefix === "/" ? route.hostname : `${route.hostname}${route.pathPrefix}`;

const normalizePathPrefix = (value: string) => {
  const trimmed = value.trim();
  if (!trimmed || trimmed === "/") return "/";
  let pathname: string;
  try {
    pathname = new URL(`https://w7s.invalid${trimmed.startsWith("/") ? trimmed : `/${trimmed}`}`).pathname;
  } catch {
    throw new Error(`Invalid custom domain path in CNAME file: ${value}`);
  }
  const normalized = pathname.replace(/\/+$/g, "") || "/";
  if (
    normalized !== "/" &&
    (normalized.includes("//") || normalized.split("/").some((segment) => segment === "." || segment === ".."))
  ) {
    throw new Error(`Invalid custom domain path in CNAME file: ${value}`);
  }
  return normalized;
};

const normalizeCustomDomainRoute = (value: string): CustomDomainRoute | null => {
  let candidate = value.trim().toLowerCase();
  if (!candidate) return null;
  let hostname: string;
  let pathPrefix = "/";
  if (/^https?:\/\//i.test(candidate)) {
    const url = new URL(candidate);
    hostname = url.hostname;
    pathPrefix = normalizePathPrefix(url.pathname);
  } else {
    const slashIndex = candidate.indexOf("/");
    hostname = slashIndex === -1 ? candidate : candidate.slice(0, slashIndex);
    pathPrefix = slashIndex === -1 ? "/" : normalizePathPrefix(candidate.slice(slashIndex));
  }
  hostname = hostname.replace(/\.$/, "");
  const wildcard = hostname.startsWith("*.");
  if (!HOSTNAME_PATTERN.test(wildcard ? hostname.slice(2) : hostname) || hostname.length > 253) {
    throw new Error(`Invalid custom domain in CNAME file: ${value}`);
  }
  if (wildcard && pathPrefix !== "/") {
    throw new Error("Wildcard custom domains only support root mounts.");
  }
  return { hostname, pathPrefix };
};

export const readCustomDomains = (
  archive: DeployArchive,
  templateValues?: { branch?: string }
) => {
  const routes = new Map<string, CustomDomainRoute>();
  for (const path of CNAME_PATHS) {
    const text = readTextFile(archive, path);
    if (!text) continue;
    const lines = text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#"));
    for (const line of lines) {
      const expandedLine = templateValues?.branch
        ? line.replaceAll(/\{branch\}/gi, templateValues.branch)
        : line;
      const route = normalizeCustomDomainRoute(expandedLine);
      if (route) routes.set(customDomainRouteDisplay(route), route);
    }
  }
  return [...routes.values()];
};

export const branchCustomDomain = (route: CustomDomainRoute, branchPrefix: string) => {
  if (route.hostname.startsWith("*.")) {
    throw new Error("Wildcard custom domains require main or direct branch mode with an environment-specific domain.");
  }
  const prefix = branchPrefix.trim().toLowerCase();
  const labels = route.hostname.split(".");
  const firstLabel = labels[0];
  if (!prefix || !firstLabel) {
    throw new Error(`Invalid branch custom domain for ${customDomainRouteDisplay(route)}.`);
  }
  labels[0] = `${prefix}--${firstLabel}`;
  const candidate = labels.join(".");
  if (!HOSTNAME_PATTERN.test(candidate)) {
    throw new Error(`Invalid branch custom domain ${candidate} derived from CNAME file.`);
  }
  return {
    hostname: candidate,
    pathPrefix: route.pathPrefix
  };
};

const cfRequest = async (env: Env, method: string, path: string, body?: unknown) => {
  if (!env.CLOUDFLARE_API_TOKEN) {
    throw new Error("CLOUDFLARE_API_TOKEN is required to attach custom domains.");
  }
  const response = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    method,
    headers: {
      authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}`,
      ...(body ? { "content-type": "application/json" } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const text = await response.text();
  let parsed: { success?: boolean; result?: unknown; errors?: Array<{ message?: string }> } | null = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {}
  if (response.ok && parsed?.success !== false) return parsed?.result;
  const message =
    parsed?.errors?.map((entry) => entry?.message).filter(Boolean).join("; ") ||
    text ||
    `Cloudflare API request failed with ${response.status}`;
  const error = new Error(message);
  (error as Error & { status?: number }).status = response.status;
  throw error;
};

type Zone = {
  id?: string;
  name?: string;
};

type WorkerRoute = {
  id?: string;
  pattern?: string;
  script?: string | null;
  script_name?: string | null;
  scriptName?: string | null;
};

const findZoneForHostname = async (env: Env, hostname: string) => {
  const result = await cfRequest(env, "GET", "/zones?per_page=100");
  const zones = Array.isArray(result) ? (result as Zone[]) : [];
  const matches = zones
    .filter((zone) => zone.id && zone.name && (hostname === zone.name || hostname.endsWith(`.${zone.name}`)))
    .sort((a, b) => (b.name?.length ?? 0) - (a.name?.length ?? 0));
  const zone = matches[0];
  if (!zone?.id || !zone.name) {
    throw new Error(`Unable to find a Cloudflare zone for custom domain ${hostname}.`);
  }
  return { id: zone.id, name: zone.name };
};

const lookupZoneForHostname = async (env: Env, hostname: string) => {
  const result = await cfRequest(env, "GET", "/zones?per_page=100");
  const zones = Array.isArray(result) ? (result as Zone[]) : [];
  const matches = zones
    .filter((zone) => zone.id && zone.name && (hostname === zone.name || hostname.endsWith(`.${zone.name}`)))
    .sort((a, b) => (b.name?.length ?? 0) - (a.name?.length ?? 0));
  const zone = matches[0];
  return zone?.id && zone.name ? { id: zone.id, name: zone.name } : null;
};

const routeScriptName = (route: WorkerRoute) =>
  route.script || route.script_name || route.scriptName || null;

const verificationTxtName = (domain: string) => `_w7s.${domain}`;
const repoTxtValue = (orgSlug: string, repoSlug: string) => `${orgSlug}/${repoSlug}`;

const decodeDnsTxtData = (data: string) => {
  const chunks = [...data.matchAll(/"((?:\\.|[^"\\])*)"/g)].map((match) =>
    (match[1] ?? "").replace(/\\(\d{3}|.)/g, (_all, escaped: string) =>
      /^\d{3}$/.test(escaped) ? String.fromCharCode(Number(escaped)) : escaped
    )
  );
  return chunks.length > 0 ? chunks.join("") : data.trim();
};

const parseTxtAllowlist = (values: string[]) =>
  [
    ...new Set(
      values
        .flatMap((value) => decodeDnsTxtData(value).split(","))
        .map((token) => token.trim().toLowerCase())
        .filter((token) => TXT_TOKEN_PATTERN.test(token))
    )
  ];

type DnsJsonAnswer = {
  type?: number;
  data?: string;
};

const lookupTxtAllowlist = async (txtName: string) => {
  try {
    const url = `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(txtName)}&type=TXT`;
    const response = await fetch(url, {
      headers: {
        accept: "application/dns-json"
      }
    });
    if (!response.ok) return { hasTxt: false, allowlist: [] as string[] };
    const payload = await response.json() as { Answer?: DnsJsonAnswer[] };
    const values = (payload.Answer ?? [])
      .filter((answer) => answer.type === 16 && typeof answer.data === "string")
      .map((answer) => answer.data as string);
    return {
      hasTxt: values.length > 0,
      allowlist: parseTxtAllowlist(values)
    };
  } catch {
    return { hasTxt: false, allowlist: [] as string[] };
  }
};

const isAuthorizedByAllowlist = (params: {
  allowlist: string[];
  orgSlug: string;
  repoSlug: string;
}) => {
  const repoEntry = repoTxtValue(params.orgSlug, params.repoSlug);
  return params.allowlist.includes(params.orgSlug) || params.allowlist.includes(repoEntry);
};

const pathPrefixMatches = (allowedPrefix: string, requestedPrefix: string) =>
  allowedPrefix === requestedPrefix ||
  (allowedPrefix !== "/" && requestedPrefix.startsWith(`${allowedPrefix}/`));

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;

const stringValue = (value: unknown) => typeof value === "string" ? value : undefined;

const recordsValue = (value: unknown) =>
  Array.isArray(value)
    ? value.filter((entry): entry is Record<string, unknown> => Boolean(asRecord(entry)))
    : undefined;

const explicitSaasZoneId = (env: Env) => env.CLOUDFLARE_SAAS_ZONE_ID?.trim();

const saasCnameTarget = (env: Env) => env.CLOUDFLARE_SAAS_CNAME_TARGET?.trim();

const saasCustomOriginServer = (env: Env) => env.CLOUDFLARE_SAAS_CUSTOM_ORIGIN_SERVER?.trim();

const resolveSaasZoneId = async (env: Env) => {
  const explicit = explicitSaasZoneId(env);
  if (explicit) return explicit;
  const baseDomain = env.W7S_BASE_DOMAIN?.trim() || "w7s.io";
  return (await findZoneForHostname(env, baseDomain)).id;
};

const cloudflareForSaasEnabled = (env: Env) =>
  Boolean(explicitSaasZoneId(env) || env.W7S_BASE_DOMAIN?.trim() || "w7s.io");

const readCustomHostnameProvisioning = (
  env: Env,
  route: CustomDomainRoute,
  value: unknown
): CustomDomainProvisioning => {
  const record = asRecord(value) ?? {};
  const ssl = asRecord(record.ssl);
  return {
    provider: "cloudflare_for_saas",
    hostname: route.hostname,
    ...(route.pathPrefix !== "/" ? { pathPrefix: route.pathPrefix } : {}),
    ...(stringValue(record.id) ? { id: stringValue(record.id) } : {}),
    ...(stringValue(record.status) ? { status: stringValue(record.status) } : {}),
    ...(stringValue(ssl?.status) ? { sslStatus: stringValue(ssl?.status) } : {}),
    ...(saasCnameTarget(env) ? { dnsTarget: saasCnameTarget(env) } : {}),
    ...(asRecord(record.ownership_verification)
      ? { ownershipVerification: asRecord(record.ownership_verification)! }
      : {}),
    ...(asRecord(record.ownership_verification_http)
      ? { ownershipVerificationHttp: asRecord(record.ownership_verification_http)! }
      : {}),
    ...(recordsValue(ssl?.validation_records) ? { validationRecords: recordsValue(ssl?.validation_records) } : {})
  };
};

const listCustomHostname = async (env: Env, hostname: string) => {
  const zoneId = await resolveSaasZoneId(env);
  const result = await cfRequest(
    env,
    "GET",
    `/zones/${encodeURIComponent(zoneId)}/custom_hostnames?hostname=${encodeURIComponent(hostname)}&per_page=50`
  );
  const hostnames = Array.isArray(result) ? result : [];
  return hostnames.find((entry) => asRecord(entry)?.hostname === hostname) ?? null;
};

const provisionCloudflareForSaasHostname = async (params: {
  env: Env;
  route: CustomDomainRoute;
  orgSlug: string;
  repoSlug: string;
  repository?: string;
  environment?: string;
}) => {
  try {
    const zoneId = await resolveSaasZoneId(params.env);

    const existing = await listCustomHostname(params.env, params.route.hostname);
    if (existing) {
      const record = asRecord(existing);
      const ssl = asRecord(record?.ssl);
      const id = stringValue(record?.id);
      // Migrate unfinished W7S TXT issuance to CNAME-based HTTP validation.
      if (id && ssl?.method === "txt" && ssl.status !== "active") {
        const updated = await cfRequest(
          params.env,
          "PATCH",
          `/zones/${encodeURIComponent(zoneId)}/custom_hostnames/${encodeURIComponent(id)}`,
          { ssl: { method: "http", type: "dv" } }
        );
        return readCustomHostnameProvisioning(params.env, params.route, updated);
      }
      return readCustomHostnameProvisioning(params.env, params.route, existing);
    }

    const customOriginServer = saasCustomOriginServer(params.env);
    const created = await cfRequest(
      params.env,
      "POST",
      `/zones/${encodeURIComponent(zoneId)}/custom_hostnames`,
      {
        hostname: params.route.hostname,
        ssl: {
          method: "http",
          type: "dv"
        },
        ...(customOriginServer ? { custom_origin_server: customOriginServer } : {})
      }
    );
    const createdRecord = asRecord(created);
    const customHostnameId = stringValue(createdRecord?.id);
    if (!customHostnameId) {
      return readCustomHostnameProvisioning(params.env, params.route, created);
    }

    const refreshed = await cfRequest(
      params.env,
      "GET",
      `/zones/${encodeURIComponent(zoneId)}/custom_hostnames/${encodeURIComponent(customHostnameId)}`
    );
    return readCustomHostnameProvisioning(params.env, params.route, refreshed ?? created);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Unable to provision Cloudflare for SaaS custom hostname ${params.route.hostname}: ${message}`
    );
  }
};

const hasFrontDoorPathAuthorization = (
  record: DeploymentRecord | null,
  params: {
    hostname: string;
    pathPrefix: string;
    repository: string;
  }
) => {
  const authority = record?.routing?.customDomainAuthority;
  if (!authority) return false;
  const hostname = params.hostname.trim().toLowerCase();
  const repository = params.repository.trim().toLowerCase();
  return (
    authority.domains.map((domain) => domain.trim().toLowerCase()).includes(hostname) &&
    authority.allow.some(
      (entry) =>
        entry.repository.trim().toLowerCase() === repository &&
        pathPrefixMatches(entry.pathPrefix, params.pathPrefix)
    )
  );
};

const frontDoorDelegationWarning = async (params: {
  env: Env;
  hostname: string;
  pathPrefix: string;
  domain: string;
  txtName: string;
  txtValue: string;
  orgSlug: string;
  repoSlug: string;
}): Promise<CustomDomainWarning | null> => {
  if (params.pathPrefix === "/") return null;
  const rootMapping = await loadCustomDomainMapping(params.env, params.hostname);
  if (!rootMapping || rootMapping.repository === repoTxtValue(params.orgSlug, params.repoSlug)) return null;
  const rootRecord = await loadDeploymentRecord(
    params.env,
    rootMapping.environment,
    rootMapping.orgSlug,
    rootMapping.repoSlug
  );
  if (
    hasFrontDoorPathAuthorization(rootRecord, {
      hostname: params.hostname,
      pathPrefix: params.pathPrefix,
      repository: repoTxtValue(params.orgSlug, params.repoSlug)
    })
  ) {
    return null;
  }
  return {
    hostname: params.hostname,
    pathPrefix: params.pathPrefix,
    domain: params.domain,
    txtName: params.txtName,
    txtValue: params.txtValue,
    currentRepository: rootMapping.repository,
    frontDoorRepository: rootMapping.repository,
    message: `Path route ${params.hostname}${params.pathPrefix} is attached without an explicit front-door allowlist from ${rootMapping.repository}. Add routing.customDomainAuthority.allow in ${rootMapping.repository}'s w7s.json to make this delegation explicit.`
  };
};

export const planCustomDomainClaims = async (params: {
  env: Env;
  routes: CustomDomainRoute[];
  orgSlug: string;
  repoSlug: string;
  repository?: string;
  environment?: string;
}) => {
  const plan: CustomDomainPlan = {
    attached: [],
    warnings: [],
    blocked: [],
    provisioning: []
  };
  const orgSlug = normalizeSlug(params.orgSlug);
  const repoSlug = normalizeSlug(params.repoSlug);

  for (const route of params.routes) {
    const { hostname, pathPrefix } = route;
    const wildcard = hostname.startsWith("*.");
    const parentWildcard = wildcardHostnameFor(hostname);
    const wildcardClaim = parentWildcard
      ? await loadCustomDomainRouteMapping(params.env, parentWildcard, "/")
      : null;
    const platformDomains = getPlatformBaseDomains(params.env);
    if (wildcard && platformDomains.some((baseDomain) => hostname === `*.${baseDomain}` || hostname.endsWith(`.${baseDomain}`))) {
      throw new Error("Wildcard application domains cannot use the W7S platform domain.");
    }
    const zone = await lookupZoneForHostname(params.env, hostname);
    if (!zone) {
      if (wildcard || wildcardClaim) {
        throw new Error("Wildcard custom domains require a Cloudflare zone accessible to W7S; SaaS wildcard provisioning is not supported.");
      }
      if (!cloudflareForSaasEnabled(params.env)) {
        throw new Error(`Unable to find a Cloudflare zone for custom domain ${hostname}.`);
      }
      const provisioning = await provisionCloudflareForSaasHostname({
        env: params.env,
        route,
        orgSlug,
        repoSlug,
        repository: params.repository,
        environment: params.environment
      });
      plan.attached.push({
        ...route,
        provider: "cloudflare_for_saas",
        provisioning
      });
      plan.provisioning.push(provisioning);
      plan.warnings.push({
        hostname,
        ...(pathPrefix !== "/" ? { pathPrefix } : {}),
        domain: hostname,
        txtName: hostname,
        txtValue: saasCnameTarget(params.env) ?? "configured Cloudflare for SaaS CNAME target",
        provider: "cloudflare_for_saas",
        ...(provisioning.id ? { customHostnameId: provisioning.id } : {}),
        ...(provisioning.status ? { status: provisioning.status } : {}),
        ...(provisioning.sslStatus ? { sslStatus: provisioning.sslStatus } : {}),
        ...(provisioning.dnsTarget ? { dnsTarget: provisioning.dnsTarget } : {}),
        ...(provisioning.ownershipVerification
          ? { ownershipVerification: provisioning.ownershipVerification }
          : {}),
        ...(provisioning.ownershipVerificationHttp
          ? { ownershipVerificationHttp: provisioning.ownershipVerificationHttp }
          : {}),
        ...(provisioning.validationRecords ? { validationRecords: provisioning.validationRecords } : {}),
        message: `Cloudflare for SaaS custom hostname ${hostname} is provisioned. Point DNS to ${saasCnameTarget(params.env) ?? "the configured W7S SaaS CNAME target"} and complete Cloudflare certificate validation if it is still pending.`
      });
      continue;
    }
    const txtName = verificationTxtName(zone.name);
    const txtValue = repoTxtValue(orgSlug, repoSlug);
    const existing = await loadCustomDomainRouteMapping(params.env, hostname, pathPrefix);
    const sameRepo = existing?.orgSlug === orgSlug && existing.repoSlug === repoSlug;
    const txt = await lookupTxtAllowlist(txtName);
    // A broad claim must never use the legacy permissive no-TXT path.
    // Exact exceptions beneath it also require explicit domain authorization.
    if (wildcard || wildcardClaim) {
      const conflict = wildcard && existing && (
        !sameRepo || existing.environment !== (params.environment ?? "production")
      );
      if (conflict || !txt.hasTxt || !isAuthorizedByAllowlist({ allowlist: txt.allowlist, orgSlug, repoSlug })) {
        plan.blocked.push({
          hostname, domain: zone.name,
          reason: conflict ? "wildcard_claim_conflict" : "txt_allowlist_mismatch",
          txtName, txtValue,
          ...(existing?.repository ? { currentRepository: existing.repository } : {}),
          message: conflict
            ? `Wildcard ${hostname} is already attached to another application or environment; release that claim first.`
            : `Wildcard domains and their exact overrides require TXT ${txtName} authorizing ${txtValue}.`
        });
        continue;
      }
    }
    const frontDoorWarning = await frontDoorDelegationWarning({
      env: params.env,
      hostname,
      pathPrefix,
      domain: zone.name,
      txtName,
      txtValue,
      orgSlug,
      repoSlug
    });

    if (txt.hasTxt) {
      if (isAuthorizedByAllowlist({ allowlist: txt.allowlist, orgSlug, repoSlug })) {
        plan.attached.push({ ...route, provider: "worker_route" });
        if (frontDoorWarning) plan.warnings.push(frontDoorWarning);
        continue;
      }
      plan.blocked.push({
        hostname,
        ...(pathPrefix !== "/" ? { pathPrefix } : {}),
        domain: zone.name,
        reason: "txt_allowlist_mismatch",
        txtName,
        txtValue,
        ...(existing?.repository ? { currentRepository: existing.repository } : {}),
        message: `TXT ${txtName} does not authorize ${txtValue}.`
      });
      continue;
    }

    plan.attached.push({ ...route, provider: "worker_route" });
    if (frontDoorWarning) plan.warnings.push(frontDoorWarning);
    plan.warnings.push({
      hostname,
      ...(pathPrefix !== "/" ? { pathPrefix } : {}),
      domain: zone.name,
      txtName,
      txtValue,
      ...(existing && !sameRepo ? { currentRepository: existing.repository } : {}),
      message:
        existing && !sameRepo
          ? `${hostname} replaced the unverified custom-domain claim by ${existing.repository}. Add TXT ${txtName}=${txtValue} to restrict future claims for this domain.`
          : `Add TXT ${txtName}=${txtValue} to restrict future claims for this domain.`
    });
  }

  return plan;
};

const customDomainRoutePattern = (route: CustomDomainRoute) =>
  route.pathPrefix === "/" ? `${route.hostname}/*` : `${route.hostname}${route.pathPrefix}*`;

export const attachCustomDomainRoutes = async (env: Env, routesToAttach: CustomDomainRoute[]) => {
  const workerName = env.W7S_WORKER_NAME?.trim() || DEFAULT_WORKER_NAME;
  const attached: Array<{ hostname: string; pattern: string; zoneId: string; zoneName: string }> = [];

  for (const route of routesToAttach) {
    const zone = await findZoneForHostname(env, route.hostname);
    const pattern = customDomainRoutePattern(route);
    const routesResult = await cfRequest(
      env,
      "GET",
      `/zones/${encodeURIComponent(zone.id)}/workers/routes?per_page=100`
    );
    const routes = Array.isArray(routesResult) ? (routesResult as WorkerRoute[]) : [];
    const existing = routes.find((route) => route.pattern === pattern);
    const existingScript = existing ? routeScriptName(existing) : null;

    if (existing?.id && existingScript && existingScript !== workerName) {
      await cfRequest(
        env,
        "DELETE",
        `/zones/${encodeURIComponent(zone.id)}/workers/routes/${encodeURIComponent(existing.id)}`
      );
    }

    if (!existing || existingScript !== workerName) {
      await cfRequest(
        env,
        "POST",
        `/zones/${encodeURIComponent(zone.id)}/workers/routes`,
        {
          pattern,
          script: workerName
        }
      );
    }

    attached.push({
      hostname: route.hostname,
      pattern,
      zoneId: zone.id,
      zoneName: zone.name
    });
  }

  return attached;
};
