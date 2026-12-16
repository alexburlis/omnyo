import { useLayoutEffect, useRef, useState } from "react";

/** One outstanding read per control. Leaving the view retires its callbacks. */
export function usePendingRead(scope?: string | null) {
  const active = useRef<symbol | null>(null);
  const [pending, setPending] = useState<string | null>(null);

  useLayoutEffect(() => {
    setPending(null);

    return () => {
      active.current = null;
    };
  }, [scope]);

  function cancel() {
    active.current = null;
    setPending(null);
  }

  async function run<T>(
    key: string,
    load: () => Promise<T>,
    onSuccess: (value: T) => void,
    onFailure: (cause: unknown) => void,
  ) {
    if (active.current !== null) return;
    const request = Symbol(key);
    active.current = request;
    setPending(key);

    try {
      const value = await load();

      if (active.current === request) onSuccess(value);
    } catch (error) {
      if (active.current === request) onFailure(error);
    } finally {
      if (active.current === request) cancel();
    }
  }

  return { pending, run, cancel };
}
