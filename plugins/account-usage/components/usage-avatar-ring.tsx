import type { Group, Snapshot } from "../contract.ts";
import { ARC_TONE, readGroup, remainingTone } from "./usage-rail.tsx";

const SIZE = 30;

const STROKE = 2;

const RADIUS = (SIZE - STROKE) / 2;

const CENTER = SIZE / 2;

export function avatarWeeklyUsageSummary(
  snapshot: Snapshot | null,
  now: number,
  providerFor: (providerId: string) => { id: string; displayName?: string },
): { percent: number; tone: keyof typeof ARC_TONE } | null {
  if (snapshot === null) return null;

  const counted = snapshot.groups.flatMap((group: Group) =>
    readGroup(
      group,
      providerFor(group.providerId).displayName ?? group.providerId,
      now,
    ).filter(({ reading }) => !reading.disabled && !reading.unknown),
  );

  if (counted.length === 0) return null;

  const total = counted.reduce(
    (sum, { bar }) => sum + (bar.remainingPercent ?? 0),
    0,
  );

  const percent = Math.max(
    0,
    Math.min(100, Math.round(total / counted.length)),
  );

  return { percent, tone: remainingTone(percent) };
}

export function UsageAvatarRing({
  snapshot,
  now,
  providerFor,
}: {
  snapshot: Snapshot | null;
  now: number;
  providerFor: (providerId: string) => { id: string; displayName?: string };
}) {
  const summary = avatarWeeklyUsageSummary(snapshot, now, providerFor);

  if (summary === null) return null;

  return (
    <svg
      aria-hidden={true}
      data-testid="account-usage-avatar-ring"
      data-usage-percent={String(summary.percent)}
      data-usage-tone={summary.tone}
      viewBox={`0 0 ${SIZE} ${SIZE}`}
      fill="none"
      className="pointer-events-none absolute -inset-0.5 size-[30px] -rotate-90 overflow-visible"
    >
      <circle
        cx={CENTER}
        cy={CENTER}
        r={RADIUS}
        strokeWidth={1}
        className="stroke-foreground/15"
      />
      {summary.percent > 0 ? (
        <circle
          cx={CENTER}
          cy={CENTER}
          r={RADIUS}
          strokeWidth={STROKE}
          strokeLinecap="round"
          pathLength={100}
          strokeDasharray={`${summary.percent} 100`}
          className={ARC_TONE[summary.tone]}
        />
      ) : null}
    </svg>
  );
}
