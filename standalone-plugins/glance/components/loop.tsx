import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import {
  experimental_copyToClipboard,
  experimental_Icon as Icon,
  useSdk,
} from "@omnyo/plugin-sdk/app";
import { Button } from "@omnyo/shared-ui/button";
import { isContainerContextMenuTarget } from "@omnyo/shared-ui/context-menu";
import { FIELD_FOCUS_RING_CLASS } from "@omnyo/shared-ui/focus-ring";
import { ResourceContextMenu } from "@omnyo/shared-ui/resource-list";

const loopSchema = z.object({
  prompt: z.string(),
  intervalMs: z.number(),
  nextAtMs: z.number().nullable(),
  iterations: z.number(),
  maxIterations: z.number().nullable(),
});

const stateSchema = z.object({ loop: loopSchema.nullable() });

export type ChatLoop = z.infer<typeof loopSchema>;

const pollMs = 30_000;

export function formatDuration(ms: number): string {
  if (ms >= 86_400_000) return `${Math.round(ms / 86_400_000)}d`;

  if (ms >= 3_600_000) return `${Math.round(ms / 3_600_000)}h`;

  if (ms >= 60_000) return `${Math.round(ms / 60_000)}m`;

  return `${Math.max(0, Math.round(ms / 1_000))}s`;
}

export function loopCountdown(loop: ChatLoop, now: number): string {
  return loop.nextAtMs === null ? "checking" : formatDuration(loop.nextAtMs - now);
}

export interface LoopSource {
  loop: ChatLoop | null;
  now: number;
  refresh: () => Promise<void>;
  stop: () => Promise<void>;
  edit: (prompt: string) => Promise<void>;
}

type LoopFetchState =
  | { kind: "idle"; threadId: string; loop: ChatLoop | null }
  | { kind: "loading"; threadId: string; loop: ChatLoop | null; generation: number }
  | { kind: "ready"; threadId: string; loop: ChatLoop | null };

export function useChatLoop(threadId: string): LoopSource {
  const sdk = useSdk();

  const [fetchState, setFetchState] = useState<LoopFetchState>(() => ({
    kind: "idle",
    threadId,
    loop: null,
  }));

  const [now, setNow] = useState(() => Date.now());
  const generationRef = useRef(0);
  const mountedRef = useRef(false);

  const loop = fetchState.threadId === threadId ? fetchState.loop : null;
  const hasLoop = loop !== null;
  const nextAtMs = loop?.nextAtMs ?? null;

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
      generationRef.current += 1;
    };
  }, [threadId]);

  const call = useCallback(
    async (method: string, extra: { prompt?: string } = {}) => {
      const generation = ++generationRef.current;

      setFetchState((previous) => ({
        kind: "loading",
        threadId,
        loop: previous.threadId === threadId ? previous.loop : null,
        generation,
      }));

      const state = await sdk.plugins.callRpc({
        pluginId: "pursue",
        method,
        input: { threadId, ...extra },
        outputSchema: stateSchema,
      });

      if (!mountedRef.current || generation !== generationRef.current) return;

      setFetchState({ kind: "ready", threadId, loop: state.loop });
    },
    [sdk, threadId],
  );

  const refresh = useCallback(() => {
    const generation = generationRef.current + 1;

    return call("pursue_state").catch(() => {
      if (!mountedRef.current || generation !== generationRef.current) return;
      setFetchState({ kind: "ready", threadId, loop: null });
    });
  }, [call, threadId]);

  useEffect(() => {
    void refresh();

    const timer = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      void refresh();
    }, pollMs);

    const onVisibilityChange = () => {
      if (!document.hidden) void refresh();
    };

    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [refresh]);

  useEffect(() => {
    if (!hasLoop) return;

    let timer: ReturnType<typeof setTimeout> | null = null;

    const clearTimer = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };

    const schedule = (currentMs: number) => {
      clearTimer();

      if (typeof document !== "undefined" && document.hidden) return;

      const delayMs =
        nextAtMs === null
          ? 60_000
          : nextAtMs - currentMs < 60_000
            ? 1_000
            : Math.min(60_000, Math.max(1_000, nextAtMs - currentMs - 59_000));

      timer = setTimeout(() => {
        timer = null;
        const tickMs = Date.now();
        setNow(tickMs);
        schedule(tickMs);
      }, delayMs);
    };

    const onVisibilityChange = () => {
      if (document.hidden) {
        clearTimer();

        return;
      }

      const tickMs = Date.now();
      setNow(tickMs);
      schedule(tickMs);
    };

    schedule(Date.now());
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      clearTimer();
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [hasLoop, nextAtMs]);

  return {
    loop,
    now,
    refresh,
    stop: () => call("pursue_clear_loop"),
    edit: (prompt) => call("pursue_edit_loop", { prompt }),
  };
}

export function intervalLabel(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));

  if (minutes % 1440 === 0) return minutes === 1440 ? "every day" : `every ${minutes / 1440} days`;

  if (minutes % 60 === 0) return minutes === 60 ? "every hour" : `every ${minutes / 60} hours`;

  return minutes === 1 ? "every minute" : `every ${minutes} min`;
}

export function LoopBadge({ loop, now }: { loop: ChatLoop; now: number }) {
  const countdown = loopCountdown(loop, now);

  return (
    <span
      data-glance-loop=""
      title={
        loop.nextAtMs === null
          ? "Loop: checking now"
          : `Loop: wakes this chat again in ${countdown}`
      }
      className="inline-flex shrink-0 items-center gap-1 border-l border-border pl-2 font-medium text-foreground tabular-nums"
    >
      <Icon name="Repeat" className="size-3.5" aria-hidden="true" />
      <span>{countdown}</span>
    </span>
  );
}

