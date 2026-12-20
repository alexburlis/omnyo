export type NeedsYouTone = "attention" | "failed";

export function needsYouTone(total: number, failed: number): NeedsYouTone | null {
  if (total === 0) return null;

  return failed === total ? "failed" : "attention";
}
