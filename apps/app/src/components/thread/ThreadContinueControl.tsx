import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { PERMISSION_MODE_OPTIONS } from "@omnyo/client-core";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { Input } from "@omnyo/shared-ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@omnyo/shared-ui/popover";
import { cn } from "@omnyo/shared-ui/lib/utils";
import type { ThreadContinueState } from "@omnyo/server-contract";
import type { ModelPickerOption } from "@/components/pickers/model-picker-option";
import { PromptStackCard } from "@/components/promptbox/banner/PromptStackCard";
import {
  useContinueThread,
  useThreadContinuation,
} from "@/hooks/queries/thread-continuation-queries";

export type ThreadRecoveryPhase =
  | { kind: "hidden" }
  | { kind: "starting" }
  | { kind: "load-error" }
  | {
      kind: "auto-retrying";
      headline: string;
      detail: string | null;
      cause: string | null;
      retryAt: number | null;
      attempt: number | null;
      canRetryNow: boolean;
      currentModel: string | null;
      permissionMode: ThreadContinueState["permissionMode"];
    }
  | {
      kind: "ready";
      headline: string;
      detail: string | null;
      cause: string | null;
      currentModel: string | null;
      permissionMode: ThreadContinueState["permissionMode"];
    }
  | {
      kind: "unavailable";
      headline: string;
      detail: string | null;
      cause: string | null;
    };

