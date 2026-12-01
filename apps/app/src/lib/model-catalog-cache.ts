import { availableModelSchema } from "@omnyo/domain";
import { z } from "zod";
import { createLastKnownCache } from "@/lib/last-known-cache";

const cachedModelCatalogSchema = z.object({
  models: z.array(availableModelSchema),
  selectedOnlyModels: z.array(availableModelSchema),
});

const modelCatalogCache = createLastKnownCache({
  prefix: "omnyo.model-catalog",
  version: "1",
  schema: cachedModelCatalogSchema,
  maxEntries: 24,
  obsoletePrefixes: ["bb.model-catalog"],
});

export function modelCatalogCacheKey({
  environmentId,
  hostId,
  providerId,
  claudeProfileId,
}: {
  environmentId: string | null;
  hostId: string | null;
  providerId: string | null;
  claudeProfileId?: string;
}): string {
  return claudeProfileId === undefined
    ? modelCatalogCache.key(environmentId, hostId, providerId)
    : modelCatalogCache.key(environmentId, hostId, providerId, claudeProfileId);
}

export const readCachedModelCatalog = modelCatalogCache.read;

export const writeCachedModelCatalog = modelCatalogCache.write;

export const clearCachedModelCatalogs = modelCatalogCache.clear;
