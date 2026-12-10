import { useWorkdeskNeedsYouItems } from "./needs-you";
import React, {
  useCallback,
  useEffect,
  useReducer,
  useRef,
  useState,
} from "react";
import {
  definePluginApp,
  experimental_copyToClipboard,
  experimental_useAppNavigate,
  useRealtime,
  useRealtimeConnectionState,
  useRpc,
} from "@omnyo/plugin-sdk/app";
import type { rpcContract, RecordItem } from "./server";
import { Button } from "@omnyo/shared-ui/button";
import { isContainerContextMenuTarget } from "@omnyo/shared-ui/context-menu";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "@omnyo/shared-ui/dialog";
import { Icon } from "@omnyo/shared-ui/icon";
import { ResourceContextMenu } from "@omnyo/shared-ui/resource-list";

type Status = "open" | "snoozed" | "done" | "dismissed" | "all";
type Edit = {
  id: string;
  operation: "done" | "dismiss" | "reopen" | "snooze" | "priority" | "seen";
  priority?: number;
  until?: string;
};
type PresetPeriod = "1" | "24" | "168" | "all";
type WorkWindow =
  | { tag: "preset"; period: PresetPeriod }
  | { tag: "custom"; from: string; to: string };
type LedgerFilter =
  | { tag: "window"; window: WorkWindow }
  | { tag: "important"; restore: WorkWindow };
type ResourceState<T> =
  | { tag: "loading_initial" }
  | { tag: "ready"; data: T }
  | { tag: "reloading"; data: T }
  | { tag: "failed"; data: T | null; error: string }
  | { tag: "retrying"; data: T | null; error: string };
type ResourceEvent<T> =
  | { type: "START" }
  | { type: "SUCCEED"; data: T }
  | { type: "FAIL"; error: string };
type RowMutationState =
  | { tag: "idle" }
  | { tag: "submitting"; requestId: number }
  | { tag: "failed"; error: string };
type RowMutationEvent =
  | { type: "SUBMIT"; requestId: number }
  | { type: "SUCCEED"; requestId: number }
  | { type: "FAIL"; requestId: number; error: string };

const LOCAL_CHANGE = "workdesk:changed";
const OUTCOMES = ["identified", "implemented", "verified", "shipped"] as const;
const PERIOD_OPTIONS: ReadonlyArray<{
  value: PresetPeriod | "custom";
  label: string;
}> = [
  { value: "1", label: "1h" },
  { value: "24", label: "24h" },
  { value: "168", label: "7d" },
  { value: "all", label: "All" },
  { value: "custom", label: "Custom" },
];

function assertNever(value: never): never {
  throw new Error(`Unhandled state/event: ${JSON.stringify(value)}`);
}

function parseStatus(value: string): Status {
  switch (value) {
    case "open":
    case "snoozed":
    case "done":
    case "dismissed":
    case "all":
      return value;
    default:
      return "open";
  }
}

export function transitionResource<T>(
  state: ResourceState<T>,
  event: ResourceEvent<T>,
): ResourceState<T> {
  switch (event.type) {
    case "START":
      switch (state.tag) {
        case "loading_initial":
        case "reloading":
        case "retrying":
          return state;
        case "ready":
          return { tag: "reloading", data: state.data };
        case "failed":
          return { tag: "retrying", data: state.data, error: state.error };
        default:
          return assertNever(state);
      }
    case "SUCCEED":
      return { tag: "ready", data: event.data };
    case "FAIL":
      switch (state.tag) {
        case "loading_initial":
          return { tag: "failed", data: null, error: event.error };
        case "ready":
        case "reloading":
        case "failed":
        case "retrying":
          return { tag: "failed", data: state.data, error: event.error };
        default:
          return assertNever(state);
      }
    default:
      return assertNever(event);
  }
}

function projectResource<T>(state: ResourceState<T>): {
  data: T | null;
  error: string;
  loading: boolean;
} {
  switch (state.tag) {
    case "loading_initial":
      return { data: null, error: "", loading: true };
    case "ready":
      return { data: state.data, error: "", loading: false };
    case "reloading":
      return { data: state.data, error: "", loading: true };
    case "failed":
      return { data: state.data, error: state.error, loading: false };
    case "retrying":
      return { data: state.data, error: state.error, loading: true };
    default:
      return assertNever(state);
  }
}

