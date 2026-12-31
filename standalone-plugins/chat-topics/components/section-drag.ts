import { useCallback, useEffect, useState } from "react";
import type { DragEvent } from "react";
import type { DropPlace } from "../lib/inbox-order.ts";

export interface SectionDrop<Key extends string> {
  key: Key;
  place: DropPlace;
}

export type SectionDragState<Key extends string> =
  | { kind: "idle" }
  | { kind: "dragging"; key: Key; drop: SectionDrop<Key> | null };

export type SectionDragEvent<Key extends string> =
  | { type: "START"; key: Key }
  | { type: "OVER"; key: Key; place: DropPlace }
  | { type: "LEAVE"; key: Key }
  | { type: "END" };

function assertNever(value: never): never {
  throw new Error(`Unhandled state/event: ${JSON.stringify(value)}`);
}

export function transitionSectionDrag<Key extends string>(
  state: SectionDragState<Key>,
  event: SectionDragEvent<Key>,
): SectionDragState<Key> {
  switch (event.type) {
    case "START":
      return { kind: "dragging", key: event.key, drop: null };
    case "OVER":
      if (state.kind !== "dragging") return state;

      if (state.drop?.key === event.key && state.drop.place === event.place) return state;

      return { kind: "dragging", key: state.key, drop: { key: event.key, place: event.place } };
    case "LEAVE":
      return state.kind === "dragging" && state.drop?.key === event.key
        ? { ...state, drop: null }
        : state;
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

export function useSectionDrag<Key extends string>(
  enabled: boolean,
  move: (moved: Key, target: Key, place: DropPlace) => void,
) {
  const [state, setState] = useState<SectionDragState<Key>>({ kind: "idle" });

  useEffect(() => {
    if (!enabled) setState((current) => transitionSectionDrag(current, { type: "END" }));
  }, [enabled]);

  const end = useCallback(() => {
    setState((current) => transitionSectionDrag(current, { type: "END" }));
  }, []);

  const active = enabled && state.kind === "dragging" ? state : null;

  const heading = (key: Key, label: string) =>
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

  const section = (key: Key) =>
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
          onDragLeave: (event: DragEvent<HTMLElement>) => {
            if (
              event.relatedTarget instanceof Node &&
              event.currentTarget.contains(event.relatedTarget)
            )
              return;
            setState((current) => transitionSectionDrag(current, { type: "LEAVE", key }));
          },
          onDrop: (event: DragEvent<HTMLElement>) => {
            event.preventDefault();
            move(active.key, key, active.drop?.key === key ? active.drop.place : placeOf(event));
            end();
          },
        };

  return { heading, section };
}
