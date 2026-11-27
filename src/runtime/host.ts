import { normalizeEnvironmentSlug, normalizeSlug } from "../names";

const DEFAULT_BASE_DOMAIN = "w7s.io";
const RESERVED_ORG_LABELS = new Set(["www", "api", "app"]);

export type RuntimeHost = {
  orgSlug: string;
  environments: string[];
};

export const cleanHost = (value: string) => value.trim().toLowerCase().replace(/:\d+$/, "");

export const getBaseDomain = (env: { W7S_BASE_DOMAIN?: string }) =>
  cleanHost(env.W7S_BASE_DOMAIN || DEFAULT_BASE_DOMAIN);

export const getLegacyBaseDomains = (env: { W7S_BASE_DOMAIN?: string; W7S_LEGACY_BASE_DOMAINS?: string }) => {
  const canonical = getBaseDomain(env);
  return [...new Set(
    (env.W7S_LEGACY_BASE_DOMAINS ?? "")
      .split(",")
      .map(cleanHost)
      .filter((domain) => domain.length > 0 && domain !== canonical)
  )];
};

export const getPlatformBaseDomains = (env: { W7S_BASE_DOMAIN?: string; W7S_LEGACY_BASE_DOMAINS?: string }) =>
  [getBaseDomain(env), ...getLegacyBaseDomains(env)];

export const getBaseDomainForHost = (
  host: string,
  env: { W7S_BASE_DOMAIN?: string; W7S_LEGACY_BASE_DOMAINS?: string }
) => getPlatformBaseDomains(env).find((domain) => host === domain || host.endsWith(`.${domain}`)) ?? null;

export const resolveRuntimeHost = (
  request: Request,
  env: { W7S_BASE_DOMAIN?: string; W7S_LEGACY_BASE_DOMAINS?: string }
): RuntimeHost | null => {
  const url = new URL(request.url);
  const host = cleanHost(request.headers.get("host") || url.host);
  const baseDomain = getBaseDomainForHost(host, env);
  if (!baseDomain || !host.endsWith(`.${baseDomain}`)) return null;
  const label = host.slice(0, -1 * (`.${baseDomain}`).length);
  if (!label || RESERVED_ORG_LABELS.has(label)) return null;

  const branchSeparator = label.lastIndexOf("--");
  if (branchSeparator > 0) {
    const environment = normalizeEnvironmentSlug(label.slice(0, branchSeparator));
    const orgSlug = normalizeSlug(label.slice(branchSeparator + 2));
    if (!environment || !orgSlug || RESERVED_ORG_LABELS.has(orgSlug)) return null;
    return {
      orgSlug,
      environments: [environment, "production"]
    };
  }

  const environmentPrefixes = ["dev", "staging", "preview"];
  for (const prefix of environmentPrefixes) {
    const marker = `${prefix}-`;
    if (label.startsWith(marker)) {
      const orgSlug = normalizeSlug(label.slice(marker.length));
      if (!orgSlug) return null;
      return {
        orgSlug,
        environments: [prefix, "production"]
      };
    }
  }

  const orgSlug = normalizeSlug(label);
  if (!orgSlug) return null;
  return {
    orgSlug,
    environments: ["production"]
  };
};
