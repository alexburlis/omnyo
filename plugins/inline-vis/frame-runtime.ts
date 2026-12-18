import { useEffect, useState, type RefObject } from "react";

type FrameMessageHandler = (data: unknown) => void;

const frameHandlers = new Map<MessageEventSource, FrameMessageHandler>();

function dispatchFrameMessage(event: MessageEvent): void {
  if (event.source === null) return;
  const handler = frameHandlers.get(event.source);

  if (typeof handler === "function") handler(event.data);
}

export function listenToFrame(
  source: Window,
  handler: FrameMessageHandler,
): () => void {
  if (frameHandlers.size === 0) {
    window.addEventListener("message", dispatchFrameMessage);
  }

  frameHandlers.set(source, handler);

  return () => {
    if (frameHandlers.get(source) === handler) frameHandlers.delete(source);

    if (frameHandlers.size === 0) {
      window.removeEventListener("message", dispatchFrameMessage);
    }
  };
}

export const FRAME_MOUNT_MARGIN = "100% 0px";

export function maxIdleFrames(): number {
  return typeof window.matchMedia === "function" &&
    window.matchMedia("(pointer: coarse)").matches
    ? 2
    : 6;
}

interface FrameSlot {
  setLive(live: boolean): void;
  live: boolean;
}

const slots = new Map<Element, FrameSlot>();

const idleSlots = new Set<FrameSlot>();

const observers = new Map<
  Element | null,
  { observer: IntersectionObserver; targets: number }
>();

function scrollRootOf(element: Element): Element | null {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const { overflowY } = window.getComputedStyle(node);

    if (
      overflowY === "auto" ||
      overflowY === "scroll" ||
      overflowY === "overlay"
    ) {
      return node;
    }
  }

  return null;
}

function setSlotLive(slot: FrameSlot, live: boolean): void {
  if (slot.live === live) return;
  slot.live = live;
  slot.setLive(live);
}

function evictIdleFrames(): void {
  const limit = maxIdleFrames();

  for (const slot of idleSlots) {
    if (idleSlots.size <= limit) break;
    idleSlots.delete(slot);
    setSlotLive(slot, false);
  }
}

function onIntersection(entries: IntersectionObserverEntry[]): void {
  for (const entry of entries) {
    const slot = slots.get(entry.target);

    if (slot === undefined) continue;

    if (entry.isIntersecting) {
      idleSlots.delete(slot);
      setSlotLive(slot, true);
    } else if (slot.live) {
      idleSlots.delete(slot);
      idleSlots.add(slot);
    }
  }

  evictIdleFrames();
}

function observerFor(root: Element | null) {
  let entry = observers.get(root);

  if (entry === undefined) {
    entry = {
      observer: new IntersectionObserver(onIntersection, {
        root,
        rootMargin: FRAME_MOUNT_MARGIN,
      }),
      targets: 0,
    };
    observers.set(root, entry);
  }

  return entry;
}

export function observeFrameSlot(
  element: Element,
  setLive: (live: boolean) => void,
): () => void {
  const root = scrollRootOf(element);
  const entry = observerFor(root);
  const slot: FrameSlot = { setLive, live: false };
  slots.set(element, slot);
  entry.targets += 1;
  entry.observer.observe(element);

  return () => {
    entry.observer.unobserve(element);
    entry.targets -= 1;

    if (entry.targets === 0) {
      entry.observer.disconnect();
      observers.delete(root);
    }

    slots.delete(element);
    idleSlots.delete(slot);
  };
}

const canObserve = () => typeof IntersectionObserver === "function";

export function useFrameLive(ref: RefObject<Element | null>): boolean {
  const [live, setLive] = useState(() => !canObserve());

  useEffect(() => {
    const element = ref.current;

    if (element === null || !canObserve()) return;

    return observeFrameSlot(element, setLive);
  }, [ref]);

  return live;
}

const FRAME_HEIGHTS_STORAGE_KEY = "omnyo.inline-vis.frame-heights.v1";

const MAX_REMEMBERED_FRAME_HEIGHTS = 200;

const PERSIST_DELAY_MS = 1_000;

let rememberedHeights: Map<string, number> | null = null;

let persistTimer: ReturnType<typeof setTimeout> | null = null;

function isStoredFrameHeight(entry: unknown): entry is [string, number] {
  return (
    Array.isArray(entry) &&
    entry.length === 2 &&
    typeof entry[0] === "string" &&
    typeof entry[1] === "number" &&
    Number.isFinite(entry[1])
  );
}

function readStoredHeights(): [string, number][] {
  try {
    const stored = window.localStorage.getItem(FRAME_HEIGHTS_STORAGE_KEY);
    const parsed: unknown = stored === null ? [] : JSON.parse(stored);

    return Array.isArray(parsed) ? parsed.filter(isStoredFrameHeight) : [];
  } catch {
    return [];
  }
}

function heights(): Map<string, number> {
  rememberedHeights ??= new Map(
    readStoredHeights().slice(-MAX_REMEMBERED_FRAME_HEIGHTS),
  );

  return rememberedHeights;
}

const changedHeights = new Map<string, number>();

export function flushFrameHeights(): void {
  if (persistTimer !== null) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }

  if (changedHeights.size === 0) return;

  const merged = new Map(readStoredHeights());

  for (const [key, height] of changedHeights) {
    merged.delete(key);
    merged.set(key, height);
  }

  changedHeights.clear();

  try {
    window.localStorage.setItem(
      FRAME_HEIGHTS_STORAGE_KEY,
      JSON.stringify([...merged].slice(-MAX_REMEMBERED_FRAME_HEIGHTS)),
    );
  } catch {}
}

let flushOnHide = false;

function schedulePersist(): void {
  if (!flushOnHide) {
    flushOnHide = true;
    window.addEventListener("pagehide", flushFrameHeights);
  }

  persistTimer ??= setTimeout(flushFrameHeights, PERSIST_DELAY_MS);
}

export function rememberedFrameHeight(key: string): number | undefined {
  return heights().get(key);
}

export function rememberFrameHeight(key: string, height: number): void {
  const remembered = heights();

  if (remembered.get(key) === height) return;
  remembered.delete(key);
  remembered.set(key, height);
  changedHeights.set(key, height);

  for (const oldest of remembered.keys()) {
    if (remembered.size <= MAX_REMEMBERED_FRAME_HEIGHTS) break;
    remembered.delete(oldest);
  }

  schedulePersist();
}
