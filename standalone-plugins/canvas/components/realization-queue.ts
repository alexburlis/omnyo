import { supportsCanvas2d } from "./grid-canvas";

const immediateBurstLimit = 6;

const perFrameBudget = 4;

const queue: Array<() => void> = [];

let rafId: number | undefined;

let immediateUsed = 0;

let burstResetScheduled = false;

function resetBurstCounter() {
  burstResetScheduled = false;
  immediateUsed = 0;
}

function flushFrame() {
  rafId = undefined;
  let flushed = 0;

  while (queue.length > 0 && flushed < perFrameBudget) {
    const task = queue.shift();

    if (task !== undefined) {
      flushed += 1;
      task();
    }
  }

  if (queue.length > 0 && typeof window !== "undefined") {
    rafId = window.requestAnimationFrame(flushFrame);
  }
}

export function scheduleFrameRealization(run: () => void): () => void {
  if (!supportsCanvas2d() || typeof window === "undefined") {
    run();

    return () => {};
  }

  if (!burstResetScheduled) {
    burstResetScheduled = true;
    queueMicrotask(resetBurstCounter);
  }

  if (immediateUsed < immediateBurstLimit && queue.length === 0) {
    immediateUsed += 1;
    run();

    return () => {};
  }

  let cancelled = false;

  const task = () => {
    if (!cancelled) run();
  };

  queue.push(task);

  if (rafId === undefined) {
    rafId = window.requestAnimationFrame(flushFrame);
  }

  return () => {
    cancelled = true;
    const index = queue.indexOf(task);

    if (index >= 0) queue.splice(index, 1);
  };
}
