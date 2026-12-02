type ResizeHandler = (entry?: ResizeObserverEntry) => void;

type IntersectionHandler = (entry: IntersectionObserverEntry) => void;

interface ResizePool {
  observer: ResizeObserver;
  targets: Map<Element, Set<ResizeHandler>>;
}

interface IntersectionPool {
  observer: IntersectionObserver;
  targets: Map<Element, Set<IntersectionHandler>>;
  cleanupKey: string;
  buckets: Map<string, IntersectionPool>;
}

const resizePools = new WeakMap<typeof ResizeObserver, ResizePool>();

const intersectionPools = new WeakMap<typeof IntersectionObserver, Map<string, IntersectionPool>>();

const rootIds = new WeakMap<object, number>();

let nextRootId = 1;

function rootKey(root: Element | Document | null | undefined): string {
  if (root === null || root === undefined) return "viewport";
  let id = rootIds.get(root);

  if (id === undefined) {
    id = nextRootId++;
    rootIds.set(root, id);
  }

  return String(id);
}

export function observeResize(target: Element, handler: ResizeHandler): () => void {
  const Ctor = globalThis.ResizeObserver;

  if (!Ctor) return () => {};

  let pool = resizePools.get(Ctor);

  if (pool === undefined) {
    const targets = new Map<Element, Set<ResizeHandler>>();

    const observer = new Ctor((entries?: ResizeObserverEntry[]) => {
      if (!Array.isArray(entries)) {
        for (const set of targets.values()) for (const fn of set) fn(undefined);

        return;
      }

      for (const entry of entries) {
        const handlers = targets.get(entry.target);

        if (handlers === undefined) continue;

        for (const fn of handlers) fn(entry);
      }
    });

    pool = { observer, targets };
    resizePools.set(Ctor, pool);
  }

  let handlers = pool.targets.get(target);
  const firstForTarget = handlers === undefined;

  if (handlers === undefined) {
    handlers = new Set();
    pool.targets.set(target, handlers);
  }

  handlers.add(handler);

  if (firstForTarget) pool.observer.observe(target);

  return () => {
    const set = pool.targets.get(target);

    if (set === undefined) return;
    set.delete(handler);

    if (set.size === 0) {
      pool.targets.delete(target);

      if (pool.observer.unobserve) pool.observer.unobserve(target);

      if (pool.targets.size === 0) {
        pool.observer.disconnect();
        resizePools.delete(Ctor);
      }
    }
  };
}

export function observeIntersection(
  target: Element,
  options: IntersectionObserverInit,
  handler: IntersectionHandler,
): () => void {
  const Ctor = globalThis.IntersectionObserver;

  if (!Ctor) return () => {};

  let buckets = intersectionPools.get(Ctor);

  if (buckets === undefined) {
    buckets = new Map();
    intersectionPools.set(Ctor, buckets);
  }

  const key = `${rootKey(options.root)}:${options.rootMargin ?? "0px"}:${JSON.stringify(options.threshold ?? 0)}`;
  let pool = buckets.get(key);

  if (pool === undefined) {
    const targets = new Map<Element, Set<IntersectionHandler>>();

    const observer = new Ctor((entries) => {
      for (const entry of entries) {
        const handlers = targets.get(entry.target);

        if (handlers === undefined) continue;

        for (const fn of handlers) fn(entry);
      }
    }, options);

    pool = { observer, targets, cleanupKey: key, buckets };
    buckets.set(key, pool);
  }

  let handlers = pool.targets.get(target);
  const firstForTarget = handlers === undefined;

  if (handlers === undefined) {
    handlers = new Set();
    pool.targets.set(target, handlers);
  }

  handlers.add(handler);

  if (firstForTarget) pool.observer.observe(target);

  return () => {
    const set = pool.targets.get(target);

    if (set === undefined) return;
    set.delete(handler);

    if (set.size === 0) {
      pool.targets.delete(target);

      if (pool.observer.unobserve) pool.observer.unobserve(target);

      if (pool.targets.size === 0) {
        pool.observer.disconnect();
        pool.buckets.delete(pool.cleanupKey);
      }
    }
  };
}
