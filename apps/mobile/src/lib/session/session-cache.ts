import { z } from "zod";
import {
  SECURE_STORAGE_MAX_VALUE_BYTES,
  utf8ByteLength,
  type SecureStorageLike,
} from "../profiles/secure-storage";

export const storedSessionSchema = z.object({
  serverUrl: z.string().min(1),
  credential: z.string().min(1).optional(),
  authKind: z.enum(["session", "machine"]).optional(),
  authKey: z.string().min(1).optional(),
  session: z.object({
    cookie: z.object({
      domain: z.string().min(1),
      expiresAt: z.number().int().positive(),
      name: z.string().min(1),
      value: z.string().min(1),
    }),
  }),
});

export type StoredSession = z.infer<typeof storedSessionSchema>;

export interface SessionCacheLike {
  read(profileId: string): Promise<StoredSession | null>;
  write(profileId: string, stored: StoredSession): Promise<void>;
  clear(profileId: string): Promise<void>;
}

const SESSION_KEY_PREFIX = "omnyo.connectSession.";

export function createSessionCache(
  storage: SecureStorageLike,
): SessionCacheLike {
  const pending = new Map<string, Promise<unknown>>();

  function serialize<T>(profileId: string, work: () => Promise<T>): Promise<T> {
    const result = (pending.get(profileId) ?? Promise.resolve())
      .catch(() => undefined)
      .then(work);

    pending.set(profileId, result);
    void result
      .finally(() => {
        if (pending.get(profileId) === result) pending.delete(profileId);
      })
      .catch(() => undefined);

    return result;
  }

  function storageKey(profileId: string): string {
    return `${SESSION_KEY_PREFIX}${profileId}`;
  }

  function parse(raw: string): StoredSession {
    try {
      if (utf8ByteLength(raw) > SECURE_STORAGE_MAX_VALUE_BYTES)
        throw new Error();

      return storedSessionSchema.parse(JSON.parse(raw));
    } catch {
      throw new Error(
        "Saved session is invalid. Its stored copy was preserved.",
      );
    }
  }

  async function verifiedWrite(key: string, value: string): Promise<void> {
    await storage.setItem(key, value);

    if ((await storage.getItem(key)) !== value)
      throw new Error("Saved session copy could not be verified.");
  }

  return {
    read: (profileId) =>
      serialize(profileId, async () => {
        const raw = await storage.getItem(storageKey(profileId));

        return raw === null ? null : parse(raw);
      }),
    write: (profileId, value) =>
      serialize(profileId, async () => {
        const raw = JSON.stringify(value);
        parse(raw);
        await verifiedWrite(storageKey(profileId), raw);
      }),
    clear: (profileId) =>
      serialize(profileId, async () => {
        await storage.deleteItem(storageKey(profileId));
      }),
  };
}
