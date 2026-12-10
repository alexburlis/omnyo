import type { ExperimentalAppOpenIntent } from "@omnyo/plugin-sdk/app";
import { PULSE_KEYS, type PulseKey } from "./pulse.ts";

export const LIST_MEMORY_STORAGE_KEY = "omnyo.listMemory.v1";

interface ClickIntentEvent {
  button: number;
  shiftKey: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
}

type ListMemorySlot = {
  scrollTop?: number;
  filter?: string | null;
};

function isPlainObject(value: unknown): value is object {
  return value !== null && value !== undefined && Object.getPrototypeOf(value) === Object.prototype;
}

function readListMemoryMap(): Map<string, ListMemorySlot> {
  const result = new Map<string, ListMemorySlot>();

  if (globalThis.window === undefined) return result;

  try {
    const raw = globalThis.window.sessionStorage.getItem(LIST_MEMORY_STORAGE_KEY);

    if (!raw) return result;

    const parsed: unknown = JSON.parse(raw);

    if (!isPlainObject(parsed)) return result;

    for (const [key, value] of Object.entries(parsed)) {
      if (!isPlainObject(value)) continue;

      const slot: ListMemorySlot = {};

      for (const [field, fieldValue] of Object.entries(value)) {
        if (field === "scrollTop" && Number.isFinite(fieldValue)) {
          slot.scrollTop = Number(fieldValue);
        }

        if (
          field === "filter" &&
          (fieldValue === null || Object.prototype.toString.call(fieldValue) === "[object String]")
        ) {
          slot.filter = fieldValue === null ? null : String(fieldValue);
        }
      }

      result.set(key, slot);
    }

    return result;
  } catch {
    return new Map<string, ListMemorySlot>();
  }
}

export function openIntentFromClick(event: ClickIntentEvent): ExperimentalAppOpenIntent | null {
  if (event.button !== 0 || event.shiftKey) return null;

  if (event.metaKey || event.ctrlKey) return "beside";

  if (event.altKey) return "tab";

  return "here";
}

export function readPulseFilter(scopeKey: string): PulseKey | null {
  const candidate = readListMemoryMap().get(`${scopeKey}:agents`)?.filter ?? null;

  if (candidate === null) return null;

  return PULSE_KEYS.find((key) => key === candidate) ?? null;
}

export function writePulseFilter(scopeKey: string, filter: PulseKey | null): void {
  if (globalThis.window === undefined) return;

  try {
    const map = readListMemoryMap();
    const slotKey = `${scopeKey}:agents`;
    const current = map.get(slotKey);
    const nextEntry: ListMemorySlot = {};

    if (current?.scrollTop !== undefined) {
      nextEntry.scrollTop = current.scrollTop;
    }

    nextEntry.filter = filter;
    map.set(slotKey, nextEntry);

    globalThis.window.sessionStorage.setItem(
      LIST_MEMORY_STORAGE_KEY,
      JSON.stringify(Object.fromEntries(map)),
    );
  } catch {
    return;
  }
}
