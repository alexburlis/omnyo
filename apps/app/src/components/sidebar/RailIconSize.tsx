import { atom, useSetAtom, useAtomValue } from "jotai";
import { useEffect, useRef, type CSSProperties } from "react";
import {
  ContextMenuItem,
  ContextMenuSeparator,
} from "@omnyo/shared-ui/context-menu";
import { railIconSizeAtom } from "@/components/plugin/pluginNavSidebarAtoms";

const sizes = [
  { value: 75, label: "Small" },
  { value: 100, label: "Default" },
  { value: 125, label: "Large" },
];

const previewAtom = atom<number | null>(null);

export const railScaleAtom = atom(
  (get) => get(previewAtom) ?? get(railIconSizeAtom),
);

export function RailIconSize() {
  const size = useAtomValue(railScaleAtom);
  const save = useSetAtom(railIconSizeAtom);
  const preview = useSetAtom(previewAtom);
  const dragging = useRef(false);
  useEffect(
    () => () => {
      if (dragging.current) preview(null);
    },
    [preview],
  );

  function commit(value: number) {
    dragging.current = false;
    save(value);
    preview(null);
  }

  return (
    <>
      <ContextMenuSeparator />
      <ContextMenuItem
        className="omnyo-rail-size block h-auto w-56 max-w-full cursor-default px-2.5 py-2"
        textValue="Icon size"
        onSelect={(event) => event.preventDefault()}
        onKeyDown={(event) => {
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
          event.preventDefault();
          commit(
            Math.min(
              125,
              Math.max(75, size + (event.key === "ArrowLeft" ? -1 : 1)),
            ),
          );
        }}
      >
        <div className="flex items-center justify-between font-medium">
          Icon size
          <span className="rounded-md bg-state-hover px-1.5 text-xs text-muted-foreground tabular-nums">
            {size}%
          </span>
        </div>
        <div className="relative my-1 flex h-6 items-center">
          <input
            aria-label="Icon size"
            type="range"
            min={75}
            max={125}
            value={size}
            className="omnyo-rail-slider"
            style={
              { "--rail-progress": `${(size - 75) * 2}%` } as CSSProperties
            }
            onPointerDown={(event) => {
              if (event.button !== 0) return;
              dragging.current = true;
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onChange={(event) => {
              const raw = event.currentTarget.valueAsNumber;

              if (!dragging.current) {
                commit(raw);

                return;
              }

              preview(
                sizes.find((step) => Math.abs(step.value - raw) <= 2)?.value ??
                  raw,
              );
            }}
            onPointerUp={(event) => {
              if (dragging.current) commit(event.currentTarget.valueAsNumber);
            }}
            onLostPointerCapture={() => {
              if (dragging.current) {
                dragging.current = false;
                preview(null);
              }
            }}
          />
          <span className="pointer-events-none absolute left-1/2 size-1 -translate-x-1/2 rounded-full bg-foreground/35" />
        </div>
        <div className="flex justify-between">
          {sizes.map(({ value, label }) => (
            <button
              type="button"
              key={value}
              onClick={() => commit(value)}
              aria-pressed={size === value}
              className="-mx-1.5 rounded-md px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-state-hover hover:text-foreground aria-pressed:bg-primary/10 aria-pressed:font-medium aria-pressed:text-primary"
            >
              {label}
            </button>
          ))}
        </div>
      </ContextMenuItem>
    </>
  );
}
