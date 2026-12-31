import type { PluginApi } from "@omnyo/plugin-sdk";
import { z } from "zod";
import { fileKeySchema, snapshotSchema } from "./contract.js";

const PREFIX = "retry:";

export const RETENTION_MS = 24 * 60 * 60 * 1000;

const retrySchema = z.object({
  snapshotId: fileKeySchema,
  source: z.string(),
  target: z.string(),
  scope: z.string(),
  expiresAt: z.number(),
  snapshot: snapshotSchema,
});

export type Retry = z.infer<typeof retrySchema>;

export function refreshMessage(threadId: string) {
  return `To capture the latest files, run omnyo temporary-copy refresh ${threadId} and then Continue.`;
}

/** Store only provenance and integrity metadata here. Keep the actual bytes
 * on the two authorized machines, including any incomplete target prefix. */
export async function retryCache(
  api: PluginApi,
  removeFiles: (hosts: string[], id: string) => Promise<void>,
) {
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const busy = new Set<string>();
  const kv = api.storage.kv;

  async function read(id: string) {
    const value = await kv.get<unknown>(PREFIX + id);

    if (value === undefined || value === null) return null;

    if (value === "expired") return value;

    return retrySchema.parse(value);
  }

  function disarm(id: string) {
    clearTimeout(timers.get(id));
    timers.delete(id);
  }

  async function clear(id: string, expire = false) {
    const entry = await read(id);

    if (!entry) return;
    disarm(id);

    // SAFETY: Keep a marker so an automatic retry cannot silently include new edits.
    if (expire) await kv.set(PREFIX + id, "expired");
    else await kv.delete(PREFIX + id);

    if (entry !== "expired")
      await removeFiles([entry.source, entry.target], entry.snapshotId);
  }

  function arm(id: string, entry: Retry) {
    disarm(id);

    const timer = setTimeout(
      () => {
        timers.delete(id);

        if (!busy.has(id))
          void discard(id, true).catch((error) => api.log.warn(String(error)));
      },
      Math.max(0, entry.expiresAt - Date.now()),
    );

    timer.unref?.();
    timers.set(id, timer);
  }

  async function discard(id: string, expire = false) {
    if (busy.has(id)) return false;
    busy.add(id);

    try {
      await clear(id, expire);

      return true;
    } finally {
      busy.delete(id);
    }
  }

  async function begin(id: string, scope: string) {
    if (busy.has(id))
      throw new Error("This workspace is already being copied.");
    busy.add(id);

    try {
      const entry = await read(id);

      if (entry === "expired" || (entry && entry.expiresAt <= Date.now())) {
        if (entry !== "expired") await clear(id, true);
        throw new Error("The retry snapshot expired. " + refreshMessage(id));
      }

      if (entry && entry.scope !== scope)
        throw new Error(
          "The copy destination or inputs changed. " + refreshMessage(id),
        );

      return entry;
    } catch (error) {
      busy.delete(id);
      throw error;
    }
  }

  async function finish(id: string, keep: boolean) {
    try {
      if (!keep) await clear(id);
      else {
        const entry = await read(id);

        if (entry && entry !== "expired") arm(id, entry);
      }
    } finally {
      busy.delete(id);
    }
  }

  async function evictOldest(hostId: string) {
    const entries: { id: string; expiresAt: number }[] = [];

    for (const key of await kv.list(PREFIX)) {
      const id = key.slice(PREFIX.length);

      if (busy.has(id)) continue;
      const entry = await read(id);

      if (
        entry &&
        entry !== "expired" &&
        (entry.source === hostId || entry.target === hostId)
      )
        entries.push({ id, expiresAt: entry.expiresAt });
    }

    for (const item of entries.sort((a, b) => a.expiresAt - b.expiresAt)) {
      if (await discard(item.id, true)) return true;
    }

    return false;
  }

  api.onDispose(() => {
    for (const id of timers.keys()) disarm(id);
  });

  for (const key of await kv.list(PREFIX)) {
    const id = key.slice(PREFIX.length);
    const entry = await read(id);

    if (entry && entry !== "expired") arm(id, entry);
  }

  for (const name of [
    "thread.deleted",
    "thread.archived",
    "thread.active",
    "thread.idle",
  ] as const)
    api.events.on(name, async ({ thread }) => {
      await discard(thread.id);
    });

  return {
    begin,
    finish,
    discard,
    evictOldest,
    save: (id: string, entry: Retry) =>
      kv.set(PREFIX + id, retrySchema.parse(entry)),
  };
}