export function useResource<T>(fetcher: () => Promise<T>) {
  const [state, dispatch] = useReducer(transitionResource<T>, {
    tag: "loading_initial",
  });
  const sequence = useRef(0);
  const mounted = useRef(true);
  const refresh = useCallback(() => {
    const id = ++sequence.current;
    dispatch({ type: "START" });
    return fetcher().then(
      (value) => {
        if (mounted.current && id === sequence.current) {
          dispatch({ type: "SUCCEED", data: value });
        }
      },
      () => {
        if (mounted.current && id === sequence.current) {
          dispatch({
            type: "FAIL",
            error: "Could not load Workdesk. Retry to get current data.",
          });
        }
      },
    );
  }, [fetcher]);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    return () => {
      mounted.current = false;
      sequence.current++;
    };
  }, [refresh]);

  useRealtime("changed", refresh);

  useEffect(() => {
    const update = () => void refresh();
    const visible = () => {
      if (document.visibilityState === "visible") update();
    };
    window.addEventListener(LOCAL_CHANGE, update);
    window.addEventListener("focus", update);
    document.addEventListener("visibilitychange", visible);
    return () => {
      window.removeEventListener(LOCAL_CHANGE, update);
      window.removeEventListener("focus", update);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [refresh]);

  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  const connection = useRealtimeConnectionState();
  const prevConnection = useRef(connection);
  useEffect(() => {
    const previous = prevConnection.current;
    prevConnection.current = connection;
    if (previous !== "connected" && connection === "connected") {
      void refreshRef.current();
    }
  }, [connection]);

  useEffect(() => {
    const timer = setInterval(() => void refresh(), 60_000);
    return () => clearInterval(timer);
  }, [refresh]);

  const projected = projectResource(state);
  return {
    data: projected.data,
    error: projected.error,
    loading: projected.loading,
    refresh,
  };
}
function useOverview() {
  const nav = experimental_useAppNavigate();
  const rpc = useRpc<typeof rpcContract>();
  return useResource(useCallback(() => rpc.call("overview"), [rpc]));
}
function when(value: string) {
  return new Date(value).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}
function day(value: string) {
  return new Date(value).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}
/** Ages read faster than timestamps when you are scanning a stack. */
function age(value: string) {
  const minutes = Math.round((Date.now() - new Date(value).getTime()) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 60 * 36) return `${Math.round(minutes / 60)}h`;
  if (minutes < 60 * 24 * 7) return `${Math.round(minutes / 1440)}d`;
  return day(value);
}
function Chip({
  tone,
  icon,
  children,
}: {
  tone?: "danger" | "warn" | "plain";
  icon?: string;
  children: React.ReactNode;
}) {
  return (
    <span className="wd-chip" data-tone={tone}>
      {icon && <Icon name={icon as never} className="size-3" />}
      {children}
    </span>
  );
}
/** identified → implemented → verified → shipped is a real sequence, so show
 *  how far the work got rather than just naming the last step. */
function Outcome({ outcome }: { outcome: RecordItem["outcome"] }) {
  const reached = OUTCOMES.indexOf(outcome);
  return (
    <span className="wd-chip" data-tone="plain">
      <span className="wd-ladder" aria-hidden="true">
        {OUTCOMES.map((step, i) => (
          <span key={step} data-on={i <= reached} />
        ))}
      </span>
      <span className="capitalize tracking-[0.01em]">{outcome}</span>
    </span>
  );
}
function Select({
  label,
  value,
  quiet,
  disabled,
  onChange,
  children,
}: {
  label: string;
  value: string | number;
  quiet?: boolean;
  disabled?: boolean;
  onChange: (value: string) => void;
  children: React.ReactNode;
}) {
  return (
    <span className={`wd-select${quiet ? " wd-select-quiet" : ""}`}>
      <select
        aria-label={label}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      >
        {children}
      </select>
      <Icon name="ChevronDown" className="size-3" />
    </span>
  );
}
function SourceLinks({
  item,
  onNavigate,
}: {
  item: RecordItem;
  onNavigate?: () => void;
}) {
  const nav = experimental_useAppNavigate();
  return (
    <div className="wd-sources">
      {item.sources.map((s) =>
        s.deleted ? (
          <span key={s.threadId}>
            <Icon name="Archive" className="size-3" />
            Source deleted <em>{s.title}</em>
          </span>
        ) : (
          <button
            key={s.threadId}
            onClick={() => {
              onNavigate?.();
              nav.toThread(s.threadId);
            }}
          >
            <Icon name="MessageSquare" className="size-3" />
            Open chat <em>{s.title}</em>
            {s.archived ? " · archived" : ""}
            <Icon name="ArrowUpRight" className="size-3" />
          </button>
        ),
      )}
    </div>
  );
}
function BriefNotes({ item }: { item: RecordItem }) {
  const notes = [item.details || item.reason, item.evidence].filter(Boolean);
  const lines = notes.flatMap((note) =>
    note
      .split(/\n+/)
      .map((line) => line.replace(/^\s*[-*]\s+/, "").trim())
      .filter(Boolean),
  );
  const preview = lines.slice(0, 3).map((line) => {
    if (line.length <= 110) return line;
    const boundary = line.lastIndexOf(" ", 109);
    return line.slice(0, boundary > 60 ? boundary : 109) + "…";
  });
  const expanded = [
    item.reason,
    item.details,
    item.evidence,
    item.resolution?.evidence,
    item.repo,
  ]
    .filter(Boolean)
    .join("\n");
  return (
    <>
      <ul className="wd-notes">
        {preview.map((line, i) => (
          <li key={i}>{line}</li>
        ))}
      </ul>
      <details className="wd-full-notes">
        <summary>
          {item.approval ? "Full request & evidence" : "Full notes & evidence"}
        </summary>
        <div className="wd-pre">{expanded}</div>
        {item.resolution && <p>Resolved {when(item.resolution.at)}</p>}
      </details>
    </>
  );
}
function transitionRowMutation(
  state: RowMutationState,
  event: RowMutationEvent,
): RowMutationState {
  switch (event.type) {
    case "SUBMIT":
      switch (state.tag) {
        case "idle":
        case "failed":
          return { tag: "submitting", requestId: event.requestId };
        case "submitting":
          return state;
        default:
          return assertNever(state);
      }
    case "SUCCEED":
      switch (state.tag) {
        case "submitting":
          return state.requestId === event.requestId ? { tag: "idle" } : state;
        case "idle":
        case "failed":
          return state;
        default:
          return assertNever(state);
      }
    case "FAIL":
      switch (state.tag) {
        case "submitting":
          return state.requestId === event.requestId
            ? { tag: "failed", error: event.error }
            : state;
        case "idle":
        case "failed":
          return state;
        default:
          return assertNever(state);
      }
    default:
      return assertNever(event);
  }
}

function projectRowMutation(state: RowMutationState): {
  pending: boolean;
  error: string;
} {
  switch (state.tag) {
    case "idle":
      return { pending: false, error: "" };
    case "submitting":
      return { pending: true, error: "" };
    case "failed":
      return { pending: false, error: state.error };
    default:
      return assertNever(state);
  }
}

function projectLedgerQuery(filter: LedgerFilter): {
  importantOnly: boolean;
  since: string | null;
  until: string | null;
} {
  switch (filter.tag) {
    case "important":
      return { importantOnly: true, since: null, until: null };
    case "window":
      switch (filter.window.tag) {
        case "custom":
          return {
            importantOnly: false,
            since: filter.window.from
              ? new Date(filter.window.from).toISOString()
              : null,
            until: filter.window.to
              ? new Date(filter.window.to).toISOString()
              : null,
          };
        case "preset":
          return {
            importantOnly: false,
            since:
              filter.window.period === "all"
                ? null
                : new Date(
                    Date.now() - Number(filter.window.period) * 3600000,
                  ).toISOString(),
            until: null,
          };
        default:
          return assertNever(filter.window);
      }
    default:
      return assertNever(filter);
  }
}

function serializeFilterKey(
  kind: "action" | "work",
  project: string,
  search: string,
  status: Status,
  ledgerFilter: LedgerFilter | null,
): string {
  if (kind === "action" || !ledgerFilter) {
    return JSON.stringify(["action", project, search, status]);
  }
  if (ledgerFilter.tag === "important") {
    return JSON.stringify(["work", project, search, "important"]);
  }
  if (ledgerFilter.window.tag === "preset") {
    return JSON.stringify([
      "work",
      project,
      search,
      "preset",
      ledgerFilter.window.period,
    ]);
  }
  return JSON.stringify([
    "work",
    project,
    search,
    "custom",
    ledgerFilter.window.from,
    ledgerFilter.window.to,
  ]);
}

function RecordRow({
  item,
  refresh,
  onNavigate,
}: {
  item: RecordItem;
  refresh: () => Promise<void>;
  onNavigate?: () => void;
}) {
  const nav = experimental_useAppNavigate();
  const rpc = useRpc<typeof rpcContract>();
  const [mutation, dispatchMutation] = useReducer(transitionRowMutation, {
    tag: "idle",
  });
  const inFlightRef = useRef<number | null>(null);
  const nextRequestIdRef = useRef(0);
  const mountedRef = useRef(true);
  const [snoozeRevision, setSnoozeRevision] = useState<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const runMutation = async (fn: () => Promise<void>, errorMessage: string) => {
    if (inFlightRef.current !== null) return;
    const requestId = ++nextRequestIdRef.current;
    inFlightRef.current = requestId;
    dispatchMutation({ type: "SUBMIT", requestId });
    try {
      await fn();
      if (mountedRef.current && inFlightRef.current === requestId) {
        dispatchMutation({ type: "SUCCEED", requestId });
      }
    } catch {
      if (mountedRef.current && inFlightRef.current === requestId) {
        dispatchMutation({ type: "FAIL", requestId, error: errorMessage });
      }
    } finally {
      if (inFlightRef.current === requestId) {
        inFlightRef.current = null;
      }
    }
  };

  const change = (edit: Edit) =>
    runMutation(async () => {
      await rpc.call("edit", edit);
      window.dispatchEvent(new Event(LOCAL_CHANGE));
      await refresh();
    }, "Could not save this change. Try again.");

  const decide = (choice: "approved" | "declined") =>
    runMutation(async () => {
      await rpc.call("decide", {
        id: item.id,
        revision: item.revision,
        choice,
      });
      window.dispatchEvent(new Event(LOCAL_CHANGE));
      await refresh();
    }, "Could not save. Refresh and review the request.");

  const { pending, error } = projectRowMutation(mutation);
  const priority = item.userPriority ?? item.priority;
  const isAction = item.kind === "action";
  const snooze =
    isAction && item.status === "open" && snoozeRevision === item.revision;
  const overdue = !!item.dueAt && new Date(item.dueAt) < new Date();
  const sleeping =
    !!item.snoozedUntil && new Date(item.snoozedUntil) > new Date();
  const firstLiveSource = item.sources.find((s) => !s.deleted);

  return (
    <ResourceContextMenu
      label={item.summary}
      items={[
        ...(isAction &&
        item.status === "open" &&
        item.approval &&
        !item.decision
          ? [
              {
                label: "Approve",
                icon: "Check" as const,
                disabled: pending,
                onSelect: () => void decide("approved"),
              },
              {
                label: "Decline",
                icon: "X" as const,
                tone: "destructive" as const,
                disabled: pending,
                onSelect: () => void decide("declined"),
              },
            ]
          : isAction && item.status === "open" && !item.approval
            ? [
                {
                  label: "Mark done",
                  icon: "Check" as const,
                  disabled: pending,
                  onSelect: () =>
                    void change({ id: item.id, operation: "done" }),
                },
                {
                  label: "Dismiss",
                  icon: "CircleX" as const,
                  disabled: pending,
                  onSelect: () =>
                    void change({ id: item.id, operation: "dismiss" }),
                },
              ]
            : isAction && !item.decision
              ? [
                  {
                    label: "Reopen",
                    icon: "RotateCcw" as const,
                    disabled: pending,
                    onSelect: () =>
                      void change({ id: item.id, operation: "reopen" }),
                  },
                ]
              : []),
        ...(!isAction && item.important && !item.seenAt
          ? [
              {
                label: "Mark seen",
                icon: "Check" as const,
                disabled: pending,
                onSelect: () => void change({ id: item.id, operation: "seen" }),
              },
            ]
          : []),
        ...(firstLiveSource
          ? [
              {
                label: "Open source chat",
                icon: "MessageSquare" as const,
                onSelect: () => {
                  onNavigate?.();
                  nav.toThread(firstLiveSource.threadId);
                },
              },
            ]
          : []),
        { kind: "separator" },
        {
          label: "Copy summary",
          icon: "Copy",
          onSelect: () =>
            void experimental_copyToClipboard({ text: item.summary }),
        },
        {
          label: "Copy ID",
          icon: "Copy",
          onSelect: () => void experimental_copyToClipboard({ text: item.id }),
        },
      ]}
      shouldOpen={(event) =>
        isContainerContextMenuTarget(event.target, "button")
      }
    >
      <article
        className={isAction ? "wd-row wd-card" : "wd-row wd-entry"}
        data-priority={isAction ? priority : undefined}
        data-outcome={isAction ? undefined : item.outcome}
        data-important={!isAction && item.important ? "true" : undefined}
        data-resolved={isAction && item.status !== "open" ? "true" : undefined}
      >
        {!isAction && (
          <div className="wd-tick">
            <span className="wd-dot" aria-hidden="true" />
            <time dateTime={item.createdAt}>
              {new Date(item.createdAt).toLocaleTimeString(undefined, {
                hour: "2-digit",
                minute: "2-digit",
                hour12: false,
              })}
            </time>
          </div>
        )}
        <div className="flex-1 min-w-0">
          <details>
            <summary>
              <span className="flex items-baseline gap-2 mb-1">
                {isAction && <span className="wd-priority">P{priority}</span>}
                <span className="wd-identity">
                  <b>{item.projectName}</b> / {item.area}
                </span>
                <span className="ml-auto shrink-0 text-[10.5px] text-subtle-foreground tabular-nums">
                  {age(item.createdAt)}
                </span>
              </span>
              <span className="wd-summary">{item.summary}</span>
              <span className="flex flex-wrap gap-1.5 items-center mt-[7px]">
                {item.approval && <Chip icon="MessageQuestion">Approval</Chip>}
                {!isAction && <Outcome outcome={item.outcome} />}
                {item.important && !item.seenAt && (
                  <Chip tone="warn" icon="Star">
                    Important
                  </Chip>
                )}
                {item.dueAt && (
                  <Chip tone={overdue ? "danger" : undefined} icon="Calendar">
                    {overdue ? "Overdue" : "Due"} {when(item.dueAt)}
                  </Chip>
                )}
                {sleeping && (
                  <Chip icon="Clock">
                    Snoozed to {when(item.snoozedUntil!)}
                  </Chip>
                )}
                {isAction && item.status !== "open" && (
                  <Chip icon={item.status === "done" ? "Check" : "CircleX"}>
                    {item.decision
                      ? item.decision.choice === "approved"
                        ? "Approved"
                        : "Declined"
                      : item.status === "done"
                        ? "Done"
                        : "Dismissed"}
                  </Chip>
                )}
                <span className="wd-expand">
                  Details
                  <Icon name="ChevronDown" className="size-3" />
                </span>
              </span>
            </summary>
            <div className="wd-details">
              <BriefNotes item={item} />
              {item.approval && !item.decision && (
                <p className="text-[11px] text-subtle-foreground">
                  Approve sends to chat. Decline only dismisses.
                </p>
              )}
              <SourceLinks item={item} onNavigate={onNavigate} />
              <span className="block text-[10.5px] text-subtle-foreground tabular-nums">
                Recorded {when(item.createdAt)}
                {item.updatedAt !== item.createdAt
                  ? ` · Updated ${when(item.updatedAt)}`
                  : ""}
              </span>
              <div className="wd-controls">
                {isAction && (
                  <>
                    <label>
                      Priority
                      <Select
                        label={`Priority for ${item.summary}`}
                        value={priority}
                        disabled={pending}
                        onChange={(value) =>
                          void change({
                            id: item.id,
                            operation: "priority",
                            priority: Number(value),
                          })
                        }
                      >
                        {[0, 1, 2, 3].map((p) => (
                          <option key={p} value={p}>
                            P{p}
                          </option>
                        ))}
                      </Select>
                    </label>
                    {item.status === "open" ? (
                      <>
                        <button
                          className="wd-action"
                          disabled={pending}
                          aria-expanded={snooze}
                          onClick={() =>
                            setSnoozeRevision((prev) =>
                              prev === item.revision ? null : item.revision,
                            )
                          }
                        >
                          <Icon name="Clock" className="size-3" />
                          Snooze
                        </button>
                        {!item.approval && (
                          <button
                            className="wd-action"
                            disabled={pending}
                            onClick={() =>
                              void change({ id: item.id, operation: "dismiss" })
                            }
                          >
                            <Icon name="CircleX" className="size-3" />
                            Dismiss
                          </button>
                        )}
                      </>
                    ) : !item.decision ? (
                      <button
                        className="wd-action"
                        disabled={pending}
                        onClick={() =>
                          void change({ id: item.id, operation: "reopen" })
                        }
                      >
                        <Icon name="ArrowTurnBackward" className="size-3" />
                        Reopen
                      </button>
                    ) : null}
                  </>
                )}
                {!isAction && item.important && !item.seenAt && (
                  <button
                    className="wd-action"
                    disabled={pending}
                    onClick={() =>
                      void change({ id: item.id, operation: "seen" })
                    }
                  >
                    <Icon name="Check" className="size-3" />
                    Mark seen
                  </button>
                )}
              </div>
              {snooze && (
                <form
                  className="wd-snooze"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const control = e.currentTarget.elements.namedItem("until");
                    if (control instanceof HTMLInputElement && control.value) {
                      void change({
                        id: item.id,
                        operation: "snooze",
                        until: new Date(control.value).toISOString(),
                      });
                    }
                  }}
                >
                  <label>
                    Snooze until
                    <input
                      required
                      name="until"
                      aria-label="Snooze until"
                      type="datetime-local"
                    />
                  </label>
                  <Button size="sm" disabled={pending}>
                    Snooze
                  </Button>
                </form>
              )}
            </div>
          </details>
          {item.decision?.delivery === "unconfirmed" && (
            <p role="alert" className="wd-error">
              {item.decision.choice === "approved" ? "Approval" : "Decline"}{" "}
              saved; delivery unconfirmed. Check the source chat.
            </p>
          )}
          {error && (
            <p role="alert" className="wd-error">
              {error}
            </p>
          )}
        </div>
        {isAction &&
          item.status === "open" &&
          item.approval &&
          !item.decision && (
            <div className="flex flex-col gap-1.5 shrink-0">
              <button
                className="wd-decision"
                disabled={pending}
                aria-label={`Approve: ${item.summary}`}
                title="Approve this request and resume its chat"
                onClick={() => void decide("approved")}
              >
                <Icon name="Check" className="size-3.5" />
                Approve
              </button>
              <button
                className="wd-decision wd-decline"
                disabled={pending}
                aria-label={`Decline: ${item.summary}`}
                title="Dismiss without messaging or resuming the chat"
                onClick={() => void decide("declined")}
              >
                <Icon name="X" className="size-3.5" />
                Decline
              </button>
            </div>
          )}
        {isAction && item.status === "open" && !item.approval && (
          <button
            className="wd-done"
            aria-label={`Complete: ${item.summary}`}
            title="Mark done"
            disabled={pending}
            onClick={() => void change({ id: item.id, operation: "done" })}
          >
            <Icon name="Check" className="size-3.5" />
          </button>
        )}
      </article>
    </ResourceContextMenu>
  );
}

