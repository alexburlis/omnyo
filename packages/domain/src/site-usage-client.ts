export const siteUsageRoutes = [
  "home",
  "features",
  "feature",
  "guides",
  "guide",
  "compare",
  "marketplace",
  "listing",
  "workflows",
  "workflow",
  "privacy",
  "cookies",
  "terms",
  "imprint",
  "abuse",
  "plugin_guide",
  "docs",
  "other",
] as const;

export const siteUsageOperatingSystems = [
  "mac",
  "windows",
  "linux",
  "ios",
  "android",
] as const;

export const siteUsageResultBuckets = [
  "0",
  "1-5",
  "6-20",
  "21-100",
  "101+",
] as const;

export const siteUsageListingKinds = [
  "skill",
  "workflow",
  "connector",
] as const;

export type SiteUsageEvent =
  | {
      name: "route_view";
      route: (typeof siteUsageRoutes)[number];
    }
  | {
      name: "download_click";
      os: (typeof siteUsageOperatingSystems)[number];
    }
  | {
      name: "marketplace_results";
      count: (typeof siteUsageResultBuckets)[number];
    }
  | {
      name: "listing_open";
      kind: (typeof siteUsageListingKinds)[number];
    }
  | {
      name: "install_intent";
      kind: (typeof siteUsageListingKinds)[number];
    };

export interface SiteUsageRequest {
  event: SiteUsageEvent;
}

const ROUTE_SET: ReadonlySet<string> = new Set(siteUsageRoutes);

const OS_SET: ReadonlySet<string> = new Set(siteUsageOperatingSystems);

const RESULT_BUCKET_SET: ReadonlySet<string> = new Set(siteUsageResultBuckets);

const LISTING_KIND_SET: ReadonlySet<string> = new Set(siteUsageListingKinds);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(
  record: Record<string, unknown>,
  first: string,
  second: string,
): boolean {
  const keys = Object.keys(record);

  return keys.length === 2 && keys.includes(first) && keys.includes(second);
}

function inSet<T extends string>(
  value: unknown,
  set: ReadonlySet<string>,
): value is T {
  return typeof value === "string" && set.has(value);
}

/** Validate a public site-usage telemetry event without bundling Zod on client pages. */
export function parseSiteUsageEvent(value: unknown): SiteUsageEvent | null {
  if (!isPlainRecord(value) || typeof value.name !== "string") return null;

  switch (value.name) {
    case "route_view":
      return hasOnlyKeys(value, "name", "route") &&
        inSet<(typeof siteUsageRoutes)[number]>(value.route, ROUTE_SET)
        ? { name: "route_view", route: value.route }
        : null;
    case "download_click":
      return hasOnlyKeys(value, "name", "os") &&
        inSet<(typeof siteUsageOperatingSystems)[number]>(value.os, OS_SET)
        ? { name: "download_click", os: value.os }
        : null;
    case "marketplace_results":
      return hasOnlyKeys(value, "name", "count") &&
        inSet<(typeof siteUsageResultBuckets)[number]>(
          value.count,
          RESULT_BUCKET_SET,
        )
        ? { name: "marketplace_results", count: value.count }
        : null;
    case "listing_open":
      return hasOnlyKeys(value, "name", "kind") &&
        inSet<(typeof siteUsageListingKinds)[number]>(
          value.kind,
          LISTING_KIND_SET,
        )
        ? { name: "listing_open", kind: value.kind }
        : null;
    case "install_intent":
      return hasOnlyKeys(value, "name", "kind") &&
        inSet<(typeof siteUsageListingKinds)[number]>(
          value.kind,
          LISTING_KIND_SET,
        )
        ? { name: "install_intent", kind: value.kind }
        : null;
    default:
      return null;
  }
}

export const SITE_USAGE_DICTIONARY = [
  {
    name: "route_view",
    purpose: "Compare use of sections of the website.",
    fields: `route: ${siteUsageRoutes.join(", ")}`,
  },
  {
    name: "download_click",
    purpose:
      "Count clicks on an available app download; a click is not an installation.",
    fields: `os: ${siteUsageOperatingSystems.join(", ")}`,
  },
  {
    name: "marketplace_results",
    purpose:
      "See whether Marketplace searches and filters return useful numbers of results.",
    fields: `count: ${siteUsageResultBuckets.join(", ")}`,
  },
  {
    name: "listing_open",
    purpose: "Compare interest in the kinds of public Marketplace listings.",
    fields: `kind: ${siteUsageListingKinds.join(", ")}`,
  },
  {
    name: "install_intent",
    purpose:
      "Count clicks that open an install or its instructions; a click is not an installation.",
    fields: `kind: ${siteUsageListingKinds.join(", ")}`,
  },
] as const;
