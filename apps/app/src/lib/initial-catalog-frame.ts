import { abortable } from "./boot-reads";

let pending: { ready: Promise<void>; finish: () => void } | undefined;

export function beginInitialCatalogFrame() {
  if (pending) return;

  let release: () => void;

  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });

  const timer = window.setTimeout(finishInitialCatalogFrame, 150);
  pending = {
    ready,
    finish() {
      window.clearTimeout(timer);
      release();
    },
  };
}

export function finishInitialCatalogFrame() {
  pending?.finish();
  pending = undefined;
}

export function afterInitialCatalogFrame<T>(
  read: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (!pending) return read();

  return abortable(pending.ready, signal ?? null).then(() => {
    signal?.throwIfAborted();

    return read();
  });
}
