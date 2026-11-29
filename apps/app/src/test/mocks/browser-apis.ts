import { vi } from "vitest";

export function installControlledResizeObserver() {
  const records: Array<{
    callback: ResizeObserverCallback;
    instance: ResizeObserver;
    targets: Set<Element>;
  }> = [];

  const observed = new Set<Element>();

  class ControlledResizeObserver implements ResizeObserver {
    private readonly record: (typeof records)[number];

    constructor(callback: ResizeObserverCallback) {
      this.record = { callback, instance: this, targets: new Set() };
      records.push(this.record);
    }

    observe(target: Element) {
      observed.add(target);
      this.record.targets.add(target);
    }

    unobserve(target: Element) {
      observed.delete(target);
      this.record.targets.delete(target);
    }

    disconnect() {
      this.record.targets.clear();
    }
  }

  vi.stubGlobal("ResizeObserver", ControlledResizeObserver);

  return {
    observed,
    observerCount: () => records.length,
    trigger: (entries: ResizeObserverEntry[] = []) => {
      for (const { callback, instance } of records) {
        callback(entries, instance);
      }
    },
    triggerObserved: () => {
      for (const { callback, instance, targets } of records) {
        if (targets.size === 0) continue;

        callback(
          Array.from(targets, (target) => ({ target }) as ResizeObserverEntry),
          instance,
        );
      }
    },
    restore: () => {
      vi.unstubAllGlobals();
    },
  };
}

export function stubMatchMedia(
  matcher: (query: string) => boolean = () => false,
) {
  const original = window.matchMedia;

  const stub = ((query: string) => ({
    matches: matcher(query),
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(() => false),
  })) as typeof window.matchMedia;

  vi.stubGlobal("matchMedia", stub);

  return () => {
    window.matchMedia = original;
  };
}
