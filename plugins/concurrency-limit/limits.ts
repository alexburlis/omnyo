export const MAX_LIMIT_VALUE = 10_000;

export const DEFAULT_CHECKOUT_CONCURRENCY_LIMIT = 2;

export const LOAD_THROTTLE_RATIO_CHECKOUT_SERIAL = 0.8;

export const LOAD_THROTTLE_RATIO_HALF = 1.0;

export const LOAD_THROTTLE_RATIO_PAUSE = 1.5;

export interface HostLimitOverride {
  readonly hostId: string;
  readonly limit: number;
}

export interface LimitConfiguration {
  readonly globalLimit: number | null;
  readonly hostOverrides: readonly HostLimitOverride[];
}

export interface ResolvedHostLimit {
  readonly limit: number;
  readonly mode: "automatic" | "override";
}

export type MemoryPressureTier = "normal" | "warning" | "critical" | null;

export interface HostLoadInput {
  readonly loadavg1m: number | null;
  readonly availableParallelism: number | null;
}

export interface CheckoutSlotCandidate {
  readonly hostId: string | null;
  readonly checkoutKey: string | null;
}

export function resolveLoadPerCore(load?: HostLoadInput | null): number | null {
  if (
    !load ||
    load.loadavg1m === null ||
    load.availableParallelism === null ||
    !Number.isFinite(load.loadavg1m) ||
    !Number.isFinite(load.availableParallelism) ||
    load.availableParallelism <= 0
  ) {
    return null;
  }

  return Math.max(0, load.loadavg1m) / load.availableParallelism;
}

export interface HostCapacity {
  readonly limit: number;
  readonly cause: "memory" | "load" | "both" | null;
}

export function resolveHostCapacity(
  baseLimit: number,
  pressure: MemoryPressureTier,
  load?: HostLoadInput | null,
): HostCapacity {
  // INVARIANT: A configured pause stays in force even after the machine recovers.
  if (baseLimit === 0) return { limit: 0, cause: null };

  if (pressure === "critical") return { limit: 0, cause: "memory" };

  const loadPerCore = resolveLoadPerCore(load) ?? 0;

  if (loadPerCore >= LOAD_THROTTLE_RATIO_PAUSE) {
    return { limit: 0, cause: "load" };
  }

  const memory = pressure === "warning";
  const busy = loadPerCore >= LOAD_THROTTLE_RATIO_HALF;
  let limit = baseLimit;

  if (memory) limit = Math.max(1, Math.floor(limit / 2));

  if (busy) limit = Math.max(1, Math.floor(limit / 2));

  if (limit === baseLimit) return { limit, cause: null };

  return { limit, cause: memory && busy ? "both" : memory ? "memory" : "load" };
}

export function resolveEffectiveHostLimit(
  baseLimit: number,
  pressure: MemoryPressureTier,
  load?: HostLoadInput | null,
): number {
  return resolveHostCapacity(baseLimit, pressure, load).limit;
}

export function resolveCheckoutConcurrencyLimit(
  load?: HostLoadInput | null,
  baseLimit: number = DEFAULT_CHECKOUT_CONCURRENCY_LIMIT,
): number {
  const loadPerCore = resolveLoadPerCore(load);

  if (
    loadPerCore !== null &&
    loadPerCore >= LOAD_THROTTLE_RATIO_CHECKOUT_SERIAL
  ) {
    return Math.min(baseLimit, 1);
  }

  return baseLimit;
}

export function normalizeCheckoutKey(
  hostId: string | null,
  checkoutPath: string | null | undefined,
): string | null {
  if (hostId === null || !checkoutPath) return null;
  const normalizedPath = checkoutPath.replace(/\\/gu, "/").replace(/\/+$/u, "");

  return normalizedPath.length === 0 ? null : `${hostId}\0${normalizedPath}`;
}

export function isCheckoutSlotAvailable(args: {
  occupied: readonly CheckoutSlotCandidate[];
  checkoutKey: string | null;
  load?: HostLoadInput | null;
  baseLimit?: number;
}): { allowed: true } | { allowed: false; limit: number; used: number } {
  if (args.checkoutKey === null) return { allowed: true };

  const limit = resolveCheckoutConcurrencyLimit(args.load, args.baseLimit);

  const activeCount = args.occupied.filter(
    (entry) => entry.checkoutKey === args.checkoutKey,
  ).length;

  if (activeCount >= limit) {
    return { allowed: false, limit, used: activeCount };
  }

  return { allowed: true };
}

export function parseLimitValue(raw: string): number | null {
  if (!/^\d+$/u.test(raw)) return null;
  const value = Number(raw);

  return value <= MAX_LIMIT_VALUE ? value : null;
}

export function automaticHostLimit(
  availableParallelism: number | null,
): number {
  if (availableParallelism === null) return 1;

  return availableParallelism;
}

export function resolveHostLimit(
  configuration: LimitConfiguration,
  hostId: string,
  availableParallelism: number | null,
): ResolvedHostLimit {
  const override = configuration.hostOverrides.find(
    (candidate) => candidate.hostId === hostId,
  );

  return override === undefined
    ? {
        limit: automaticHostLimit(availableParallelism),
        mode: "automatic",
      }
    : { limit: override.limit, mode: "override" };
}
