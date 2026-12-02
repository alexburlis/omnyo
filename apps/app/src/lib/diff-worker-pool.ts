import { POINTER_COARSE_QUERY } from "@omnyo/shared-ui/hooks/use-pointer-coarse";
import { sameOriginWorkerUrl } from "@/lib/same-origin-worker-url";
import pierreDiffsWorkerUrl from "@pierre/diffs/worker/worker-portable.js?worker&url";

const DIFF_WORKER_POOL_MAX_SIZE = 4;

const DIFF_WORKER_POOL_CONSTRAINED_MAX_SIZE = 2;

const DIFF_WORKER_POOL_MIN_SIZE = 1;

const CONSTRAINED_DEVICE_MEMORY_GB = 4;

interface DiffWorkerPoolEnvironment {
  hardwareConcurrency: number | undefined;
  coarsePointer: boolean;
  deviceMemory: number | undefined;
}

export function computeDiffWorkerPoolSize({
  hardwareConcurrency,
  coarsePointer,
  deviceMemory,
}: DiffWorkerPoolEnvironment): number {
  if (hardwareConcurrency === undefined || hardwareConcurrency <= 2) {
    return DIFF_WORKER_POOL_MIN_SIZE;
  }

  const constrained =
    coarsePointer ||
    (deviceMemory !== undefined &&
      deviceMemory <= CONSTRAINED_DEVICE_MEMORY_GB);

  const maxSize = constrained
    ? DIFF_WORKER_POOL_CONSTRAINED_MAX_SIZE
    : DIFF_WORKER_POOL_MAX_SIZE;

  return Math.max(
    DIFF_WORKER_POOL_MIN_SIZE,
    Math.min(maxSize, hardwareConcurrency - 1),
  );
}

function readDeviceMemory(): number | undefined {
  if (typeof navigator === "undefined") return undefined;
  const value: unknown = Reflect.get(navigator, "deviceMemory");

  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function readCoarsePointer(): boolean {
  if (
    typeof window === "undefined" ||
    typeof window.matchMedia !== "function"
  ) {
    return false;
  }

  return window.matchMedia(POINTER_COARSE_QUERY).matches;
}

export function getDiffWorkerPoolSize(): number {
  return computeDiffWorkerPoolSize({
    hardwareConcurrency:
      typeof navigator !== "undefined"
        ? navigator.hardwareConcurrency
        : undefined,
    coarsePointer: readCoarsePointer(),
    deviceMemory: readDeviceMemory(),
  });
}

export function createDiffWorker(): Worker {
  return new Worker(sameOriginWorkerUrl(pierreDiffsWorkerUrl), {
    name: "pierre-diffs-worker",
    type: "module",
  });
}