function normalizeComparableText(text: string | null | undefined): string {
  return (text ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

function conciseErrorDetail(args: {
  message: string | null | undefined;
  cause: string | null | undefined;
  fallbackErrorText: string | null | undefined;
}): { detail: string | null; extraCause: string | null } {
  const rawCause = args.cause?.trim() || null;
  const rawMessage = args.message?.trim() || null;
  const rawFallback = args.fallbackErrorText?.trim() || null;

  const primary = rawCause ?? rawMessage ?? rawFallback ?? null;

  if (primary === null) {
    return { detail: null, extraCause: null };
  }

  const singleLine = primary.split(/\r?\n/)[0]?.trim() ?? primary;

  const condensed =
    singleLine.length > 180
      ? `${singleLine.slice(0, 177).trimEnd()}…`
      : singleLine;

  const hasMoreInCause =
    rawCause !== null &&
    normalizeComparableText(rawCause) !== normalizeComparableText(condensed);

  const hasDistinctMessage =
    rawMessage !== null &&
    rawCause !== null &&
    normalizeComparableText(rawMessage) !== normalizeComparableText(rawCause) &&
    !normalizeComparableText(rawMessage).startsWith(
      "no automatic retry is scheduled",
    );

  return {
    detail: hasDistinctMessage ? rawMessage : condensed,
    extraCause:
      hasMoreInCause || hasDistinctMessage ? (rawCause ?? primary) : null,
  };
}

/**
 * Derives a single coherent UI phase for failed-thread recovery.
 */
export function deriveThreadRecoveryPhase(args: {
  errored: boolean;
  isError: boolean;
  optimisticPending: boolean;
  state: ThreadContinueState | undefined;
  fallbackErrorText?: string | null;
}): ThreadRecoveryPhase {
  if (!args.errored) return { kind: "hidden" };

  if (args.optimisticPending) return { kind: "starting" };

  if (args.isError && args.state === undefined) {
    return { kind: "load-error" };
  }

  const state = args.state;

  if (state === undefined) {
    return {
      kind: "ready",
      headline: "Run failed",
      detail: args.fallbackErrorText?.trim() || "Ready to continue.",
      cause: null,
      currentModel: null,
      permissionMode: null,
    };
  }

  const { detail, extraCause } = conciseErrorDetail({
    message: state.message,
    cause: state.cause,
    fallbackErrorText: args.fallbackErrorText,
  });

  if (state.action === "unavailable") {
    return {
      kind: "unavailable",
      headline: state.failureLabel ?? "Recovery unavailable",
      detail,
      cause: extraCause ?? (state.cause?.trim() || null),
    };
  }

  if (state.pending) {
    return {
      kind: "auto-retrying",
      headline: state.failureLabel ?? "Automatic recovery",
      detail,
      cause: extraCause,
      retryAt: state.retryAt ?? null,
      attempt: state.retryAttempt ?? null,
      canRetryNow: state.canRetryNow,
      currentModel: state.model ?? null,
      permissionMode: state.permissionMode ?? null,
    };
  }

  const canAttempt =
    (state.available || state.canRetryNow) && state.action !== "none";

  if (!canAttempt) {
    return {
      kind: "unavailable",
      headline: state.failureLabel ?? "Run failed",
      detail,
      cause: extraCause,
    };
  }

  return {
    kind: "ready",
    headline: state.failureLabel ?? "Run failed",
    detail,
    cause: extraCause,
    currentModel: state.model ?? null,
    permissionMode: state.permissionMode ?? null,
  };
}

function retryCountdownLabel(at: number, now: number): string {
  const seconds = Math.max(0, Math.ceil((at - now) / 1_000));

  if (seconds === 0) return "Retrying now";

  if (seconds < 60) return `Retrying in ${seconds}s`;

  const minutes = Math.ceil(seconds / 60);

  if (minutes < 60) return `Retrying in ${minutes}m`;
  const hours = Math.floor(minutes / 60);

  return `Retrying in ${hours}h ${minutes % 60}m`;
}

export function ThreadContinueControl({
  threadId,
  errored,
  model,
  modelControl,
  modelOptions,
  moreModelOptions,
  onSelectModel,
  fallbackErrorText,
}: {
  threadId: string;
  errored: boolean;
  model?: string;
  modelControl?: ReactNode;
  modelOptions?: readonly ModelPickerOption[];
  moreModelOptions?: readonly ModelPickerOption[];
  onSelectModel?: (nextModel: string) => void;
  fallbackErrorText?: string | null;
}) {
  const state = useThreadContinuation(threadId, errored);
  const continuation = useContinueThread();
  const [actionError, setActionError] = useState<string | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [modelSearch, setModelSearch] = useState("");
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const [now, setNow] = useState(Date.now);

  const retryAt = state.data?.retryAt ?? null;

  useEffect(() => {
    if (!errored || retryAt === null) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1_000);

    return () => clearInterval(timer);
  }, [errored, retryAt]);

  useEffect(() => {
    if (!modelPickerOpen) {
      setModelSearch("");
    }
  }, [modelPickerOpen]);

  const phase = deriveThreadRecoveryPhase({
    errored,
    isError: state.isError,
    optimisticPending: continuation.isPending,
    state: state.data,
    fallbackErrorText,
  });

  const combinedModelOptions = useMemo(() => {
    const merged: ModelPickerOption[] = [];
    const seen = new Set<string>();

    for (const option of [
      ...(modelOptions ?? []),
      ...(moreModelOptions ?? []),
    ]) {
      if (seen.has(option.value)) continue;
      seen.add(option.value);
      merged.push(option);
    }

    return merged;
  }, [modelOptions, moreModelOptions]);

  const filteredModelOptions = useMemo(() => {
    const query = modelSearch.trim().toLowerCase();

    if (!query) return combinedModelOptions;

    return combinedModelOptions.filter(
      (option) =>
        option.label.toLowerCase().includes(query) ||
        option.value.toLowerCase().includes(query),
    );
  }, [combinedModelOptions, modelSearch]);

  if (phase.kind === "hidden" || phase.kind === "starting") {
    return null;
  }

  if (phase.kind === "load-error") {
    return (
      <PromptStackCard ariaLabel="Thread recovery" className="px-3.5 py-3">
        <div
          className="flex items-center justify-between gap-3 text-xs"
          data-testid="thread-continue-control"
          role="alert"
        >
          <span className="text-muted-foreground">
            Could not load recovery status.
          </span>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => void state.refetch()}
            >
              Refresh
            </Button>
            <Button
              type="button"
              size="lg"
              variant="default"
              disabled={continuation.isPending}
              onClick={() => {
                setActionError(null);
                continuation.mutate(
                  { threadId, now: true },
                  {
                    onError: () =>
                      setActionError(
                        "Could not continue this chat. Try again.",
                      ),
                  },
                );
              }}
            >
              Continue now
            </Button>
          </div>
        </div>
      </PromptStackCard>
    );
  }

  const isAutoRetrying = phase.kind === "auto-retrying";
  const isUnavailable = phase.kind === "unavailable";

  const canAttempt =
    phase.kind === "ready" ||
    (phase.kind === "auto-retrying" && phase.canRetryNow);

  const currentModel =
    phase.kind === "ready" || phase.kind === "auto-retrying"
      ? (phase.currentModel ?? model ?? null)
      : null;

  const submitContinue = (nextModel?: string) => {
    setActionError(null);
    setModelPickerOpen(false);

    if (nextModel !== undefined && nextModel !== model) {
      onSelectModel?.(nextModel);
    }

    continuation.mutate(
      {
        threadId,
        now: true,
        ...(nextModel !== undefined ? { model: nextModel } : {}),
      },
      {
        onSuccess: (result) => {
          if (result.outcome === "blocked" && result.message) {
            setActionError(result.message);
          }
        },
        onError: () =>
          setActionError("Could not continue this chat. Try again."),
      },
    );
  };

  const hasCatalogModelSwitch = combinedModelOptions.length > 0;

  const hasAlternateModel =
    model !== undefined && currentModel !== null && model !== currentModel;

  const permissionMode =
    phase.kind === "ready" || phase.kind === "auto-retrying"
      ? phase.permissionMode
      : null;

  const approvalLabel =
    permissionMode !== null
      ? PERMISSION_MODE_OPTIONS.find(
          (option) => option.value === permissionMode,
        )?.label
      : undefined;

  return (
    <PromptStackCard
      ariaLabel="Thread recovery"
      className={cn(
        "px-4 py-3.5",
        !isAutoRetrying &&
          !isUnavailable &&
          "border-destructive/25 bg-destructive/[0.04]",
      )}
    >
      <div
        className="space-y-3"
        data-testid="thread-continue-control"
        role={isAutoRetrying ? "status" : "alert"}
      >
        <div className="flex items-start gap-2.5">
          <Icon
            name={isAutoRetrying ? "Clock" : "AlertCircle"}
            className={cn(
              "mt-0.5 size-4 shrink-0",
              isAutoRetrying
                ? "text-muted-foreground"
                : "text-destructive-text",
            )}
            aria-hidden="true"
          />
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-medium text-foreground">
                {phase.headline}
              </p>
              {isAutoRetrying ? (
                <span className="inline-flex items-center gap-1 rounded-full border border-border bg-surface-raised px-2 py-0.5 text-2xs font-medium text-muted-foreground tabular-nums">
                  {phase.retryAt !== null
                    ? retryCountdownLabel(phase.retryAt, now)
                    : "Automatic retry"}
                  {phase.attempt !== null && phase.attempt > 1
                    ? ` · attempt ${phase.attempt}`
                    : ""}
                </span>
              ) : null}
            </div>

            {phase.detail ? (
              <p className="whitespace-pre-line break-words text-xs leading-5 text-muted-foreground">
                {phase.detail}
              </p>
            ) : null}

            {phase.cause ? (
              isUnavailable ? (
                <p className="whitespace-pre-line break-words text-xs leading-5 text-subtle-foreground">
                  {phase.cause}
                </p>
              ) : (
                <div>
                  <button
                    type="button"
                    aria-expanded={detailsOpen}
                    onClick={() => setDetailsOpen((open) => !open)}
                    className="inline-flex items-center gap-1 text-2xs font-medium text-muted-foreground hover:text-foreground"
                  >
                    <span>Technical details</span>
                    <Icon
                      name="ChevronDown"
                      className={cn(
                        "size-3 transition-transform",
                        detailsOpen && "rotate-180",
                      )}
                      aria-hidden="true"
                    />
                  </button>
                  {detailsOpen ? (
                    <pre className="mt-1.5 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border/70 bg-surface-sunken px-2.5 py-2 font-mono text-2xs text-muted-foreground">
                      {phase.cause}
                    </pre>
                  ) : null}
                </div>
              )
            ) : null}

            {actionError !== null ? (
              <p role="alert" className="text-xs text-destructive-text">
                {actionError}
              </p>
            ) : null}
          </div>
        </div>

        {canAttempt ? (
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border/50 pt-2.5">
            {hasCatalogModelSwitch || modelControl ? (
              <Popover open={modelPickerOpen} onOpenChange={setModelPickerOpen}>
                <PopoverTrigger asChild>
                  <Button
                    type="button"
                    size="lg"
                    variant="outline"
                    disabled={continuation.isPending}
                    className="gap-1.5"
                  >
                    <Icon
                      name="Sparkles"
                      className="size-4 text-muted-foreground"
                      aria-hidden="true"
                    />
                    <span>Continue with a different model</span>
                    <Icon
                      name="ChevronDown"
                      className="size-3.5 opacity-60"
                      aria-hidden="true"
                    />
                  </Button>
                </PopoverTrigger>
                <PopoverContent
                  align="end"
                  side="top"
                  sideOffset={8}
                  mobileTitle="Continue with a different model"
                  autoFocusRef={
                    combinedModelOptions.length > 6 ? searchInputRef : undefined
                  }
                  className="w-80 p-2"
                >
                  {hasCatalogModelSwitch ? (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between px-1.5 pt-0.5">
                        <span className="text-xs font-medium text-foreground">
                          Switch model &amp; continue
                        </span>
                        {approvalLabel ? (
                          <span className="text-2xs text-muted-foreground">
                            {approvalLabel}
                          </span>
                        ) : null}
                      </div>

                      {combinedModelOptions.length > 6 ? (
                        <Input
                          ref={searchInputRef}
                          value={modelSearch}
                          onChange={(event) =>
                            setModelSearch(event.target.value)
                          }
                          placeholder="Filter models..."
                          aria-label="Filter models"
                          className="h-8 text-xs"
                        />
                      ) : null}

                      <div className="max-h-64 space-y-0.5 overflow-y-auto pr-0.5">
                        {filteredModelOptions.length === 0 ? (
                          <p className="px-2 py-3 text-center text-xs text-muted-foreground">
                            No matching models
                          </p>
                        ) : (
                          filteredModelOptions.map((option) => {
                            const isCurrent =
                              currentModel !== null &&
                              option.value === currentModel;

                            return (
                              <button
                                key={option.value}
                                type="button"
                                disabled={continuation.isPending}
                                onClick={() => submitContinue(option.value)}
                                className={cn(
                                  "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors",
                                  "hover:bg-state-hover hover:text-foreground focus-visible:bg-state-hover focus-visible:outline-none",
                                  isCurrent && "bg-state-hover/50",
                                )}
                              >
                                <span className="min-w-0 truncate font-medium text-foreground">
                                  {option.label}
                                </span>
                                {isCurrent ? (
                                  <span className="shrink-0 rounded border border-border px-1.5 py-0.5 text-2xs text-muted-foreground">
                                    Failed
                                  </span>
                                ) : null}
                              </button>
                            );
                          })
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-2.5 p-1">
                      <p className="text-xs font-medium text-foreground">
                        Switch model &amp; continue
                      </p>
                      <div className="flex flex-wrap items-center gap-2">
                        {modelControl}
                        <Button
                          type="button"
                          size="sm"
                          variant="default"
                          disabled={
                            !hasAlternateModel || continuation.isPending
                          }
                          onClick={() => submitContinue(model)}
                        >
                          Continue with selected model
                        </Button>
                      </div>
                    </div>
                  )}
                </PopoverContent>
              </Popover>
            ) : null}

            <Button
              type="button"
              size="lg"
              variant="default"
              disabled={continuation.isPending}
              className="gap-1.5 font-medium"
              onClick={() => submitContinue()}
            >
              <Icon name="RotateCcw" className="size-4" aria-hidden="true" />
              <span>Continue now</span>
            </Button>
          </div>
        ) : null}
      </div>
    </PromptStackCard>
  );
}
