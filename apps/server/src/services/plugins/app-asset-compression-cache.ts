const PLUGIN_APP_ASSET_CACHE_CAPACITY = 256;

const PLUGIN_APP_ASSET_CACHE_MAX_BYTES = 16 * 1024 * 1024;

interface CachedAppAssetVariant {
  bytes: number;
  promise: Promise<Buffer>;
}

interface CachedAppAssetEncodings {
  hash: string;
  variants: Map<string, CachedAppAssetVariant>;
}

export interface AppAssetCompressionCache {
  getCached(args: {
    assetKey: string;
    encoding: string;
    hash: string;
  }): Promise<Buffer> | undefined;
  getOrCreate(args: {
    assetKey: string;
    compress: () => Promise<Buffer>;
    encoding: string;
    hash: string;
  }): Promise<Buffer>;
}

export function createPluginAppAssetCompressionCache(): AppAssetCompressionCache {
  return createAppAssetCompressionCache(
    PLUGIN_APP_ASSET_CACHE_CAPACITY,
    PLUGIN_APP_ASSET_CACHE_MAX_BYTES,
  );
}

export function createAppAssetCompressionCache(
  maxEntries: number,
  maxBytes = PLUGIN_APP_ASSET_CACHE_MAX_BYTES,
): AppAssetCompressionCache {
  const entries = new Map<string, CachedAppAssetEncodings>();
  let totalBytes = 0;

  const entryBytes = (entry: CachedAppAssetEncodings): number => {
    let sum = 0;

    for (const variant of entry.variants.values()) {
      sum += variant.bytes;
    }

    return sum;
  };

  const deleteEntry = (assetKey: string, entry: CachedAppAssetEncodings) => {
    if (entries.delete(assetKey)) {
      totalBytes = Math.max(0, totalBytes - entryBytes(entry));
    }
  };

  const evict = () => {
    while (entries.size > maxEntries || totalBytes > maxBytes) {
      const oldest = entries.entries().next().value;

      if (oldest === undefined) {
        break;
      }

      deleteEntry(oldest[0], oldest[1]);
    }
  };

  return {
    getCached(args) {
      const entry = entries.get(args.assetKey);

      if (entry === undefined || entry.hash !== args.hash) {
        return undefined;
      }

      const cached = entry.variants.get(args.encoding);

      if (cached !== undefined) {
        entries.delete(args.assetKey);
        entries.set(args.assetKey, entry);
      }

      return cached?.promise;
    },
    getOrCreate(args) {
      let entry = entries.get(args.assetKey);

      if (entry === undefined || entry.hash !== args.hash) {
        if (entry !== undefined) {
          deleteEntry(args.assetKey, entry);
        }

        entry = { hash: args.hash, variants: new Map() };
        entries.set(args.assetKey, entry);
      } else {
        entries.delete(args.assetKey);
        entries.set(args.assetKey, entry);
      }

      const cached = entry.variants.get(args.encoding);

      if (cached !== undefined) {
        return cached.promise;
      }

      const variant: CachedAppAssetVariant = {
        bytes: 0,
        promise: Promise.resolve(Buffer.alloc(0)),
      };

      const targetEntry = entry;
      variant.promise = args.compress().then(
        (buffer) => {
          const current = entries.get(args.assetKey);

          if (
            current === targetEntry &&
            targetEntry.variants.get(args.encoding) === variant
          ) {
            variant.bytes = buffer.byteLength;
            totalBytes += buffer.byteLength;
            evict();
          }

          return buffer;
        },
        (error: unknown) => {
          if (targetEntry.variants.get(args.encoding) === variant) {
            targetEntry.variants.delete(args.encoding);
            totalBytes = Math.max(0, totalBytes - variant.bytes);
            variant.bytes = 0;
          }

          throw error;
        },
      );
      entry.variants.set(args.encoding, variant);
      evict();

      return variant.promise;
    },
  };
}
