import {
  chooseStormNotification,
  normalizeConfig,
  shouldPlayNotification,
  type ChimeConfig,
  type ChimeNotification,
  type SoundId,
} from "./domain";
import { StormBuffer } from "./storm-buffer";

const STORM_WINDOW_MS = 1_000;
const CHAT_HIGHLIGHT_MS = 1_200;
const PRESENCE_REFRESH_MS = 30_000;
const RESUME_TIMEOUT_MS = 250;
const MAX_CACHED_SOUNDS = 64;
const PLAYED_KEY = "omnyo-plugin-chime-local:played";
const PLAYBACK_LOCK = "omnyo-plugin-chime-local:playback";
const VISIBLE_LOCK_PREFIX = "omnyo-plugin-chime-local:visible:";
const AUDIO_STATUS_KEY = "omnyo-plugin-chime-local:audio-status";

interface Delivery {
  notification: ChimeNotification;
  config: ChimeConfig;
  soundVersions?: unknown;
}

interface WebAudioWindow extends Window {
  webkitAudioContext?: typeof AudioContext;
  omnyoDesktop?: { platform?: string };
  omnyoDesktopNotifications?: { presentation?(): Promise<string> };
  omnyo?: {
    native?: {
      platform?: string;
      subscribe?(listener: (event: unknown) => void): () => void;
    };
  };
}

type WebAudioEngineState =
  | { kind: "uninitialized" }
  | {
      kind: "ready";
      ctor: typeof AudioContext;
      context: AudioContext;
      unlocked: boolean;
      activePlaybacks: number;
      unlockPromise: Promise<boolean> | null;
    };

const soundVersions = new Map<string, string>();
const soundBytesCache = new Map<string, Promise<ArrayBuffer>>();
const decodedBuffers = new WeakMap<AudioContext, Map<string, Promise<AudioBuffer>>>();
let webAudioState: WebAudioEngineState = { kind: "uninitialized" };

function isIosClient(): boolean {
  if (typeof window === "undefined") return false;
  const platform = (window as WebAudioWindow).omnyo?.native?.platform;
  if (platform === "ios") return true;
  if (platform === "android") return false;
  if (typeof navigator === "undefined") return false;
  return (
    /(?:iPhone|iPad|iPod)/u.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  );
}

function getAudioContextCtor(): typeof AudioContext | null {
  return (
    globalThis.AudioContext ??
    (typeof window !== "undefined" ? (window as WebAudioWindow).webkitAudioContext : undefined) ??
    null
  );
}

function audioState(context: AudioContext): string {
  return context.state;
}

function isInterrupted(context: AudioContext): boolean {
  return audioState(context) === "interrupted";
}

function ensureAudioContext(Ctor: typeof AudioContext) {
  if (
    webAudioState.kind === "ready" &&
    webAudioState.ctor === Ctor &&
    webAudioState.context.state !== "closed"
  ) {
    return webAudioState;
  }
  if (webAudioState.kind === "ready") {
    void webAudioState.context.close?.().catch(() => undefined);
  }
  const context = new Ctor();
  const next: Extract<WebAudioEngineState, { kind: "ready" }> = {
    kind: "ready",
    ctor: Ctor,
    context,
    unlocked: context.state === "running",
    activePlaybacks: 0,
    unlockPromise: null,
  };
  webAudioState = next;
  context.addEventListener?.("statechange", () => {
    if (webAudioState.kind !== "ready" || webAudioState.context !== context) return;
    if (isInterrupted(context)) {
      webAudioState.unlocked = false;
    } else if (context.state === "closed") {
      webAudioState = { kind: "uninitialized" };
    }
  });
  return next;
}

