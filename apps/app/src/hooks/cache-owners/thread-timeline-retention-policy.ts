export const TIMELINE_CACHE_MAX_BYTES = 48 * 1024 * 1024;

export interface SelectTimelineCacheEvictionsOptions {
  maxBytes?: number;
  maxInactiveThreads?: number;
}

export function selectTimelineCacheEvictions(
  entries: ReadonlyMap<string, { bytes: number }>,
  retainedThreads: ReadonlySet<string> | undefined,
  isActive: (threadId: string) => boolean,
  options?: SelectTimelineCacheEvictionsOptions,
): string[] {
  const maxBytes = options?.maxBytes ?? TIMELINE_CACHE_MAX_BYTES;
  const maxInactiveThreads = options?.maxInactiveThreads;
  let bytes = 0;

  for (const entry of entries.values()) bytes += entry.bytes;

  const evictions: string[] = [];

  const exceedsByteCap = () => bytes > maxBytes;

  const exceedsCountCap = () =>
    maxInactiveThreads !== undefined &&
    entries.size - evictions.length > maxInactiveThreads;

  if (!exceedsByteCap() && !exceedsCountCap()) return evictions;

  const activeCache = new Map<string, boolean>();

  const checkActive = (threadId: string): boolean => {
    const cached = activeCache.get(threadId);

    if (cached !== undefined) return cached;
    const active = isActive(threadId);
    activeCache.set(threadId, active);

    return active;
  };

  let remainingInactive = 0;

  if (maxInactiveThreads !== undefined) {
    for (const threadId of entries.keys()) {
      if (!checkActive(threadId)) remainingInactive += 1;
    }
  }

  const stillOverLimit = () =>
    bytes > maxBytes ||
    (maxInactiveThreads !== undefined &&
      remainingInactive > maxInactiveThreads);

  if (!stillOverLimit()) return evictions;

  for (const retained of [false, true]) {
    for (const [threadId, entry] of entries) {
      if (
        (retainedThreads?.has(threadId) ?? false) !== retained ||
        checkActive(threadId)
      )
        continue;
      evictions.push(threadId);
      bytes -= entry.bytes;

      if (maxInactiveThreads !== undefined) remainingInactive -= 1;

      if (!stillOverLimit()) return evictions;
    }
  }

  return evictions;
}
