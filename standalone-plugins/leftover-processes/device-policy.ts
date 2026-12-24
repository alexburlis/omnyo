export interface DeviceFacts {
  idleSince: number | null;
  lastCheck: number | null;
  hold: string | null;
  grace: number;
  minGraceMs?: number;
}

export const DEFAULT_DEVICE_MIN_GRACE_MS = 300_000;

export const CRITICAL_DEVICE_MIN_GRACE_MS = 180_000;

export function decideDevice(
  { idleSince, lastCheck, hold, grace, minGraceMs = DEFAULT_DEVICE_MIN_GRACE_MS }: DeviceFacts,
  now: number,
) {
  if (hold !== null) return { idleSince: null, eligible: false, reason: hold, nextStopAt: null };

  const continuous =
    lastCheck !== null &&
    now >= lastCheck &&
    now - lastCheck <= 420000 &&
    idleSince !== null &&
    idleSince <= lastCheck;

  const since = continuous ? idleSince : now;
  const nextStopAt = since + Math.max(minGraceMs, grace);
  const eligible = continuous && now >= nextStopAt;

  return { idleSince: since, eligible, reason: eligible ? "eligible" : "idle-grace", nextStopAt };
}