async function resumeAudioContext(context: AudioContext): Promise<boolean> {
  if (context.state === "running") return true;
  if (context.state === "closed") return false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const resumePromise = Promise.resolve(context.resume());
    void resumePromise.catch(() => undefined);
    const timeoutPromise = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => {
        timer = undefined;
        resolve("timeout");
      }, RESUME_TIMEOUT_MS);
    });
    const outcome = await Promise.race([
      resumePromise.then(() => "resumed" as const),
      timeoutPromise,
    ]);
    return outcome === "resumed" && audioState(context) === "running";
  } catch {
    return false;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function suspendWebAudioIfIdle(targetContext?: AudioContext): void {
  if (webAudioState.kind !== "ready") return;
  if (targetContext && webAudioState.context !== targetContext) return;
  if (webAudioState.activePlaybacks > 0) return;
  if (webAudioState.context.state === "running") {
    void webAudioState.context.suspend?.().catch(() => undefined);
  }
}

function releasePlayback(context: AudioContext): void {
  if (webAudioState.kind !== "ready" || webAudioState.context !== context) return;
  webAudioState.activePlaybacks = Math.max(0, webAudioState.activePlaybacks - 1);
  suspendWebAudioIfIdle(context);
}

function discardInterruptedContext(context: AudioContext): void {
  if (
    webAudioState.kind !== "ready" ||
    webAudioState.context !== context ||
    webAudioState.activePlaybacks > 0
  ) {
    return;
  }
  webAudioState = { kind: "uninitialized" };
  void context.close?.().catch(() => undefined);
}

function loadSoundBytes(url: string): Promise<ArrayBuffer> {
  const cached = soundBytesCache.get(url);
  if (cached) return cached;
  if (soundBytesCache.size >= MAX_CACHED_SOUNDS) {
    const oldest = soundBytesCache.keys().next().value;
    if (oldest !== undefined) soundBytesCache.delete(oldest);
  }
  const promise = fetch(url).then((response) => {
    if (!response.ok) throw new Error(`sound fetch returned ${response.status}`);
    return response.arrayBuffer();
  });
  soundBytesCache.set(url, promise);
  promise.catch(() => {
    if (soundBytesCache.get(url) === promise) soundBytesCache.delete(url);
  });
  return promise;
}

function decodeAudioBuffer(context: AudioContext, raw: ArrayBuffer): Promise<AudioBuffer> {
  const copy = raw.slice(0);
  return new Promise<AudioBuffer>((resolve, reject) => {
    let settled = false;
    const onSuccess = (buffer: AudioBuffer) => {
      if (settled) return;
      settled = true;
      resolve(buffer);
    };
    const onError = (error: unknown) => {
      if (settled) return;
      settled = true;
      reject(error instanceof Error ? error : new Error("Audio decode failed"));
    };
    try {
      const maybePromise = context.decodeAudioData(copy, onSuccess, onError);
      if (maybePromise && typeof maybePromise.then === "function") {
        void maybePromise.then(onSuccess, onError);
      }
    } catch (error) {
      onError(error);
    }
  });
}

function loadAudioBuffer(context: AudioContext, url: string): Promise<AudioBuffer> {
  let cache = decodedBuffers.get(context);
  if (!cache) {
    cache = new Map<string, Promise<AudioBuffer>>();
    decodedBuffers.set(context, cache);
  }
  const cached = cache.get(url);
  if (cached) return cached;
  if (cache.size >= MAX_CACHED_SOUNDS) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  const promise = loadSoundBytes(url).then((raw) => decodeAudioBuffer(context, raw));
  cache.set(url, promise);
  promise.catch(() => {
    if (cache.get(url) === promise) cache.delete(url);
  });
  return promise;
}

async function playWithWebAudio(
  Ctor: typeof AudioContext,
  url: string,
  volume: number,
): Promise<void> {
  const entry = ensureAudioContext(Ctor);
  const { context } = entry;
  const wasInterrupted = isInterrupted(context);
  entry.activePlaybacks += 1;
  let released = false;
  const releaseOnce = () => {
    if (released) return;
    released = true;
    releasePlayback(context);
  };
  const resumeTask = resumeAudioContext(context);
  const bufferTask = loadAudioBuffer(context, url);
  try {
    const [resumed, buffer] = await Promise.all([resumeTask, bufferTask]);
    if (!resumed) {
      releaseOnce();
      if (wasInterrupted) discardInterruptedContext(context);
      localStorage.setItem(AUDIO_STATUS_KEY, "blocked");
      throw new Error("Audio playback blocked");
    }
    if (webAudioState.kind === "ready" && webAudioState.context === context) {
      webAudioState.unlocked = true;
    }
    const source = context.createBufferSource();
    const gain = context.createGain();
    source.buffer = buffer;
    gain.gain.value = Math.min(1, Math.max(0, Number.isFinite(volume) ? volume : 0));
    source.connect(gain);
    gain.connect(context.destination);
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      try {
        source.disconnect();
      } catch {}
      try {
        gain.disconnect();
      } catch {}
      releaseOnce();
    };
    source.onended = finish;
    try {
      source.start(0);
    } catch (error) {
      finish();
      throw error;
    }
    localStorage.setItem(AUDIO_STATUS_KEY, "active");
  } catch (error) {
    releaseOnce();
    localStorage.setItem(AUDIO_STATUS_KEY, "blocked");
    throw error;
  }
}

