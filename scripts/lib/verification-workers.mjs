import { availableParallelism, loadavg } from "node:os";

/** After admission, budget about 2 GiB per worker and halve the CPU share on a busy machine. */
export function verificationWorkers(
  limit,
  {
    cores = availableParallelism(),
    load = loadavg()[0],
    available = process.availableMemory(),
  } = {},
) {
  if (
    !Number.isSafeInteger(cores) ||
    cores < 1 ||
    !Number.isFinite(load) ||
    load < 0 ||
    !Number.isFinite(available)
  )
    return 1;

  const slots = Math.min(cores, limit);
  const cpu = load >= cores || load > 16 ? Math.ceil(slots / 2) : slots;

  return Math.max(1, Math.min(cpu, Math.floor(available / (2 * 1024 ** 3))));
}
