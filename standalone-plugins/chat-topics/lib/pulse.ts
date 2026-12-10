import { INBOX_SECTION_KEYS, type InboxSectionKey } from "./inbox-order.ts";

export const PULSE_KEYS = ["need", "run", "done", "wait"] as const;

export type PulseKey = (typeof PULSE_KEYS)[number];

export type PulseCounts = Readonly<Record<InboxSectionKey, number>>;

export interface PulseCell {
  key: PulseKey;
  label: string;
  count: number;
  failedCount: number;
  share: number;
}

const PULSE_LABEL: Readonly<Record<PulseKey, string>> = {
  need: "Needs you",
  run: "Running",
  done: "Finished",
  wait: "Waiting",
};

const PULSE_SECTIONS: Readonly<Record<PulseKey, readonly InboxSectionKey[]>> = {
  need: ["need", "failed"],
  run: ["run"],
  done: ["finished", "ready"],
  wait: ["waiting"],
};

const MIN_SHARE = 0.06;

function pulseCount(counts: PulseCounts, key: PulseKey): number {
  let total = 0;

  for (const section of PULSE_SECTIONS[key]) total += counts[section];

  return total;
}

export function pulseCells(counts: PulseCounts): PulseCell[] {
  const totals = PULSE_KEYS.map((key) => pulseCount(counts, key));
  const sum = totals.reduce((total, count) => total + count, 0);
  const raw = totals.map((count) => (count === 0 ? 0 : Math.max(MIN_SHARE, count / sum)));
  const scale = raw.reduce((total, share) => total + share, 0);

  return PULSE_KEYS.map((key, index) => ({
    key,
    label: PULSE_LABEL[key],
    count: totals[index] ?? 0,
    failedCount: key === "need" ? counts.failed : 0,
    share: scale === 0 ? 0 : (raw[index] ?? 0) / scale,
  }));
}

export function pulseShows(filter: PulseKey | null, section: InboxSectionKey): boolean {
  return filter === null || PULSE_SECTIONS[filter].includes(section);
}

export function pulseSections(
  filter: PulseKey | null,
  shown: readonly InboxSectionKey[],
): InboxSectionKey[] {
  if (filter === null) return [...shown];

  const wanted = PULSE_SECTIONS[filter];
  const ordered = shown.filter((section) => wanted.includes(section));

  for (const section of INBOX_SECTION_KEYS)
    if (wanted.includes(section) && !ordered.includes(section)) ordered.push(section);

  return ordered;
}

export function pulseFilter(filter: PulseKey | null, cells: readonly PulseCell[]): PulseKey | null {
  if (filter === null) return null;

  return cells.some((cell) => cell.key === filter && cell.count > 0) ? filter : null;
}

export function pulseSummary(cells: readonly PulseCell[]): string {
  return cells.map((cell) => `${cell.count} ${cell.label.toLowerCase()}`).join(", ");
}
