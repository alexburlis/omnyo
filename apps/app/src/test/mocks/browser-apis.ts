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

export async function withStubbedMatchMedia<T>(
  matcher: (query: string) => boolean,
  run: () => T | Promise<T>,
): Promise<T> {
  const restore = stubMatchMedia(matcher);

  try {
    return await run();
  } finally {
    restore();
  }
}

export function withPointerCoarse<T>(
  matches: boolean,
  run: () => T | Promise<T>,
): Promise<T> {
  return withStubbedMatchMedia(() => matches, run);
}

export async function withFakeTimers<T>(run: () => T | Promise<T>): Promise<T> {
  vi.useFakeTimers();

  try {
    return await run();
  } finally {
    vi.useRealTimers();
  }
}

export async function withNavigatorIdentity<T>(
  {
    userAgent,
    vendor,
    platform,
    maxTouchPoints,
  }: Pick<Navigator, "userAgent" | "vendor" | "platform" | "maxTouchPoints">,
  run: () => T | Promise<T>,
): Promise<T> {
  const userAgentMock = vi
    .spyOn(navigator, "userAgent", "get")
    .mockReturnValue(userAgent);

  const vendorMock = vi
    .spyOn(navigator, "vendor", "get")
    .mockReturnValue(vendor);

  const platformMock = vi
    .spyOn(navigator, "platform", "get")
    .mockReturnValue(platform);

  const maxTouchPointsDescriptor = Object.getOwnPropertyDescriptor(
    navigator,
    "maxTouchPoints",
  );

  Object.defineProperty(navigator, "maxTouchPoints", {
    configurable: true,
    value: maxTouchPoints,
  });

  try {
    return await run();
  } finally {
    if (maxTouchPointsDescriptor) {
      Object.defineProperty(
        navigator,
        "maxTouchPoints",
        maxTouchPointsDescriptor,
      );
    } else {
      Reflect.deleteProperty(navigator, "maxTouchPoints");
    }

    platformMock.mockRestore();
    vendorMock.mockRestore();
    userAgentMock.mockRestore();
  }
}

export function withIPadOSWebKit<T>(run: () => T | Promise<T>): Promise<T> {
  return withNavigatorIdentity(
    {
      userAgent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) " +
        "AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1",
      vendor: "Apple Computer, Inc.",
      platform: "MacIntel",
      maxTouchPoints: 5,
    },
    run,
  );
}
