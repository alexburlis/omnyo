export interface DeviceFacts {
  idleSince: number | null;
  lastCheck: number | null;
  hold: string | null;
  grace: number;
}

export function decideDevice({ idleSince, lastCheck, hold, grace }: DeviceFacts, now: number) {
  if (hold !== null) return { idleSince: null, eligible: false, reason: hold, nextStopAt: null };

  const continuous =
    lastCheck !== null &&
    now >= lastCheck &&
    now - lastCheck <= 420000 &&
    idleSince !== null &&
    idleSince <= lastCheck;

  const since = continuous ? idleSince : now;
  const nextStopAt = since + Math.max(1800000, grace);
  const eligible = continuous && now >= nextStopAt;

  return { idleSince: since, eligible, reason: eligible ? "eligible" : "idle-grace", nextStopAt };
}
