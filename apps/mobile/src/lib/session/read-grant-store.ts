import { z } from "zod";
import {
  usableNativeReadGrant,
  type NativeReadGrant,
} from "@omnyo/client-core/mobile-bridge";
import type { SecureStorageLike } from "../profiles/secure-storage";

const CHUNK_SIZE = 300;

const MAX_CHUNKS = 256;

const bindingSchema = z.strictObject({
  fingerprint: z.string(),
  generation: z.enum(["a", "b"]),
  chunks: z.number().int().min(1).max(MAX_CHUNKS),
});

const IO_WINDOW = 4;

async function bounded<T>(
  count: number,
  work: (index: number) => Promise<T>,
): Promise<T[]> {
  const values: T[] = [];

  for (let start = 0; start < count; start += IO_WINDOW) {
    const results = await Promise.allSettled(
      Array.from({ length: Math.min(IO_WINDOW, count - start) }, (_, offset) =>
        work(start + offset),
      ),
    );

    for (const result of results) {
      if (result.status === "rejected") throw result.reason;
      values.push(result.value);
    }
  }

  return values;
}

export function createReadGrantStore(storage: SecureStorageLike) {
  const pending = new Map<string, Promise<unknown>>();
  const key = (id: string) => `omnyo.readGrant.${id}`;

  const chunk = (
    id: string,
    value: z.infer<typeof bindingSchema>,
    index: number,
  ) => `${key(id)}.${value.generation}.${index}`;

  const parse = (raw: string | null) => {
    if (raw === null) return null;

    try {
      return bindingSchema.parse(JSON.parse(raw));
    } catch {
      return null;
    }
  };

  function serialized<T>(id: string, work: () => Promise<T>): Promise<T> {
    const result = (pending.get(id) ?? Promise.resolve())
      .catch(() => undefined)
      .then(work);

    pending.set(id, result);
    void result
      .finally(() => {
        if (pending.get(id) === result) pending.delete(id);
      })
      .catch(() => undefined);

    return result;
  }

  async function removeChunks(
    id: string,
    binding: z.infer<typeof bindingSchema> | null,
  ) {
    if (binding)
      await bounded(binding.chunks, (i) =>
        storage.deleteItem(chunk(id, binding, i)),
      );
  }

  return {
    read: (id: string, fingerprint: string, now: number) =>
      serialized(id, async () => {
        const binding = parse(await storage.getItem(key(id)));

        if (!binding || binding.fingerprint !== fingerprint) return null;

        const parts = await bounded(binding.chunks, (i) =>
          storage.getItem(chunk(id, binding, i)),
        );

        if (parts.some((part) => part === null)) return null;
        const raw = parts.join("");

        try {
          return usableNativeReadGrant(JSON.parse(raw), now);
        } catch {
          return null;
        }
      }),
    write: (
      id: string,
      fingerprint: string,
      grant: NativeReadGrant,
      canCommit: () => boolean = () => true,
    ) =>
      serialized(id, async () => {
        const raw = JSON.stringify(grant);
        const codepoints = Array.from(raw);
        const count = Math.ceil(codepoints.length / CHUNK_SIZE);

        if (count > MAX_CHUNKS)
          throw new Error("Native read grant exceeds protected storage limit");
        const previous = parse(await storage.getItem(key(id)));

        const binding = bindingSchema.parse({
          fingerprint,
          generation: previous?.generation === "a" ? "b" : "a",
          chunks: count,
        });

        try {
          await bounded(count, async (i) => {
            const part = codepoints
              .slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE)
              .join("");

            await storage.setItem(chunk(id, binding, i), part);

            if ((await storage.getItem(chunk(id, binding, i))) !== part)
              throw new Error("Native read grant write verification failed");
          });

          if (!canCommit()) {
            await removeChunks(id, binding);

            return;
          }

          await storage.setItem(key(id), JSON.stringify(binding));
        } catch (error) {
          await removeChunks(id, binding);
          throw error;
        }

        await removeChunks(id, previous);
      }),
    clear: (id: string) =>
      serialized(id, async () => {
        await storage.deleteItem(key(id));
        await bounded(MAX_CHUNKS * 2, (index) =>
          storage.deleteItem(
            `${key(id)}.${index < MAX_CHUNKS ? "a" : "b"}.${index % MAX_CHUNKS}`,
          ),
        );
      }),
  };
}
