import { useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { experimental_Icon as Icon } from "@omnyo/plugin-sdk/app";
import { age, createdLabel } from "../lib/feed.ts";
import type { RowMark } from "../lib/inbox.ts";
import { subchatAriaLabel, subchatHint } from "../lib/subchat-label.ts";
import { useHint } from "./hint.tsx";
import type { DotKind } from "./state-dot.tsx";

const MINUTE = 60_000;

const listeners = new Set<() => void>();

let now = Date.now();

let timer: ReturnType<typeof setInterval> | null = null;

function subscribe(listener: () => void) {
  listeners.add(listener);

  if (timer === null) {
    now = Date.now();
    timer = setInterval(() => {
      now = Date.now();

      for (const notify of listeners) notify();
    }, MINUTE);
  }

  return () => {
    listeners.delete(listener);

    if (listeners.size === 0 && timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  };
}

function useMinute() {
  return useSyncExternalStore(subscribe, () => now);
}

export function RowAge({ at, verb }: { at: number; verb: string }) {
  const current = useMinute();

  return (
    <time
      className="ct-age"
      dateTime={new Date(at).toISOString()}
      title={`${verb} ${createdLabel(current, at)}`}
    >
      {age(current, at)}
    </time>
  );
}

interface SubChatToggleProps {
  count: number;
  earlier?: number;
  fresh: number;
  expanded: boolean;
  title: string;
  onToggle: () => void;
}

export type RowChipTone = "neutral" | "attention";

interface RowChipProps {
  icon: string;
  label?: string;
  description: string;
  tone?: RowChipTone;
  focusable?: boolean;
}

export function RowChip({
  icon,
  label,
  description,
  tone = "neutral",
  focusable = true,
}: RowChipProps) {
  const { ref, trigger, hint } = useHint<HTMLSpanElement>(description);

  return (
    <span
      ref={ref}
      {...trigger}
      className="ct-meta"
      data-tone={tone}
      data-icon-only={label === undefined ? "" : undefined}
      data-ct-trailing=""
      role="img"
      aria-label={description}
      tabIndex={focusable ? 0 : undefined}
    >
      <Icon name={icon} className="size-3 shrink-0" aria-hidden />
      {label === undefined ? null : <span aria-hidden>{label}</span>}
      {hint}
    </span>
  );
}

export { subchatHint };

export function SubChatToggle({
  count,
  earlier = 0,
  fresh,
  expanded,
  title,
  onToggle,
}: SubChatToggleProps) {
  const { ref, trigger, hint } = useHint<HTMLButtonElement>(
    subchatHint(count, fresh, expanded, earlier),
  );

  return (
    <button
      ref={ref}
      {...trigger}
      type="button"
      className="ct-kids ct-meta"
      data-fresh={fresh > 0}
      aria-label={subchatAriaLabel(count, fresh, expanded, title, earlier)}
      aria-expanded={expanded}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onToggle();
      }}
    >
      {count === earlier ? (
        <Icon
          name={expanded ? "ChevronDown" : "ChevronRight"}
          className="size-3.5 shrink-0"
          aria-hidden
        />
      ) : (
        <>
          <Icon name="Layers" className="size-3 shrink-0" aria-hidden />
          <span className="ct-kids-count">{count - earlier}</span>
        </>
      )}
      {fresh > 0 ? (
        <span
          className="absolute -top-px -right-px size-1.5 rounded-full bg-[var(--attention,var(--foreground))] shadow-[0_0_0_1.5px_var(--sidebar,var(--background))]"
          aria-hidden
        />
      ) : null}
      {hint}
    </button>
  );
}

export function RowAgeSlot({ at, verb }: { at: number; verb: string }) {
  return (
    <span className="ct-age-slot">
      <RowAge at={at} verb={verb} />
    </span>
  );
}

function RowMarkGlyph({ mark }: { mark: RowMark | DotKind }) {
  switch (mark) {
    case "run":
      return (
        <svg className="ctf-row-mark-spin" viewBox="0 0 10 10" aria-hidden>
          <path d="M5 1.2A3.8 3.8 0 1 1 1.2 5" />
        </svg>
      );
    case "failed":
      return <Icon name="AlertCircle" className="size-[15px]" aria-hidden />;
    default:
      return null;
  }
}

const TRAILING_MARKS: ReadonlySet<RowMark | DotKind> = new Set([
  "need",
  "failed",
  "blk",
  "run",
  "stop",
]);

export function RowTrailing({ mark, at }: { mark: RowMark | DotKind | null; at: number }) {
  if (mark === null || !TRAILING_MARKS.has(mark))
    return <RowAgeSlot at={at} verb="Last activity" />;

  return (
    <span className="ctf-row-mark" data-dot={mark} aria-hidden>
      <RowMarkGlyph mark={mark} />
    </span>
  );
}

interface RowRailProps {
  meta?: ReactNode;
  kids: ReactNode;
  action?: ReactNode;
  menu: ReactNode;
}

export function RowRail({ meta = null, kids, action = null, menu }: RowRailProps) {
  return (
    <div
      className="ct-rail"
      data-kids={kids !== null}
      data-action={action !== null ? "true" : undefined}
    >
      {kids === null && meta === null ? null : (
        <span className="ct-rail-kids" data-ct-trailing="">
          {meta}
          {kids}
        </span>
      )}
      <span className="ct-rail-end">
        {action}
        {menu}
      </span>
    </div>
  );
}
