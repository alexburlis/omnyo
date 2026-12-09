import { z } from "zod";

export const NATIVE_READ_GRANT_LIFETIME_MS = 24 * 60 * 60 * 1000;

export const readGrantOperationSchema = z.enum(["get", "refresh", "clear"]);

export type ReadGrantOperation = z.infer<typeof readGrantOperationSchema>;

const id = z.string().min(1).max(256);

const ids = z
  .array(id)
  .max(32768)
  .refine((values) => new Set(values).size === values.length);

export const nativeReadGrantSchema = z
  .strictObject({
    serverOrigin: z.url().refine((value) => {
      const url = new URL(value);

      return (
        url.origin === value &&
        (url.protocol === "https:" ||
          (url.protocol === "http:" &&
            ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))
      );
    }),
    serverIdentity: z.string().min(1).max(4096),
    memberId: id,
    runtimeId: id,
    projectIds: ids,
    threadIds: ids,
    issuedAt: z.number().int().nonnegative(),
    expiresAt: z.number().int().positive(),
  })
  .refine(
    (value) =>
      value.expiresAt > value.issuedAt &&
      value.expiresAt - value.issuedAt <= NATIVE_READ_GRANT_LIFETIME_MS,
  );

export type NativeReadGrant = z.infer<typeof nativeReadGrantSchema>;

/** An open reader must discard everything it painted under a broader grant. */
export function nativeReadGrantNarrowsAccess(
  previous: NativeReadGrant,
  next: NativeReadGrant,
): boolean {
  if (
    previous.serverOrigin !== next.serverOrigin ||
    previous.serverIdentity !== next.serverIdentity ||
    previous.memberId !== next.memberId ||
    previous.runtimeId !== next.runtimeId
  )
    return true;
  const projects = new Set(next.projectIds);
  const threads = new Set(next.threadIds);

  return (
    previous.projectIds.some((id) => !projects.has(id)) ||
    previous.threadIds.some((id) => !threads.has(id))
  );
}

export function usableNativeReadGrant(
  value: unknown,
  now = Date.now(),
): NativeReadGrant | null {
  const grant = nativeReadGrantSchema.safeParse(value);

  return grant.success &&
    now >= grant.data.issuedAt &&
    now < grant.data.expiresAt
    ? grant.data
    : null;
}