type LoopEditorState =
  | { kind: "viewing"; error: string | null }
  | { kind: "stopping" }
  | { kind: "editing"; draft: string; error: string | null }
  | { kind: "saving"; draft: string };

export function LoopSection({ source }: { source: LoopSource }) {
  const [editor, setEditor] = useState<LoopEditorState>({ kind: "viewing", error: null });
  const inFlightRef = useRef(false);
  const mountedRef = useRef(false);
  const { loop, now } = source;

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
    };
  }, []);

  if (loop === null) return null;

  const busy = editor.kind === "stopping" || editor.kind === "saving";

  const stopLoop = () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setEditor({ kind: "stopping" });

    void source
      .stop()
      .then(
        () => {
          if (mountedRef.current) setEditor({ kind: "viewing", error: null });
        },
        () => {
          if (mountedRef.current)
            setEditor({ kind: "viewing", error: "Could not stop the loop. Try again." });
        },
      )
      .finally(() => {
        inFlightRef.current = false;
      });
  };

  const saveEdit = (trimmed: string, draft: string) => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setEditor({ kind: "saving", draft });

    void source
      .edit(trimmed)
      .then(
        () => {
          if (mountedRef.current) setEditor({ kind: "viewing", error: null });
        },
        () => {
          if (mountedRef.current)
            setEditor({ kind: "editing", draft, error: "Could not save the loop. Try again." });
        },
      )
      .finally(() => {
        inFlightRef.current = false;
      });
  };

  const checks = `${loop.iterations} check${loop.iterations === 1 ? "" : "s"}${loop.maxIterations === null ? "" : ` of ${loop.maxIterations}`}`;

  const next =
    loop.nextAtMs === null ? "Checking now" : `Next check in ${loopCountdown(loop, now)}`;

  const editing = editor.kind === "editing" || editor.kind === "saving";
  const trimmed = editing ? editor.draft.trim() : "";

  const error = editor.kind === "viewing" || editor.kind === "editing" ? editor.error : null;

  return (
    <ResourceContextMenu
      label="Loop actions"
      disabled={editing}
      items={[
        {
          label: "Edit prompt",
          icon: "Edit",
          disabled: busy,
          onSelect: () => setEditor({ kind: "editing", draft: loop.prompt, error: null }),
        },
        {
          label: "Copy prompt",
          icon: "Copy",
          onSelect: () => void experimental_copyToClipboard({ text: loop.prompt }),
        },
        { kind: "separator" },
        {
          label: "Stop loop",
          tone: "destructive",
          disabled: busy,
          onSelect: stopLoop,
        },
      ]}
      shouldOpen={(event) => isContainerContextMenuTarget(event.target)}
    >
      <section
        aria-label="Loop"
        className="mt-3 rounded-xl border border-border bg-surface-recessed p-3"
      >
        <div className="flex min-w-0 items-start gap-2.5">
          <span
            aria-hidden="true"
            className="grid size-7 shrink-0 place-items-center rounded-full bg-timeline-accent/10 text-timeline-accent"
          >
            <Icon name="Repeat" className="size-3.5" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium leading-5">Loop</p>
            <p className="text-xs leading-5 text-muted-foreground">
              {`Wakes this chat with the prompt below ${intervalLabel(loop.intervalMs)}, and less often while nothing changes.`}
            </p>
            <p className="text-xs leading-5 text-muted-foreground tabular-nums">{`${next} · ${checks}`}</p>
          </div>
        </div>
        {editing ? (
          <textarea
            aria-label="Loop prompt"
            value={editor.draft}
            disabled={busy}
            rows={4}
            onChange={(event) => {
              if (editor.kind === "editing")
                setEditor({ kind: "editing", draft: event.target.value, error: editor.error });
            }}
            className={`mt-2.5 w-full resize-y rounded-md border border-border bg-surface-raised px-2.5 py-1.5 text-xs leading-5 ${FIELD_FOCUS_RING_CLASS}`}
          />
        ) : (
          <p
            className="mt-2.5 line-clamp-3 break-words border-l-2 border-border pl-2.5 text-xs leading-5 text-foreground"
            title={loop.prompt}
          >
            {loop.prompt}
          </p>
        )}
        <div className="mt-2.5 flex justify-end gap-1.5">
          {editing ? (
            <>
              <Button
                variant="ghost"
                size="xs"
                disabled={busy}
                onClick={() => setEditor({ kind: "viewing", error: null })}
              >
                Cancel
              </Button>
              <Button
                variant="default"
                size="xs"
                disabled={busy || trimmed === "" || trimmed === loop.prompt}
                onClick={() => saveEdit(trimmed, editor.draft)}
              >
                Save
              </Button>
            </>
          ) : (
            <>
              <Button variant="ghost" size="xs" disabled={busy} onClick={stopLoop}>
                Stop loop
              </Button>
              <Button
                variant="soft"
                size="xs"
                disabled={busy}
                onClick={() => setEditor({ kind: "editing", draft: loop.prompt, error: null })}
              >
                <Icon name="Edit" className="size-3.5" aria-hidden="true" />
                Edit
              </Button>
            </>
          )}
        </div>
        {error === null ? null : (
          <p
            role="alert"
            className="mt-1.5 flex items-center gap-1.5 text-xs text-destructive-text"
          >
            <Icon name="AlertCircle" className="size-3.5 shrink-0" aria-hidden="true" />
            {error}
          </p>
        )}
      </section>
    </ResourceContextMenu>
  );
}