type RecordsProps =
  | {
      kind: "action";
      project: string;
      search?: string;
      status?: Status;
      onNavigate?: () => void;
      refreshKey?: number;
    }
  | {
      kind: "work";
      project: string;
      search?: string;
      ledgerFilter: LedgerFilter;
      onNavigate?: () => void;
      refreshKey?: number;
    };

function Records(props: RecordsProps) {
  const nav = experimental_useAppNavigate();
  const rpc = useRpc<typeof rpcContract>();
  const search = props.search ?? "";
  const status = props.kind === "action" ? (props.status ?? "open") : "open";
  const refreshKey = props.refreshKey ?? 0;
  const workFilter = props.kind === "work" ? props.ledgerFilter : null;
  const currentFilterKey = serializeFilterKey(
    props.kind,
    props.project,
    search,
    status,
    workFilter,
  );
  const [pagination, setPagination] = useState(() => ({
    filterKey: currentFilterKey,
    page: 0,
  }));
  const page = pagination.filterKey === currentFilterKey ? pagination.page : 0;
  const workFilterRef = useRef<LedgerFilter | null>(workFilter);
  workFilterRef.current = workFilter;

  const fetcher = useCallback(() => {
    const activeFilter = workFilterRef.current;
    const projected =
      props.kind === "work" && activeFilter
        ? projectLedgerQuery(activeFilter)
        : { importantOnly: false, since: null, until: null };
    return rpc.call("list", {
      kind: props.kind,
      projectId: props.project,
      search,
      status,
      importantOnly: projected.importantOnly,
      since: projected.since,
      until: projected.until,
      offset: page * 50,
      limit: 50,
    });
  }, [
    rpc,
    props.kind,
    props.project,
    search,
    status,
    currentFilterKey,
    page,
    refreshKey,
  ]);

  const { data, error, loading, refresh } = useResource(fetcher);
  if (error)
    return (
      <div role="alert" className="wd-error">
        {error} <button onClick={() => void refresh()}>Retry</button>
      </div>
    );
  if (!data)
    return (
      <div className="wd-empty" role="status">
        Loading…
      </div>
    );
  const groups: Record<string, RecordItem[]> = {};
  for (const item of data.items) {
    const key =
      props.kind === "work"
        ? `${item.projectName} · ${new Date(item.createdAt).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}`
        : "";
    (groups[key] ??= []).push(item);
  }
  return (
    <div aria-busy={loading}>
      {!data.items.length ? (
        <div className="wd-empty">
          {props.kind === "action" ? (
            <>
              <b>No actions in this view.</b>
            </>
          ) : (
            <>
              <b>No work recorded in this period.</b>
            </>
          )}
        </div>
      ) : (
        Object.entries(groups).map(([group, items]) => (
          <section key={group}>
            {group && <h3 className="wd-group">{group}</h3>}
            <div
              className={
                props.kind === "action"
                  ? "flex flex-col gap-1.5"
                  : "wd-timeline"
              }
            >
              {items.map((item) => (
                <RecordRow
                  key={item.id}
                  item={item}
                  refresh={refresh}
                  onNavigate={props.onNavigate}
                />
              ))}
            </div>
          </section>
        ))
      )}
      {data.total > 50 && (
        <div className="flex gap-2 justify-center items-center text-[11px] text-muted-foreground tabular-nums pt-3.5">
          <Button
            variant="ghost"
            size="sm"
            disabled={!page || loading}
            onClick={() =>
              setPagination({ filterKey: currentFilterKey, page: page - 1 })
            }
          >
            Previous
          </Button>
          <span>
            {page * 50 + 1}–{Math.min((page + 1) * 50, data.total)} of{" "}
            {data.total}
          </span>
          <Button
            variant="ghost"
            size="sm"
            disabled={(page + 1) * 50 >= data.total || loading}
            onClick={() =>
              setPagination({ filterKey: currentFilterKey, page: page + 1 })
            }
          >
            Next
          </Button>
        </div>
      )}
    </div>
  );
}

