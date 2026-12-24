export const DEFAULT_FREE_PERCENT = 3;

export function hasFreePercent(
  available,
  total,
  percent = DEFAULT_FREE_PERCENT,
) {
  if (total <= 0n || available < 0n || available > total)
    throw new Error("Cannot determine storage capacity.");

  return available * 100n >= total * BigInt(percent);
}
