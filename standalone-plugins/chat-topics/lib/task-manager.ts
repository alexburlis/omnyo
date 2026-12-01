import { useSyncExternalStore } from "react";
import { z } from "zod";
import { readStored, writeStored } from "./storage.ts";
import type { TaskUsage } from "./use-task-usage.ts";

export type PopoverOpenTrigger = "hover" | "touch";

export type PopoverState =
  | { kind: "closed" }
  | { kind: "pending-open"; trigger: PopoverOpenTrigger }
  | { kind: "open" }
  | { kind: "pending-close" }
  | { kind: "exiting"; frozenUsage: TaskUsage };

export type PopoverEvent =
  | { type: "HOVER_ENTER" }
  | { type: "HOVER_LEAVE"; compact: boolean }
  | { type: "TOUCH_HOLD_START" }
  | { type: "TOUCH_HOLD_CANCEL" }
  | { type: "OPEN_TIMER_FIRED" }
  | { type: "OPEN_IMMEDIATE" }
  | { type: "CANCEL_CLOSE" }
  | { type: "CLOSE_TIMER_FIRED"; keepOpen: boolean; frozenUsage: TaskUsage }
  | { type: "CLOSE_IMMEDIATE"; compact: boolean; frozenUsage: TaskUsage }
  | { type: "EXIT_DONE" };

function assertNever(value: never): never {
  throw new Error(`Unhandled state/event: ${JSON.stringify(value)}`);
}

export function transitionPopover(state: PopoverState, event: PopoverEvent): PopoverState {
  switch (event.type) {
    case "HOVER_ENTER":
      switch (state.kind) {
        case "closed":
        case "exiting":
          return { kind: "pending-open", trigger: "hover" };
        case "pending-open":
          return state.trigger === "hover" ? state : { kind: "pending-open", trigger: "hover" };
        case "open":
          return state;
        case "pending-close":
          return { kind: "open" };
        default:
          return assertNever(state);
      }

    case "HOVER_LEAVE":
      if (event.compact) return state.kind === "pending-open" ? { kind: "closed" } : state;

      switch (state.kind) {
        case "pending-open":
          return { kind: "closed" };
        case "open":
          return { kind: "pending-close" };
        case "closed":
        case "pending-close":
        case "exiting":
          return state;
        default:
          return assertNever(state);
      }

    case "TOUCH_HOLD_START":
      switch (state.kind) {
        case "closed":
        case "exiting":
          return { kind: "pending-open", trigger: "touch" };
        case "pending-open":
          return state.trigger === "touch" ? state : { kind: "pending-open", trigger: "touch" };
        case "open":
        case "pending-close":
          return state;
        default:
          return assertNever(state);
      }

    case "TOUCH_HOLD_CANCEL":
      return state.kind === "pending-open" && state.trigger === "touch"
        ? { kind: "closed" }
        : state;
    case "OPEN_TIMER_FIRED":
      return state.kind === "pending-open" ? { kind: "open" } : state;
    case "OPEN_IMMEDIATE":
      return state.kind === "open" ? state : { kind: "open" };
    case "CANCEL_CLOSE":
      return state.kind === "pending-close" ? { kind: "open" } : state;
    case "CLOSE_TIMER_FIRED":
      if (state.kind !== "pending-close") return state;

      return event.keepOpen
        ? { kind: "open" }
        : { kind: "exiting", frozenUsage: event.frozenUsage };
    case "CLOSE_IMMEDIATE":
      switch (state.kind) {
        case "closed":
          return state;
        case "pending-open":
          return { kind: "closed" };
        case "open":
        case "pending-close":
          return event.compact
            ? { kind: "closed" }
            : { kind: "exiting", frozenUsage: event.frozenUsage };
        case "exiting":
          return event.compact ? { kind: "closed" } : state;
        default:
          return assertNever(state);
      }

    case "EXIT_DONE":
      return state.kind === "exiting" ? { kind: "closed" } : state;
    default:
      return assertNever(event);
  }
}

const KEY = "chat-topics:task-manager";

const listeners = new Set<() => void>();

let enabled = readStored(KEY, z.boolean(), false);

let footerHosts = 0;

let lists = 0;

function notify() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

export function setTaskManager(next: boolean) {
  enabled = next;
  writeStored(KEY, next);
  notify();
}

export function useTaskManager() {
  return useSyncExternalStore(
    subscribe,
    () => enabled,
    () => false,
  );
}

export function hostTaskManagerFooter() {
  footerHosts += 1;
  notify();

  return () => {
    footerHosts -= 1;
    notify();
  };
}

export function useTaskManagerFooter() {
  return useSyncExternalStore(
    subscribe,
    () => footerHosts > 0,
    () => false,
  );
}

export function mountTaskManagerList() {
  lists += 1;
  notify();

  return () => {
    lists -= 1;
    notify();
  };
}

export function useTaskManagerList() {
  return useSyncExternalStore(
    subscribe,
    () => lists > 0,
    () => false,
  );
}
