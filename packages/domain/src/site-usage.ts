import { z } from "zod/mini";

import {
  SITE_USAGE_DICTIONARY,
  siteUsageListingKinds,
  siteUsageOperatingSystems,
  siteUsageResultBuckets,
  siteUsageRoutes,
} from "./site-usage-client.js";

export {
  SITE_USAGE_DICTIONARY,
  siteUsageListingKinds,
  siteUsageOperatingSystems,
  siteUsageResultBuckets,
  siteUsageRoutes,
};

export const siteUsageEventSchema = z.discriminatedUnion("name", [
  z.strictObject({
    name: z.literal("route_view"),
    route: z.enum(siteUsageRoutes),
  }),
  z.strictObject({
    name: z.literal("download_click"),
    os: z.enum(siteUsageOperatingSystems),
  }),
  z.strictObject({
    name: z.literal("marketplace_results"),
    count: z.enum(siteUsageResultBuckets),
  }),
  z.strictObject({
    name: z.literal("listing_open"),
    kind: z.enum(siteUsageListingKinds),
  }),
  z.strictObject({
    name: z.literal("install_intent"),
    kind: z.enum(siteUsageListingKinds),
  }),
]);

export const siteUsageRequestSchema = z.strictObject({
  event: siteUsageEventSchema,
});

export type SiteUsageEvent = z.infer<typeof siteUsageEventSchema>;

export type SiteUsageRequest = z.infer<typeof siteUsageRequestSchema>;
