import {
  usableNativeReadGrant,
  NATIVE_READ_GRANT_LIFETIME_MS,
  type NativeReadGrant,
} from "@omnyo/domain/native-read-grant";

export const ENROLLED_READ_GRANT_MAX_AGE_MS = NATIVE_READ_GRANT_LIFETIME_MS;

export type EnrolledReadGrant = NativeReadGrant;

export function validateEnrolledReadGrant(
  value: unknown,
  enrollment: string | null,
  now = Date.now(),
): EnrolledReadGrant | null {
  const grant = usableNativeReadGrant(value, now);

  return grant &&
    enrollment !== null &&
    typeof window !== "undefined" &&
    grant.serverOrigin === window.location.origin &&
    JSON.stringify([grant.serverOrigin, grant.serverIdentity]) === enrollment
    ? grant
    : null;
}
