// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  audioActivationStatus,
  claimNotification,
  createAudioClient,
  playClientSound,
  rememberSoundVersions,
  resetAudioPlaybackForTests,
  soundUrl,
} from "./client-audio";

interface MockSourceRecord {
  buffer: AudioBuffer | null;
  onended: (() => void) | null;
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  start: ReturnType<typeof vi.fn>;
  triggerEnded: () => void;
}

interface MockGainRecord {
  value: number;
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
}

interface MockAudioContextOptions {
  initialState?: AudioContextState | "interrupted";
  resumeImpl?: (ctx: MockAudioContext) => Promise<void>;
  autoEnd?: boolean;
}

class MockAudioContext {
  static instances: MockAudioContext[] = [];
  state: AudioContextState | "interrupted";
  destination = {};
  resumeCalls = 0;
  suspendCalls = 0;
  closeCalls = 0;
  decodedLengths: number[] = [];
  sources: MockSourceRecord[] = [];
  gains: MockGainRecord[] = [];
  private listeners = new Map<string, Set<() => void>>();
  private readonly resumeImpl?: (ctx: MockAudioContext) => Promise<void>;
  private readonly autoEnd: boolean;

  constructor(options: MockAudioContextOptions = {}) {
    this.state = options.initialState ?? "suspended";
    this.resumeImpl = options.resumeImpl;
    this.autoEnd = options.autoEnd ?? true;
    MockAudioContext.instances.push(this);
  }