function WorkdeskPage() {
  const { data, error, refresh } = useOverview();
  const nav = experimental_useAppNavigate();
  const [refreshKey, setRefreshKey] = useState(0);
  const [project, setProject] = useState("");
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<Status>("open");
  const [ledgerFilter, setLedgerFilter] = useState<LedgerFilter>({
    tag: "window",
    window: { tag: "preset", period: "24" },
  });
  const unfiltered = !project && !search && status === "open";
  return (
    <div className="wd-page">
      <div className="wd-container">
        <header className="flex items-start justify-between gap-4 pb-5 mb-5 border-b border-border-seam">
          <div>
            <span className="block font-mono text-[10px] leading-none tracking-[0.22em] uppercase text-subtle-foreground">
              Workdesk
            </span>
            <h1 className="wd-title">
              <b>What needs you.</b> <span>What got done.</span>
            </h1>
            <div className="wd-status">
              <span>
                <b>{data?.open ?? "—"}</b> open
              </span>
              <i>·</i>
              <span className={data?.urgent ? "wd-hot" : ""}>
                <b>{data?.urgent ?? "—"}</b> urgent
              </span>
            </div>
          </div>
          <button
            className="wd-refresh"
            onClick={() => {
              setRefreshKey((v) => v + 1);
              void refresh();
            }}
            aria-label="Refresh Workdesk"
          >
            <Icon name="RotateCcw" className="size-4" />
          </button>
        </header>
        {error && (
          <p role="alert" className="wd-error">
            {error}
          </p>
        )}
        <div className="wd-filters">
          <Select label="Project" value={project} onChange={setProject}>
            <option value="">All projects</option>
            {data?.projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
          <span className="wd-search">
            <Icon name="Search" className="size-3.5" />
            <input
              aria-label="Search actions and work"
              placeholder="Search…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </span>
        </div>
        <section className="wd-section">
          <div className="wd-section-head">
            <h2>
              Your actions
              {unfiltered && (
                <span className="wd-count" data-hot={!!data?.urgent}>
                  {data?.open ?? "—"}
                </span>
              )}
            </h2>
            <Select
              label="Action status"
              quiet
              value={status}
              onChange={(value) => setStatus(parseStatus(value))}
            >
              <option value="open">Open</option>
              <option value="snoozed">Snoozed</option>
              <option value="done">Done</option>
              <option value="dismissed">Dismissed</option>
              <option value="all">All actions</option>
            </Select>
          </div>
          <Records
            refreshKey={refreshKey}
            kind="action"
            project={project}
            search={search}
            status={status}
          />
        </section>
        <section className="wd-section">
          <div className="wd-section-head">
            <h2>Work ledger</h2>
            <div className="wd-segmented">
              {PERIOD_OPTIONS.map(({ value, label }) => {
                const pressed =
                  ledgerFilter.tag === "window" &&
                  (value === "custom"
                    ? ledgerFilter.window.tag === "custom"
                    : ledgerFilter.window.tag === "preset" &&
                      ledgerFilter.window.period === value);
                return (
                  <button
                    key={value}
                    aria-pressed={pressed}
                    onClick={() => {
                      if (value === "custom") {
                        const existing =
                          ledgerFilter.tag === "window"
                            ? ledgerFilter.window
                            : ledgerFilter.restore;
                        setLedgerFilter({
                          tag: "window",
                          window:
                            existing.tag === "custom"
                              ? existing
                              : { tag: "custom", from: "", to: "" },
                        });
                      } else {
                        setLedgerFilter({
                          tag: "window",
                          window: { tag: "preset", period: value },
                        });
                      }
                    }}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>
          <div className="flex justify-between items-center gap-3 text-[11.5px] text-muted-foreground -mt-1 mb-3.5">
            <span>Outcomes, grouped by project.</span>
            <button
              className="wd-toggle"
              aria-pressed={ledgerFilter.tag === "important"}
              onClick={() =>
                setLedgerFilter((prev) =>
                  prev.tag === "window"
                    ? { tag: "important", restore: prev.window }
                    : { tag: "window", window: prev.restore },
                )
              }
            >
              <Icon name="Star" className="size-3" />
              Important
              {data?.important ? (
                <span className="wd-count">{data.important}</span>
              ) : null}
            </button>
          </div>
          {ledgerFilter.tag === "window" &&
            ledgerFilter.window.tag === "custom" && (
              <div className="wd-snooze">
                <label>
                  From
                  <input
                    aria-label="From date"
                    type="datetime-local"
                    value={ledgerFilter.window.from}
                    onChange={(e) => {
                      const from = e.target.value;
                      setLedgerFilter((prev) =>
                        prev.tag === "window" && prev.window.tag === "custom"
                          ? {
                              tag: "window",
                              window: {
                                tag: "custom",
                                from,
                                to: prev.window.to,
                              },
                            }
                          : prev,
                      );
                    }}
                  />
                </label>
                <label>
                  To
                  <input
                    aria-label="To date"
                    type="datetime-local"
                    value={ledgerFilter.window.to}
                    onChange={(e) => {
                      const to = e.target.value;
                      setLedgerFilter((prev) =>
                        prev.tag === "window" && prev.window.tag === "custom"
                          ? {
                              tag: "window",
                              window: {
                                tag: "custom",
                                from: prev.window.from,
                                to,
                              },
                            }
                          : prev,
                      );
                    }}
                  />
                </label>
              </div>
            )}
          <Records
            refreshKey={refreshKey}
            kind="work"
            project={project}
            search={search}
            ledgerFilter={ledgerFilter}
          />
        </section>
        {data && (
          <footer className="wd-footer">
            <span>Since {day(data.startedAt)}</span>
            {data.missing.length > 0 && (
              <details>
                <summary>
                  {data.missing.length}
                  {data.missing.length === 30 ? "+" : ""} chats without a
                  checkpoint
                </summary>
                <ul>
                  {data.missing.map((m) => (
                    <li key={m.threadId}>
                      <button onClick={() => nav.toThread(m.threadId)}>
                        {m.projectName} / {m.title} ↗
                      </button>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </footer>
        )}
      </div>
    </div>
  );
}
const OPEN_ACTIONS_EVENT = "workdesk:open-actions";
function SidebarCount() {
  const { data, error } = useOverview();
  return (
    <span
      className={`wd-sidebar-count${data?.urgent ? " wd-urgent-count" : ""}`}
      aria-label={
        error
          ? "Actions unavailable"
          : `${data?.open ?? "Loading"} open actions`
      }
    >
      {error ? "!" : (data?.open ?? "…")}
    </span>
  );
}
function GlobalDrawer() {
  const [open, setOpen] = useState(false);
  const returnFocus = useRef<HTMLElement | null>(null);
  const nav = experimental_useAppNavigate();
  useEffect(() => {
    const show = () => {
      returnFocus.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      setOpen(true);
    };
    window.addEventListener(OPEN_ACTIONS_EVENT, show);
    return () => window.removeEventListener(OPEN_ACTIONS_EVENT, show);
  }, []);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        className="wd-drawer"
        onCloseAutoFocus={(event) => {
          if (returnFocus.current?.isConnected) {
            event.preventDefault();
            returnFocus.current.focus();
          }
        }}
      >
        <DialogTitle>Your actions</DialogTitle>
        <DialogDescription>
          Only what needs you, across every project.
        </DialogDescription>
        <div className="overflow-auto min-h-[80px] flex-1 -mx-1 px-1 pb-1">
          <Records kind="action" project="" onNavigate={() => setOpen(false)} />
        </div>
        <Button
          variant="outline"
          onClick={() => {
            setOpen(false);
            nav.toPluginPanel("overview");
          }}
        >
          Open Workdesk <Icon name="ArrowUpRight" className="size-4" />
        </Button>
      </DialogContent>
    </Dialog>
  );
}
export default definePluginApp((app) => {
  app.slots.experimental_needsYouSource({
    id: "open-actions",
    useItems: useWorkdeskNeedsYouItems,
  });
  app.slots.navPanel({
    id: "overview",
    title: "Workdesk",
    icon: "ListTodo",
    path: "overview",
    component: WorkdeskPage,
    experimental_sidebarAccessory: SidebarCount,
  });
  app.experimental_sidebarFooter.register({
    kind: "action",
    id: "actions",
    label: "Your actions",
    icon: "ListTodo",
    onActivate: () => {
      window.dispatchEvent(new Event(OPEN_ACTIONS_EVENT));
    },
  });
  app.slots.experimental_appOverlay({
    id: "actions-drawer",
    component: GlobalDrawer,
  });
});
