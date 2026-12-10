import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  nativeReadGrantNarrowsAccess,
  usableNativeReadGrant,
  type NativeReadGrant,
} from "@omnyo/domain/native-read-grant";
import type { NativeReadGrantResult } from "@omnyo/server-contract/native-read-grant";
import type { ConnectCredentialEncryption } from "./connect-credential-cache.js";

export function createDesktopReadGrant(args: {
  userDataPath: string;
  encryption: ConnectCredentialEncryption;
  canProtect: () => boolean;
  now?: () => number;
  onRevoked?: () => void;
  onNarrowed?: () => void;
}) {
  const path = join(args.userDataPath, "chat-read-grant.bin");
  const now = args.now ?? Date.now;
  let generation = 0;
  let tail = Promise.resolve();

  let pending: {
    binding: string;
    promise: Promise<NativeReadGrant | null>;
  } | null = null;

  function serialize<T>(work: () => Promise<T>): Promise<T> {
    const next = tail.then(work);
    tail = next.then(
      () => undefined,
      () => undefined,
    );

    return next;
  }

  function clear(): Promise<void> {
    generation++;
    pending = null;

    return serialize(() => rm(path, { force: true }));
  }

  function get(binding: string): Promise<NativeReadGrant | null> {
    const started = generation;

    return serialize(async () => {
      if (!args.canProtect() || started !== generation) return null;
      let encrypted: Buffer;

      try {
        encrypted = await readFile(path);
      } catch (error) {
        if (
          error instanceof Error &&
          "code" in error &&
          error.code === "ENOENT"
        )
          return null;
        throw error;
      }

      const record: unknown = JSON.parse(
        args.encryption.decryptString(encrypted),
      );

      if (
        typeof record !== "object" ||
        record === null ||
        Reflect.get(record, "binding") !== binding
      )
        return null;
      const grant = usableNativeReadGrant(Reflect.get(record, "grant"), now());

      if (grant === null) await rm(path, { force: true });

      return started === generation ? grant : null;
    });
  }

  function refresh(
    binding: string,
    issue: () => Promise<NativeReadGrantResult>,
  ): Promise<NativeReadGrant | null> {
    if (pending?.binding === binding) return pending.promise;

    if (pending !== null) generation++;
    const started = generation;

    const promise = (async () => {
      if (!args.canProtect()) return null;
      const result = await issue();

      if (started !== generation) return null;

      if (result.kind === "unavailable") return get(binding);

      if (result.kind === "revoked") {
        const removed = clear();
        args.onRevoked?.();
        await removed;

        return null;
      }

      const previous = await get(binding);

      return serialize(async () => {
        if (started !== generation) return null;
        const grant = usableNativeReadGrant(result.grant, now());

        if (!grant) return null;
        const temp = path + "." + randomUUID() + ".tmp";

        try {
          const encrypted = args.encryption.encryptString(
            JSON.stringify({ binding, grant }),
          );

          await writeFile(temp, encrypted, { mode: 0o600, flag: "wx" });

          if (started !== generation) return null;
          await rename(temp, path);

          if (
            started === generation &&
            previous &&
            nativeReadGrantNarrowsAccess(previous, grant)
          )
            args.onNarrowed?.();

          return started === generation ? grant : null;
        } finally {
          await rm(temp, { force: true });
        }
      });
    })().finally(() => {
      if (pending?.promise === promise) pending = null;
    });

    pending = { binding, promise };

    return promise;
  }

  return { get, clear, refresh };
}