  addEventListener(type: string, listener: () => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  emitStateChange(nextState: AudioContextState | "interrupted"): void {
    this.state = nextState;
    for (const listener of this.listeners.get("statechange") ?? []) listener();
  }

  async resume(): Promise<void> {
    this.resumeCalls += 1;
    if (this.resumeImpl) {
      await this.resumeImpl(this);
      return;
    }
    this.emitStateChange("running");
  }

  async suspend(): Promise<void> {
    this.suspendCalls += 1;
    this.emitStateChange("suspended");
  }

  async close(): Promise<void> {
    this.closeCalls += 1;
    this.emitStateChange("closed");
  }

  async decodeAudioData(buffer: ArrayBuffer): Promise<AudioBuffer> {
    const length = buffer.byteLength;
    this.decodedLengths.push(length);
    structuredClone(buffer, { transfer: [buffer] });
    return { length } as unknown as AudioBuffer;
  }

  createGain(): GainNode {
    const record: MockGainRecord = {
      value: 1,
      connect: vi.fn(),
      disconnect: vi.fn(),
    };
    this.gains.push(record);
    return {
      gain: {
        get value() {
          return record.value;
        },
        set value(next: number) {
          record.value = next;
        },
      },
      connect: record.connect,
      disconnect: record.disconnect,
    } as unknown as GainNode;
  }

  createBufferSource(): AudioBufferSourceNode {
    const record: MockSourceRecord = {
      buffer: null,
      onended: null,
      connect: vi.fn(),
      disconnect: vi.fn(),
      start: vi.fn(),
      triggerEnded() {
        record.onended?.();
      },
    };
    record.start.mockImplementation(() => {
      if (this.autoEnd) record.triggerEnded();
    });
    this.sources.push(record);
    return {
      get buffer() {
        return record.buffer;
      },
      set buffer(next: AudioBuffer | null) {
        record.buffer = next;
      },
      get onended() {
        return record.onended;
      },
      set onended(next: (() => void) | null) {
        record.onended = next;
      },
      connect: record.connect,
      disconnect: record.disconnect,
      start: record.start,
    } as unknown as AudioBufferSourceNode;
  }
}

function createMockAudioContextClass(options: MockAudioContextOptions = {}) {
  MockAudioContext.instances = [];
  return class extends MockAudioContext {
    constructor() {
      super(options);
    }
  };
}

describe("audio client claims", () => {
  beforeEach(() => localStorage.clear());

  it("lets one window or tab claim each notification", () => {
    expect(claimNotification("notification-1")).toBe(true);
    expect(claimNotification("notification-1")).toBe(false);
    expect(claimNotification("notification-2")).toBe(true);
  });

  it("recovers from a corrupt claim list", () => {
    localStorage.setItem("omnyo-plugin-chime-local:played", "{");
    expect(claimNotification("notification-1")).toBe(true);
    expect(claimNotification("notification-1")).toBe(false);
  });
});

describe("completion audio", () => {
  afterEach(() => {
    resetAudioPlaybackForTests();
    document.body.replaceChildren();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([
    { name: "focused Mac", mac: true, settled: true, sounds: 1, flashes: 1 },
    { name: "older Mac with native sound", mac: true, legacy: true, settled: true, sounds: 0, flashes: 1 },
    { name: "foreground iPhone", ios: true, settled: true, sounds: 1, flashes: 1 },
    { name: "unfocused window", unfocused: true, settled: true, sounds: 0, flashes: 0 },
    { name: "native view focused", mac: true, nativeFocus: true, unfocused: true, settled: true, sounds: 1, flashes: 1 },
    { name: "blur before playback", blur: true, settled: true, sounds: 0, flashes: 0 },
    { name: "settled turn", settled: true, sounds: 1, flashes: 1 },
    {
      name: "Chat Topics card",
      settled: true,
      rowAttribute: "data-feed-row",
      sounds: 1,
      flashes: 1,
    },
    { name: "resumed turn", settled: false, sounds: 0, flashes: 0 },
    { name: "unavailable verification", settled: null, sounds: 0, flashes: 0 },
    { name: "blocked audio", settled: true, blocked: true, sounds: 0, flashes: 0 },
    { name: "hidden app", settled: true, hidden: true, sounds: 0, flashes: 0 },
    { name: "zero volume", settled: true, volume: 0, sounds: 0, flashes: 0 },
  ])("plays and highlights a completion: $name", async (scenario) => {
    vi.useFakeTimers();
    localStorage.clear();
    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(!scenario.unfocused);
    if (scenario.legacy) vi.stubGlobal("omnyoDesktopNotifications", { deliver: async () => true });
    else if (scenario.nativeFocus) vi.stubGlobal("omnyoDesktopNotifications", {
      presentation: async () => "foreground",
    });
    if (scenario.mac) vi.stubGlobal("omnyoDesktop", { platform: "macos" });
    if (scenario.ios) vi.stubGlobal("omnyo", { native: { platform: "ios" } });
    const rowAttribute = scenario.rowAttribute ?? "data-sidebar-rename-row";
    document.body.innerHTML = [
      `<div ${rowAttribute}><div><a data-sidebar-thread-id="thread-1"></a></div><p></p></div>`,
      `<div ${rowAttribute}><div><a data-sidebar-thread-id="thread-2"></a></div></div>`,
    ].join("");
    const [source, other] = document.querySelectorAll<HTMLElement>(`[${rowAttribute}]`);
    const sourceLink = source.querySelector("a")!;
    const cancel = vi.fn();
    const animateSource = vi.fn(() => ({ cancel, onfinish: null }));
    const animateOther = vi.fn();
    const animateLink = vi.fn();
    source.animate = animateSource as unknown as typeof source.animate;
    other.animate = animateOther;
    sourceLink.animate = animateLink;
    vi.spyOn(document, "visibilityState", "get").mockReturnValue(
      scenario.hidden ? "hidden" : "visible",
    );
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    const played: string[] = [];
    const audioCtor = vi.fn();
    vi.stubGlobal(
      "Audio",
      class {
        volume = 0;
        constructor(private readonly url: string) {
          audioCtor(url);
        }
        async play() {
          if (scenario.blocked) throw new Error("Audio blocked");
          played.push(this.url);
        }
      },
    );
    if (scenario.ios) {
      vi.stubGlobal(
        "AudioContext",
        createMockAudioContextClass(
          scenario.blocked ? { resumeImpl: async () => {} } : undefined,
        ),
      );
    }
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.includes("/presence")) return new Response(null, { status: 204 });
      if (url.includes("/sound-")) {
        played.push(url);
        return new Response(new Uint8Array([82, 73, 70, 70]), { status: 200 });
      }
      if (url.includes("/completion")) {
        if (scenario.settled === null) return new Response(null, { status: 503 });
        return Response.json({ play: scenario.settled });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const client = createAudioClient("chime-local");
    const config = {
      enabled: true,
      volume: scenario.volume ?? 0.5,
      deliveryMode: "client" as const,
      muteVisibleThread: false,
      mutedProjectIds: [],
      eventEnabled: { completed: true, started: true },
      eventSounds: { completed: "warm-resolve" },
    };
    try {
      await client.receive({
        notification: {
          id: "notif-1",
          kind: "completed",
          threadId: "thread-1",
          projectId: "project-1",
          turnSeq: 99,
          timestamp: Date.now(),
        },
        config,
      });
      await client.receive({
        notification: {
          id: "notif-2",
          kind: "started",
          threadId: "thread-2",
          projectId: "project-1",
          timestamp: Date.now(),
        },
        config,
      });
      if (scenario.blur) focus.mockReturnValue(false);
      await vi.advanceTimersByTimeAsync(1_500);
      expect(played.filter((url) => url.endsWith("sound-warm-resolve"))).toHaveLength(
        scenario.sounds,
      );
      if (scenario.ios) {
        expect(audioCtor).not.toHaveBeenCalled();
      }
      expect(animateSource).toHaveBeenCalledTimes(scenario.flashes);
      expect(animateOther).not.toHaveBeenCalled();
      expect(animateLink).not.toHaveBeenCalled();
    } finally {
      client.dispose();
    }
    expect(cancel).toHaveBeenCalledTimes(scenario.flashes);
  });

  it("leaves a phone push to the OS if the app backgrounds before the WebView hides", async () => {
    vi.useFakeTimers();
    localStorage.clear();
    const unsubscribe = vi.fn();
    const subscribe = vi.fn((_listener: (event: unknown) => void) => unsubscribe);
    vi.stubGlobal("omnyo", { native: { platform: "android", subscribe } });
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const client = createAudioClient("chime-local");
    const emit = subscribe.mock.calls[0]![0];
    const payload = {
      notification: { id: "phone", threadId: "thread", kind: "question", timestamp: Date.now() },
      config: { enabled: true, deliveryMode: "client", volume: 0.5 },
    };
    try {
      emit({ type: "background" });
      await client.receive(payload);
      emit({ type: "resume" });
      await vi.advanceTimersByTimeAsync(1_200);
      expect(claimNotification("phone")).toBe(true);
    } finally {
      client.dispose();
    }
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it("mutes notifications for the active visible thread", async () => {
    vi.useFakeTimers();
    localStorage.clear();
    const played: string[] = [];
    vi.stubGlobal(
      "Audio",
      class {
        volume = 0;
        constructor(private readonly url: string) {}
        async play() {
          played.push(this.url);
        }
      },
    );
    vi.stubGlobal("fetch", async () => new Response(null, { status: 204 }));
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");

    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const client = createAudioClient("chime-local");
    client.setThreadId("thread-1");
    try {
      await client.receive({
        notification: {
          id: "notif-muted",
          kind: "started",
          threadId: "thread-1",
          projectId: "project-1",
          timestamp: Date.now(),
        },
        config: {
          enabled: true,
          volume: 0.5,
          deliveryMode: "client",
          muteVisibleThread: true,
          mutedProjectIds: [],
          eventEnabled: { started: true },
          eventSounds: { started: "soft-rise" },
        },
      });
      await vi.advanceTimersByTimeAsync(1_200);
      expect(played).toEqual([]);
    } finally {
      client.dispose();
    }
  });
});

describe("sound urls", () => {
  it("carry the content version so a changed sound bypasses the long-lived cache", () => {
    rememberSoundVersions({ "warm-resolve": "59729f7ea0e0f479", "soft-rise": "not a hash" });
    expect(soundUrl("chime-local", "warm-resolve")).toBe(
      "/api/v1/plugins/chime-local/http/sound-warm-resolve?v=59729f7ea0e0f479",
    );
    expect(soundUrl("chime-local", "soft-rise")).toBe(
      "/api/v1/plugins/chime-local/http/sound-soft-rise",
    );
  });
});

describe("audio client lifecycle state machine", () => {
  afterEach(() => {
    resetAudioPlaybackForTests();
    localStorage.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("cancels in-flight completion verification, timers, and listeners on dispose()", async () => {
    vi.useFakeTimers();
    let resolveJson!: (value: unknown) => void;
    const jsonPromise = new Promise((resolve) => {
      resolveJson = resolve;
    });
    const fetchCalls: Array<{ url: string; signal?: AbortSignal; keepalive?: boolean }> = [];
    const played: string[] = [];
    vi.stubGlobal(
      "Audio",
      class {
        volume = 0;
        constructor(private readonly url: string) {}
        async play() {
          played.push(this.url);
        }
      },
    );
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      fetchCalls.push({ url, signal: init?.signal ?? undefined, keepalive: init?.keepalive });
      if (url.includes("/presence")) return new Response(null, { status: 204 });
      return {
        ok: true,
        json: () => jsonPromise,
      } as unknown as Response;
    });
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");

    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const client = createAudioClient("chime-local");
    client.setThreadId("thread-other");
    await client.receive({
      notification: {
        id: "notif-dispose",
        kind: "completed",
        threadId: "thread-1",
        projectId: "project-1",
        turnSeq: 99,
        timestamp: Date.now(),
      },
      config: {
        enabled: true,
        volume: 0.5,
        deliveryMode: "client",
        muteVisibleThread: false,
        mutedProjectIds: [],
        eventEnabled: { completed: true },
        eventSounds: { completed: "warm-resolve" },
      },
    });

    await vi.advanceTimersByTimeAsync(1_000);
    const completionCall = fetchCalls.find((call) => call.url.includes("/completion"));
    expect(completionCall).toBeDefined();

    client.dispose();
    expect(completionCall?.signal?.aborted).toBe(true);
    expect(fetchCalls.at(-1)?.url).toContain("visibleThread=");
    expect(fetchCalls.at(-1)?.keepalive).toBe(true);

    resolveJson({ play: true });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(played).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("Web Audio playback", () => {
  afterEach(() => {
    resetAudioPlaybackForTests();
    localStorage.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("plays iOS notifications and gesture activation via Web Audio without HTMLAudioElement", async () => {
    vi.useFakeTimers();
    const audioCtor = vi.fn(() => {
      throw new Error("HTMLAudioElement must not be instantiated");
    });
    vi.stubGlobal("Audio", audioCtor);
    vi.stubGlobal("AudioContext", createMockAudioContextClass());
    vi.stubGlobal("omnyo", { native: { platform: "ios" } });
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const fetched: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      fetched.push(url);
      if (url.includes("/presence")) return new Response(null, { status: 204 });
      return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
    });

    const client = createAudioClient("chime-local");
    try {
      document.dispatchEvent(new Event("pointerdown"));
      document.dispatchEvent(new Event("touchend"));
      await vi.advanceTimersByTimeAsync(0);
      expect(audioCtor).not.toHaveBeenCalled();
      expect(MockAudioContext.instances).toHaveLength(1);
      const ctx = MockAudioContext.instances[0]!;
      expect(ctx.resumeCalls).toBe(1);
      expect(ctx.suspendCalls).toBe(1);
      expect(audioActivationStatus()).toBe("active");

      await client.receive({
        notification: {
          id: "ios-webaudio-1",
          kind: "started",
          threadId: "thread-1",
          projectId: "project-1",
          timestamp: Date.now(),
        },
        config: {
          enabled: true,
          volume: 0.35,
          deliveryMode: "client",
          muteVisibleThread: false,
          mutedProjectIds: [],
          eventEnabled: { started: true },
          eventSounds: { started: "soft-rise" },
        },
      });
      await vi.advanceTimersByTimeAsync(1_200);
      expect(audioCtor).not.toHaveBeenCalled();
      expect(fetched).toContain("/api/v1/plugins/chime-local/http/sound-soft-rise");
      expect(ctx.sources).toHaveLength(1);
      expect(ctx.gains[0]?.value).toBe(0.35);
      expect(ctx.sources[0]?.disconnect).toHaveBeenCalledOnce();
      expect(ctx.gains[0]?.disconnect).toHaveBeenCalledOnce();
      expect(ctx.suspendCalls).toBe(2);
      expect(audioActivationStatus()).toBe("active");
    } finally {
      client.dispose();
    }
  });

  it("never falls back to HTMLAudioElement on iOS when AudioContext is unavailable", async () => {
    const audioCtor = vi.fn(() => {
      throw new Error("HTMLAudioElement must not be instantiated");
    });
    vi.stubGlobal("Audio", audioCtor);
    vi.stubGlobal("AudioContext", undefined);
    vi.stubGlobal("omnyo", { native: { platform: "ios" } });

    const client = createAudioClient("chime-local");
    try {
      document.dispatchEvent(new Event("pointerdown"));
      await expect(playClientSound("chime-local", "soft-rise", 0.5)).rejects.toThrow(
        "Web Audio is unavailable on iOS",
      );
      expect(audioCtor).not.toHaveBeenCalled();
      expect(audioActivationStatus()).toBe("blocked");
    } finally {
      client.dispose();
    }
  });

  it("times out a hanging AudioContext.resume() without leaving timers or blocking retries", async () => {
    vi.useFakeTimers();
    let blockResume = true;
    vi.stubGlobal(
      "AudioContext",
      createMockAudioContextClass({
        resumeImpl: async (ctx) => {
          if (blockResume) {
            await new Promise<void>(() => undefined);
            return;
          }
          ctx.emitStateChange("running");
        },
      }),
    );
    vi.stubGlobal("fetch", async () => new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 }));

    const blockedPlayback = playClientSound("chime-local", "soft-rise", 0.5);
    const assertion = expect(blockedPlayback).rejects.toThrow("Audio playback blocked");
    await vi.advanceTimersByTimeAsync(250);
    await assertion;
    expect(audioActivationStatus()).toBe("blocked");
    await vi.advanceTimersByTimeAsync(1);
    expect(vi.getTimerCount()).toBe(0);

    blockResume = false;
    await playClientSound("chime-local", "soft-rise", 0.4);
    expect(audioActivationStatus()).toBe("active");
    expect(MockAudioContext.instances[0]?.gains[0]?.value).toBe(0.4);
    await vi.advanceTimersByTimeAsync(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps AudioContext running during overlapping playbacks and suspends only after the last ends", async () => {
    vi.stubGlobal("AudioContext", createMockAudioContextClass({ autoEnd: false }));
    vi.stubGlobal("fetch", async () => new Response(new Uint8Array([5, 6, 7, 8]), { status: 200 }));

    await playClientSound("chime-local", "soft-rise", 0.5);
    await playClientSound("chime-local", "warm-resolve", 0.7);
    const ctx = MockAudioContext.instances[0]!;
    expect(ctx.sources).toHaveLength(2);
    expect(ctx.suspendCalls).toBe(0);

    ctx.sources[0]!.triggerEnded();
    expect(ctx.suspendCalls).toBe(0);

    ctx.sources[1]!.triggerEnded();
    expect(ctx.suspendCalls).toBe(1);
  });

  it("suspends on background and recovers or recreates an interrupted iOS context using cached WAV bytes", async () => {
    let failInterruptedResume = false;
    vi.stubGlobal(
      "AudioContext",
      createMockAudioContextClass({
        resumeImpl: async (ctx) => {
          if (failInterruptedResume) throw new Error("interrupted");
          ctx.emitStateChange("running");
        },
      }),
    );
    const subscribe = vi.fn<(listener: (event: unknown) => void) => () => void>(() => () => {});
    vi.stubGlobal("omnyo", { native: { platform: "ios", subscribe } });
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const fetchSpy = vi.fn(
      async () => new Response(new Uint8Array([9, 10, 11, 12]), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchSpy);

    const client = createAudioClient("chime-local");
    const emit = subscribe.mock.calls[0]![0];
    try {
      document.dispatchEvent(new Event("pointerdown"));
      const firstCtx = MockAudioContext.instances[0]!;
      await vi.waitFor(() => expect(firstCtx.suspendCalls).toBe(1));

      firstCtx.emitStateChange("running");
      emit({ type: "background" });
      expect(firstCtx.suspendCalls).toBe(2);

      firstCtx.emitStateChange("interrupted");
      emit({ type: "resume" });
      await vi.waitFor(() => expect(firstCtx.suspendCalls).toBe(3));
      expect(firstCtx.resumeCalls).toBe(2);

      await playClientSound("chime-local", "soft-rise", 0.6);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(firstCtx.decodedLengths).toEqual([4]);

      firstCtx.emitStateChange("interrupted");
      failInterruptedResume = true;
      await expect(playClientSound("chime-local", "soft-rise", 0.6)).rejects.toThrow(
        "Audio playback blocked",
      );
      expect(firstCtx.closeCalls).toBe(1);

      failInterruptedResume = false;
      await playClientSound("chime-local", "soft-rise", 0.8);
      expect(MockAudioContext.instances).toHaveLength(2);
      const secondCtx = MockAudioContext.instances[1]!;
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(secondCtx.decodedLengths).toEqual([4]);
      expect(secondCtx.gains[0]?.value).toBe(0.8);
    } finally {
      client.dispose();
    }
  });

  it("does not cache failed sound fetches so a later retry succeeds", async () => {
    vi.stubGlobal("AudioContext", createMockAudioContextClass());
    let attempt = 0;
    const fetchSpy = vi.fn(async () => {
      attempt += 1;
      if (attempt === 1) return new Response(null, { status: 503 });
      return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchSpy);

    await expect(playClientSound("chime-local", "soft-rise", 0.5)).rejects.toThrow("503");
    await playClientSound("chime-local", "soft-rise", 0.5);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(audioActivationStatus()).toBe("active");
  });
});