async function playWithHtmlAudio(url: string, volume: number): Promise<void> {
  const audio = new Audio(url);
  audio.volume = volume;
  try {
    await audio.play();
    localStorage.setItem(AUDIO_STATUS_KEY, "active");
  } catch (error) {
    localStorage.setItem(AUDIO_STATUS_KEY, "blocked");
    throw error;
  }
}

function runUnlock(
  entry: Extract<WebAudioEngineState, { kind: "ready" }>,
  wasInterrupted: boolean,
): Promise<boolean> {
  if (entry.unlockPromise) return entry.unlockPromise;
  const { context } = entry;
  const task = (async () => {
    try {
      const resumed = await resumeAudioContext(context);
      if (resumed) {
        if (webAudioState.kind === "ready" && webAudioState.context === context) {
          webAudioState.unlocked = true;
        }
        localStorage.setItem(AUDIO_STATUS_KEY, "active");
        suspendWebAudioIfIdle(context);
      } else {
        if (wasInterrupted) discardInterruptedContext(context);
        localStorage.setItem(AUDIO_STATUS_KEY, "blocked");
      }
      return resumed;
    } finally {
      if (webAudioState.kind === "ready" && webAudioState.context === context) {
        webAudioState.unlockPromise = null;
      }
    }
  })();
  entry.unlockPromise = task;
  return task;
}

async function unlockWebAudio(Ctor: typeof AudioContext): Promise<void> {
  if (
    webAudioState.kind === "ready" &&
    webAudioState.ctor === Ctor &&
    webAudioState.unlocked &&
    webAudioState.context.state !== "closed" &&
    !isInterrupted(webAudioState.context)
  ) {
    return;
  }
  const entry = ensureAudioContext(Ctor);
  await runUnlock(entry, isInterrupted(entry.context));
}

function recoverWebAudioOnForeground(): void {
  if (webAudioState.kind !== "ready") return;
  const entry = webAudioState;
  const { context } = entry;
  if (!isInterrupted(context)) return;
  entry.unlocked = false;
  void runUnlock(entry, true);
}

export function resetAudioPlaybackForTests(): void {
  if (webAudioState.kind === "ready") {
    void webAudioState.context.close?.().catch(() => undefined);
  }
  webAudioState = { kind: "uninitialized" };
  soundBytesCache.clear();
}

export function rememberSoundVersions(value: unknown): void {
  if (!value || typeof value !== "object") return;
  for (const [soundId, version] of Object.entries(value))
    if (typeof version === "string" && /^[a-f0-9]{8,64}$/u.test(version))
      soundVersions.set(soundId, version);
}

export function soundUrl(pluginId: string, soundId: SoundId): string {
  const version = soundVersions.get(soundId);
  return `/api/v1/plugins/${encodeURIComponent(pluginId)}/http/sound-${soundId}${version ? `?v=${version}` : ""}`;
}

export async function playClientSound(
  pluginId: string,
  soundId: SoundId,
  volume: number,
): Promise<void> {
  const url = soundUrl(pluginId, soundId);
  const Ctor = getAudioContextCtor();
  if (Ctor) {
    await playWithWebAudio(Ctor, url, volume);
    return;
  }
  if (isIosClient()) {
    localStorage.setItem(AUDIO_STATUS_KEY, "blocked");
    throw new Error("Web Audio is unavailable on iOS");
  }
  await playWithHtmlAudio(url, volume);
}

export function audioActivationStatus(): "active" | "blocked" | "unknown" {
  const status = localStorage.getItem(AUDIO_STATUS_KEY);
  return status === "active" || status === "blocked" ? status : "unknown";
}

function parseDelivery(payload: unknown): Delivery | null {
  if (typeof payload !== "object" || payload === null) return null;
  const { notification, config, soundVersions: versions } = payload as Partial<Delivery>;
  if (typeof notification?.id !== "string" || typeof notification.threadId !== "string") {
    return null;
  }
  return { notification, config: normalizeConfig(config), soundVersions: versions };
}

export function claimNotification(id: string): boolean {
  let played: string[] = [];
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(PLAYED_KEY) ?? "[]");
    played = Array.isArray(stored)
      ? stored.filter((value): value is string => typeof value === "string")
      : [];
  } catch {
    played = [];
  }
  if (played.includes(id)) return false;
  localStorage.setItem(PLAYED_KEY, JSON.stringify([...played.slice(-49), id]));
  return true;
}

type AudioClientState = { kind: "active" } | { kind: "disposed" };

