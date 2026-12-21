// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  claimNotification,
  createAudioClient,
  rememberSoundVersions,
  soundUrl,
} from "./client-audio";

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
    vi.stubGlobal(
      "Audio",
      class {
        volume = 0;
        constructor(private readonly url: string) {}
        async play() {
          if (scenario.blocked) throw new Error("Audio blocked");
          played.push(this.url);
        }
      },
    );
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.includes("/presence")) return new Response(null, { status: 204 });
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
