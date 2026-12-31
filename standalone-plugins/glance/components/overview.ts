/**
 * Normalizes overview strings by collapsing whitespace and stripping trailing
 * "(reported by the agent)" attribution noise from legacy receipts.
 */
export function cleanOverviewText(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;

  const cleaned = value
    .replace(/\s*\(reported by the agent\)\s*$/iu, "")
    .replace(/\s+/gu, " ")
    .trim();

  return cleaned === "" ? null : cleaned;
}

export interface ArchiveOverviewInput {
  summary?: string | null;
  reason?: string | null;
}

export interface ArchiveOverview {
  summary: string | null;
  reason: string | null;
}

export const readyLabel = "Ready to archive";

function comparisonKey(text: string) {
  return text
    .replace(/[.!?]+$/u, "")
    .trim()
    .toLowerCase();
}

export function distinctOverviewText(
  value: string | null | undefined,
  ...shown: (string | null)[]
): string | null {
  const clean = cleanOverviewText(value);

  if (!clean) return null;
  const key = comparisonKey(clean);

  return shown.some((line) => line && comparisonKey(line) === key) ? null : clean;
}

export function archiveOverview({ summary, reason }: ArchiveOverviewInput): ArchiveOverview {
  const result = distinctOverviewText(summary, readyLabel);

  return { summary: result, reason: distinctOverviewText(reason, readyLabel, result) };
}

export function repeatsOverview(overview: ArchiveOverview | null, text: string | null) {
  return (
    overview !== null &&
    distinctOverviewText(text, readyLabel, overview.summary, overview.reason) === null
  );
}
