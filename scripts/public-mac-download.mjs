import { setTimeout as sleepFor } from "node:timers/promises";

const VISIBILITY_TIMEOUT_MS = 3 * 60_000;

const INITIAL_RETRY_DELAY_MS = 2_000;

const MAX_RETRY_DELAY_MS = 10_000;

export async function verifyPublicDownload({ effects, url, name, sha256 }) {
  const sleep = effects.sleep ?? sleepFor;
  const started = performance.now();
  let waitedMs = 0;

  const timeRemaining = () =>
    Math.ceil(
      VISIBILITY_TIMEOUT_MS - Math.max(performance.now() - started, waitedMs),
    );

  let remainingMs = timeRemaining();
  let retryDelayMs = INITIAL_RETRY_DELAY_MS;
  let cause;

  while (remainingMs > 0) {
    try {
      const digest = await effects.downloadSha256(url, {
        allowMissing: true,
        signal: AbortSignal.timeout(remainingMs),
      });

      if (digest === sha256) return;
      cause = undefined;
    } catch (error) {
      const status = error?.status;

      if (
        ![undefined, 404, 408, 429].includes(status) &&
        !(status >= 500 && status < 600)
      )
        throw error;

      cause = error;
    }

    const delayMs = Math.min(retryDelayMs, timeRemaining());

    if (delayMs <= 0) break;

    await sleep(delayMs);
    waitedMs += delayMs;
    remainingMs = timeRemaining();
    retryDelayMs = Math.min(retryDelayMs * 2, MAX_RETRY_DELAY_MS);
  }

  throw new Error(`Published ${name} differs from the local file`, { cause });
}