export function createAudioClient(pluginId: string) {
  const clientId = crypto.randomUUID();
  const abort = new AbortController();
  const clientSignal = abort.signal;
  const shell: WebAudioWindow = window;
  const legacyMac =
    shell.omnyoDesktop?.platform === "macos" &&
    shell.omnyoDesktopNotifications !== undefined &&
    !shell.omnyoDesktopNotifications.presentation;
  const mobile = shell.omnyo?.native;
  let mobileState: "foreground" | "background" = "foreground";
  const unsubscribe = mobile?.subscribe?.((event) => {
    if (!event || typeof event !== "object" || !("type" in event)) return;
    if (event.type === "background") {
      mobileState = "background";
      suspendWebAudioIfIdle();
    }
    if (event.type === "resume") {
      mobileState = "foreground";
      recoverWebAudioOnForeground();
    }
  });

  async function inForeground(): Promise<boolean> {
    if (document.visibilityState !== "visible") return false;
    if (mobile) return mobileState === "foreground";
    const desktop = shell.omnyoDesktopNotifications;
    if (desktop?.presentation) return (await desktop.presentation()) === "foreground";
    return document.hasFocus();
  }

  let state: AudioClientState = { kind: "active" };
  let threadId: string | null = null;
  let visibleLock: { threadId: string; release: () => void } | null = null;
  let reportedThreadId: string | null | undefined = undefined;
  let presenceTimer: ReturnType<typeof setTimeout> | undefined;
  const highlights = new Map<HTMLElement, Animation>();

  function isDisposed(): boolean {
    return state.kind === "disposed" || clientSignal.aborted;
  }

  function highlightChat(targetThreadId: string): void {
    if (isDisposed() || document.visibilityState !== "visible") return;
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    for (const link of document.querySelectorAll<HTMLElement>("a[data-sidebar-thread-id]")) {
      if (link.dataset.sidebarThreadId !== targetThreadId) continue;
      const row = link.closest<HTMLElement>("[data-sidebar-rename-row], [data-feed-row]") ?? link;
      highlights.get(row)?.cancel();
      const ownShadow = getComputedStyle(row).boxShadow;
      const restShadow = ownShadow === "" || ownShadow === "none" ? "" : `, ${ownShadow}`;
      const highlight = row.animate(
        [
          {
            boxShadow: `inset 0 0 0 9999px color-mix(in oklab, var(--attention) 30%, transparent)${restShadow}`,
          },
          { boxShadow: `inset 0 0 0 9999px transparent${restShadow}` },
        ],
        { duration: CHAT_HIGHLIGHT_MS, easing: reduceMotion ? "steps(1, end)" : "ease" },
      );
      highlights.set(row, highlight);
      highlight.onfinish = () => {
        if (highlights.get(row) === highlight) highlights.delete(row);
      };
    }
  }

  function visibleThreadHere(): string | null {
    return document.visibilityState === "visible" ? threadId : null;
  }

  function reportPresence(visibleThread: string | null, keepalive = false): void {
    reportedThreadId = visibleThread;
    void fetch(
      `/api/v1/plugins/${encodeURIComponent(pluginId)}/http/presence?client=${encodeURIComponent(clientId)}&visibleThread=${encodeURIComponent(visibleThread ?? "")}`,
      { cache: "no-store", keepalive },
    ).catch(() => undefined);
  }

  function syncPresence(): void {
    const visibleThread = isDisposed() ? null : visibleThreadHere();
    if (visibleThread !== reportedThreadId) {
      if (presenceTimer) clearTimeout(presenceTimer);
      presenceTimer = undefined;
      reportPresence(visibleThread, isDisposed());
    }
    if (visibleThread !== null && !presenceTimer && !isDisposed()) {
      presenceTimer = setTimeout(() => {
        presenceTimer = undefined;
        reportedThreadId = undefined;
        syncPresence();
      }, PRESENCE_REFRESH_MS);
    }

    if (visibleLock?.threadId === visibleThread) return;
    visibleLock?.release();
    visibleLock = null;
    const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
    if (visibleThread === null || !locks) return;
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    visibleLock = { threadId: visibleThread, release };
    void locks
      .request(`${VISIBLE_LOCK_PREFIX}${visibleThread}`, { mode: "shared" }, () => held)
      .catch(() => undefined);
  }

  async function visibleThreadIds(): Promise<Set<string>> {
    const here = visibleThreadHere();
    const ids = new Set<string>(here ? [here] : []);
    const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
    if (!locks) return ids;
    const { held = [] } = await locks.query();
    for (const lock of held) {
      if (lock.name?.startsWith(VISIBLE_LOCK_PREFIX)) {
        ids.add(lock.name.slice(VISIBLE_LOCK_PREFIX.length));
      }
    }
    return ids;
  }

  async function play({ notification, config }: Delivery): Promise<void> {
    if (isDisposed()) return;
    if (notification.kind === "completed") {
      if (notification.turnSeq === undefined) return;
      const response = await fetch(
        `/api/v1/plugins/${encodeURIComponent(pluginId)}/http/completion?threadId=${encodeURIComponent(notification.threadId)}&turnSeq=${notification.turnSeq}`,
        { cache: "no-store", signal: clientSignal },
      );
      if (isDisposed()) return;
      if (!response.ok) throw new Error(`completion verification returned ${response.status}`);
      const verification: unknown = await response.json();
      if (isDisposed()) return;
      if (
        typeof verification !== "object" ||
        verification === null ||
        !("play" in verification) ||
        verification.play !== true
      ) {
        return;
      }
    }
    if (isDisposed()) return;
    const claim = async () => {
      if (!(await inForeground()) || isDisposed() || !claimNotification(notification.id)) return;
      if (!legacyMac) {
        await playClientSound(pluginId, config.eventSounds[notification.kind], config.volume);
      }
      if (!isDisposed()) highlightChat(notification.threadId);
    };
    const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
    if (locks) await locks.request(PLAYBACK_LOCK, claim);
    else await claim();
  }

  const storm = new StormBuffer<Delivery>(
    STORM_WINDOW_MS,
    (deliveries) => {
      const chosen = chooseStormNotification(deliveries.map(({ notification }) => notification));
      return chosen ? (deliveries.find(({ notification }) => notification === chosen) ?? null) : null;
    },
    (delivery) =>
      void play(delivery).catch((error: unknown) => {
        if (!isDisposed()) console.warn("[plugin:chime-local] playback failed", error);
      }),
  );

  async function receive(payload: unknown): Promise<void> {
    const delivery = parseDelivery(payload);
    if (!delivery || isDisposed()) return;
    rememberSoundVersions(delivery.soundVersions);
    if (delivery.config.volume === 0) return;
    const [foreground, visible] = await Promise.all([inForeground(), visibleThreadIds()]);
    if (!foreground || isDisposed()) return;
    if (shouldPlayNotification(delivery.notification, delivery.config, Date.now(), visible)) {
      storm.push(delivery);
    }
  }

  let htmlActivationAttempted = false;
  const attemptAudioActivation = () => {
    if (legacyMac || isDisposed()) return;
    const Ctor = getAudioContextCtor();
    if (Ctor) {
      void unlockWebAudio(Ctor);
      return;
    }
    if (isIosClient() || htmlActivationAttempted || audioActivationStatus() === "active") return;
    htmlActivationAttempted = true;
    const audio = new Audio(soundUrl(pluginId, "soft-rise"));
    audio.volume = 0;
    void audio
      .play()
      .then(() => localStorage.setItem(AUDIO_STATUS_KEY, "active"))
      .catch(() => localStorage.setItem(AUDIO_STATUS_KEY, "blocked"));
  };

  document.addEventListener("pointerdown", attemptAudioActivation, {
    passive: true,
    signal: clientSignal,
  });
  document.addEventListener("touchend", attemptAudioActivation, {
    passive: true,
    signal: clientSignal,
  });
  document.addEventListener("keydown", attemptAudioActivation, {
    passive: true,
    signal: clientSignal,
  });
  document.addEventListener(
    "visibilitychange",
    () => {
      syncPresence();
      if (document.visibilityState !== "visible") suspendWebAudioIfIdle();
      else recoverWebAudioOnForeground();
    },
    { signal: clientSignal },
  );
  window.addEventListener("pagehide", () => reportPresence(null, true), { signal: clientSignal });
  window.addEventListener(
    "pageshow",
    () => {
      reportedThreadId = undefined;
      syncPresence();
    },
    { signal: clientSignal },
  );

  return {
    receive,
    setThreadId(next: string | null): void {
      if (isDisposed()) return;
      threadId = next;
      syncPresence();
    },
    dispose(): void {
      if (state.kind === "disposed") return;
      state = { kind: "disposed" };
      abort.abort();
      unsubscribe?.();
      if (presenceTimer) {
        clearTimeout(presenceTimer);
        presenceTimer = undefined;
      }
      storm.dispose();
      suspendWebAudioIfIdle();
      syncPresence();
      for (const highlight of highlights.values()) highlight.cancel();
      highlights.clear();
    },
  };
}
