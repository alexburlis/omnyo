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

/**
 * Returns what a chat did (`summary`) and a distinct non-redundant verification
 * reason (`reason`) for compact CTO-glanceable archive cards.
 */
export function archiveOverview({ summary, reason }: ArchiveOverviewInput): ArchiveOverview {
  const cleanSummary = cleanOverviewText(summary);
  const cleanReason = cleanOverviewText(reason);

  if (cleanSummary === null || cleanReason === null) {
    return { summary: cleanSummary, reason: cleanReason };
  }

  const normalize = (text: string) =>
    text
      .replace(/[.!?]+$/u, "")
      .trim()
      .toLowerCase();

  return {
    summary: cleanSummary,
    reason: normalize(cleanSummary) === normalize(cleanReason) ? null : cleanReason,
  };
}
