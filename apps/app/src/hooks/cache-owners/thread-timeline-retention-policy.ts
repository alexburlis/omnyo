export const TIMELINE_CACHE_MAX_BYTES = 96 * 1024 * 1024;

export function selectTimelineCacheEvictions(
  entries: ReadonlyMap<string, { bytes: number }>,
  retainedThreads: ReadonlySet<string> | undefined,
  isActive: (threadId: string) => boolean,
): string[] {
  let bytes = 0;

  for (const entry of entries.values()) bytes += entry.bytes;

  const evictions: string[] = [];

  if (bytes <= TIMELINE_CACHE_MAX_BYTES) return evictions;

  for (const retained of [false, true]) {
    for (const [threadId, entry] of entries) {
      if (
        (retainedThreads?.has(threadId) ?? false) !== retained ||
        isActive(threadId)
      )
        continue;
      evictions.push(threadId);
      bytes -= entry.bytes;

      if (bytes <= TIMELINE_CACHE_MAX_BYTES) return evictions;
    }
  }

  return evictions;
}
