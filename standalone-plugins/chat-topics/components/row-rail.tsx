import { createContext, useContext, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import {
  experimental_Icon as Icon,
  experimental_ProviderIcon as ProviderIcon,
  experimental_useProviders,
  type PluginSidebarThread,
} from "@omnyo/plugin-sdk/app";
import { age, createdLabel } from "../lib/feed.ts";
import { replacesAge, type RowMark } from "../lib/inbox.ts";
import { subchatAriaLabel, subchatHint } from "../lib/subchat-label.ts";
import { MachinePlatformIcon, PLATFORM_LABELS } from "@omnyo/shared-ui/machine-platform-icon";
import { StatusDot } from "@omnyo/shared-ui/status-dot";
import { ChipHint } from "./hint.tsx";
import type { DotKind } from "./state-dot.tsx";

const MINUTE = 60_000;

const listeners = new Set<() => void>();

let now = Date.now();

let timer: ReturnType<typeof setInterval> | null = null;

function notifyAll() {
  now = Date.now();

  for (const notify of listeners) notify();
}

function isDocumentHidden() {
  return (
    typeof document !== "undefined" && (document.hidden || document.visibilityState === "hidden")
  );
}

function syncTimer() {
  if (timer !== null) {
    clearInterval(timer);
    timer = null;
  }

  if (listeners.size > 0 && !isDocumentHidden()) {
    notifyAll();
    timer = setInterval(notifyAll, MINUTE);
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);

  if (listeners.size === 1) {
    syncTimer();

    if (typeof document !== "undefined") document.addEventListener("visibilitychange", syncTimer);
  }

  return () => {
    listeners.delete(listener);

    if (listeners.size === 0) {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }

      if (typeof document !== "undefined")
        document.removeEventListener("visibilitychange", syncTimer);
    }
  };
}

function useMinute() {
  return useSyncExternalStore(subscribe, () => now);
}

export const ViewerHostIdContext = createContext<string | null>(null);

function useRemoteMachine({ host }: PluginSidebarThread) {
  const localHostId = useContext(ViewerHostIdContext);

  return localHostId && host?.id && host.id !== localHostId ? host : null;
}

export function RemoteMachineIcon({ thread }: { thread: PluginSidebarThread }) {
  const machine = useRemoteMachine(thread);

  if (!machine) return null;
  const { name, platform } = machine;

  const label =
    platform && platform !== "unknown" ? `${name} · ${PLATFORM_LABELS[platform]}` : name;

  return (
    <span className="ct-remote-machine" role="img" aria-label={label} title={label}>
      {platform && platform !== "unknown" ? (
        <MachinePlatformIcon platform={platform} className="size-3.5" />
      ) : (
        <Icon name="Laptop" className="size-3.5" aria-hidden />
      )}
      <span className="ct-remote-name text-2xs">{name}</span>
    </span>
  );
}

export function RunContext({ thread }: { thread: PluginSidebarThread }) {
  const { providers } = experimental_useProviders();
  const machine = useRemoteMachine(thread)?.name;
  const provider = providers.find((item) => item.id === thread.providerId);
  const agent = provider?.displayName ?? thread.providerId;
  const branch = thread.environment?.branchName;
  const label = [agent, branch, machine].filter(Boolean).join(" · ");

  return (
    <span className="ct-run-context text-2xs" title={label}>
      <span className="ct-run-agent">
        <ProviderIcon
          providerKind="agent"
          provider={provider ?? { id: thread.providerId }}
          className="size-3"
          aria-hidden
        />
        <span className="truncate">{agent}</span>
      </span>
      {branch ? (
        <span className="ct-run-branch">
          <Icon name="GitBranch" className="size-3 shrink-0" aria-hidden />
          <span className="truncate">{branch}</span>
        </span>
      ) : null}
      {machine ? <span className="truncate">{machine}</span> : null}
    </span>
  );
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
  return (
    <ChipHint text={description}>
      <span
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
      </span>
    </ChipHint>
  );
}

export { subchatHint };

export function SubChatToggle({
  count,
  earlier = 0,
  expanded,
  title,
  onToggle,
}: SubChatToggleProps) {
  return (
    <ChipHint text={subchatHint(count, expanded, earlier)}>
      <button
        type="button"
        className="ct-kids ct-meta"
        aria-label={subchatAriaLabel(count, expanded, title, earlier)}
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
      </button>
    </ChipHint>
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
    case "need":
      return <StatusDot tone="warning" />;
    case "failed":
      return <StatusDot tone="error" />;
    case "wait":
    case "que":
      return <StatusDot tone="pending" />;
    default:
      return null;
  }
}

export function RowTrailing({ mark, at }: { mark: RowMark | DotKind | null; at: number }) {
  if (mark === "run") return null;

  if (!replacesAge(mark)) return <RowAgeSlot at={at} verb="Last activity" />;

  return (
    <span className="ctf-row-mark" data-dot={mark} aria-hidden>
      <RowMarkGlyph mark={mark} />
    </span>
  );
}

interface RowRailProps {
  lead?: ReactNode;
  meta?: ReactNode;
  kids: ReactNode;
  action?: ReactNode;
  menu: ReactNode;
}

export function RowRail({ lead = null, meta = null, kids, action = null, menu }: RowRailProps) {
  return (
    <div
      className="ct-rail"
      data-kids={kids !== null}
      data-action={action !== null ? "true" : undefined}
    >
      {lead === null ? null : <span className="ct-rail-lead">{lead}</span>}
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
