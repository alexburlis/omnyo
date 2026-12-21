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
const PLAYED_KEY = "omnyo-plugin-chime-local:played";
const PLAYBACK_LOCK = "omnyo-plugin-chime-local:playback";
const VISIBLE_LOCK_PREFIX = "omnyo-plugin-chime-local:visible:";
const AUDIO_STATUS_KEY = "omnyo-plugin-chime-local:audio-status";

interface Delivery {
  notification: ChimeNotification;
  config: ChimeConfig;
  soundVersions?: unknown;
}

const soundVersions = new Map<string, string>();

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
  const audio = new Audio(soundUrl(pluginId, soundId));
  audio.volume = volume;
  try {
    await audio.play();
    localStorage.setItem(AUDIO_STATUS_KEY, "active");
  } catch (error) {
    localStorage.setItem(AUDIO_STATUS_KEY, "blocked");
    throw error;
  }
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
  const shell: Window & {
    omnyoDesktop?: { platform?: string };
    omnyoDesktopNotifications?: { presentation?(): Promise<string> };
    omnyo?: { native?: { subscribe?(listener: (event: unknown) => void): () => void } };
  } = window;
  const legacyMac =
    shell.omnyoDesktop?.platform === "macos" &&
    shell.omnyoDesktopNotifications !== undefined &&
    !shell.omnyoDesktopNotifications.presentation;
  const mobile = shell.omnyo?.native;
  let mobileState: "foreground" | "background" = "foreground";
  const unsubscribe = mobile?.subscribe?.((event) => {
    if (!event || typeof event !== "object" || !("type" in event)) return;
    if (event.type === "background") mobileState = "background";
    if (event.type === "resume") mobileState = "foreground";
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

  const attemptAudioActivation = () => {
    if (legacyMac || audioActivationStatus() === "active") return;
    const audio = new Audio(soundUrl(pluginId, "soft-rise"));
    audio.volume = 0;
    void audio
      .play()
      .then(() => localStorage.setItem(AUDIO_STATUS_KEY, "active"))
      .catch(() => localStorage.setItem(AUDIO_STATUS_KEY, "blocked"));
  };

  document.addEventListener("pointerdown", attemptAudioActivation, {
    once: true,
    signal: clientSignal,
  });
  document.addEventListener("keydown", attemptAudioActivation, {
    once: true,
    signal: clientSignal,
  });
  document.addEventListener("visibilitychange", syncPresence, { signal: clientSignal });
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
      syncPresence();
      for (const highlight of highlights.values()) highlight.cancel();
      highlights.clear();
    },
  };
}
