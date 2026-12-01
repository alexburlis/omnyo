import { useCallback, useEffect, useState } from "react";
import type { DragEvent } from "react";
import type { DropPlace, InboxSectionKey } from "../lib/inbox-order.ts";

export interface SectionDrop {
  key: InboxSectionKey;
  place: DropPlace;
}

export type SectionDragState =
  | { kind: "idle" }
  | { kind: "dragging"; key: InboxSectionKey; drop: SectionDrop | null };

export type SectionDragEvent =
  | { type: "START"; key: InboxSectionKey }
  | { type: "OVER"; key: InboxSectionKey; place: DropPlace }
  | { type: "END" };

function assertNever(value: never): never {
  throw new Error(`Unhandled state/event: ${JSON.stringify(value)}`);
}

export function transitionSectionDrag(
  state: SectionDragState,
  event: SectionDragEvent,
): SectionDragState {
  switch (event.type) {
    case "START":
      return { kind: "dragging", key: event.key, drop: null };
    case "OVER":
      if (state.kind !== "dragging") return state;

      if (state.drop?.key === event.key && state.drop.place === event.place) return state;

      return { kind: "dragging", key: state.key, drop: { key: event.key, place: event.place } };
    case "END":
      return state.kind === "idle" ? state : { kind: "idle" };
    default:
      return assertNever(event);
  }
}

function placeOf(event: DragEvent<HTMLElement>): DropPlace {
  const box = event.currentTarget.getBoundingClientRect();

  return event.clientY < box.top + box.height / 2 ? "before" : "after";
}

export function useSectionDrag(
  enabled: boolean,
  move: (moved: InboxSectionKey, target: InboxSectionKey, place: DropPlace) => void,
) {
  const [state, setState] = useState<SectionDragState>({ kind: "idle" });

  useEffect(() => {
    if (!enabled) setState((current) => transitionSectionDrag(current, { type: "END" }));
  }, [enabled]);

  const end = useCallback(() => {
    setState((current) => transitionSectionDrag(current, { type: "END" }));
  }, []);

  const active = enabled && state.kind === "dragging" ? state : null;

  const heading = (key: InboxSectionKey, label: string) =>
    enabled
      ? {
          draggable: true,
          title: `Drag to move ${label}`,
          "data-dragging": active?.key === key ? "" : undefined,
          onDragStart: (event: DragEvent<HTMLElement>) => {
            event.dataTransfer.effectAllowed = "move";
            event.dataTransfer.setData("text/plain", label);
            setState((current) => transitionSectionDrag(current, { type: "START", key }));
          },
          onDragEnd: end,
        }
      : {};

  const section = (key: InboxSectionKey) =>
    active === null
      ? {}
      : {
          "data-drop":
            active.drop?.key === key && active.key !== key ? active.drop.place : undefined,
          onDragOver: (event: DragEvent<HTMLElement>) => {
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
            const place = placeOf(event);
            setState((current) => transitionSectionDrag(current, { type: "OVER", key, place }));
          },
          onDrop: (event: DragEvent<HTMLElement>) => {
            event.preventDefault();
            move(active.key, key, placeOf(event));
            end();
          },
        };

  return { heading, section };
}
