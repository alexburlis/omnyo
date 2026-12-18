import {
  useCallback,
  useEffect,
  useId,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type ClipboardEvent,
  type CSSProperties,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import {
  definePluginApp,
  experimental_useAppContext,
  experimental_useVisibleAppContext,
  useRealtime,
  useRpc,
  useSettings,
} from "@omnyo/plugin-sdk/app";
import { Button } from "@omnyo/shared-ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@omnyo/shared-ui/dialog";
import { Icon } from "@omnyo/shared-ui/icon";
import { Input } from "@omnyo/shared-ui/input";
import { getDisclosureRevealClass } from "@omnyo/shared-ui/motion";
import { Textarea } from "@omnyo/shared-ui/textarea";
import { toast } from "sonner";
import {
  BUG_REPORT_MESSAGE_MAX_CHARS,
  MAX_SCREENSHOT_ATTACHMENTS,
  submitBugReportInputSchema,
  type BugContextSnapshot,
  type BugReportStatus,
  type SubmitBugReportInput,
  type rpcContract,
} from "./src/contract.ts";
import {
  captureCurrentContext,
  installClientErrorBuffer,
  summarizeContextChips,
} from "./src/context-snapshot.ts";
import {
  generateClientEventId,
  transitionDialogState,
  type AutoCaptureState,
  type BugReportDraft,
  type DialogViewState,
} from "./src/dialog-state.ts";
import {
  compressUserImageFile,
  extractClipboardImageFiles,
  formatBytesCompact,
  isAcceptedScreenshotFile,
} from "./src/image-utils.ts";
import {
  prepareRedactedDomSnapshot,
  rasterizeRedactedSnapshot,
  type PreparedDomSnapshot,
} from "./src/redacted-screenshot.ts";
import "./app.css";

interface OpenSignal {
  sequence: number;
  preparedSnapshot: PreparedDomSnapshot | null;
  openPluginDetails: (() => void) | null;
}

const THANK_YOU_AUTOCLOSE_MS = 1_250;

const SPARKLE_ANGLES = [0, 60, 120, 180, 240, 300] as const;

let openSequence = 0;

let cachedOpenPluginDetails: (() => void) | null = null;

let latestOpenSignal: OpenSignal = {
  sequence: 0,
  preparedSnapshot: null,
  openPluginDetails: null,
};

const openListeners = new Set<() => void>();

function requestOpenBugDialog(openPluginDetails?: () => void): void {
  if (openPluginDetails !== undefined) {
    cachedOpenPluginDetails = openPluginDetails;
  }

  let preparedSnapshot: PreparedDomSnapshot | null = null;

  try {
    if (document.body !== null) {
      preparedSnapshot = prepareRedactedDomSnapshot(document, window);
    }
  } catch {
    preparedSnapshot = null;
  }

  openSequence += 1;
  latestOpenSignal = {
    sequence: openSequence,
    preparedSnapshot,
    openPluginDetails: openPluginDetails ?? cachedOpenPluginDetails,
  };

  for (const listener of openListeners) listener();
}

function subscribeOpenSignal(listener: () => void): () => void {
  openListeners.add(listener);

  return () => {
    openListeners.delete(listener);
  };
}

function readOpenSignal(): OpenSignal {
  return latestOpenSignal;
}

type SettingScalar = string | number | boolean | undefined;

interface SparkleStyle extends CSSProperties {
  "--rb-angle": string;
}

function getSparkleStyle(angle: number): SparkleStyle {
  return { "--rb-angle": `${angle}deg` };
}

function parseAutoScreenshotSetting(raw: SettingScalar): boolean {
  return raw === undefined ? true : Boolean(raw);
}

function parseDefaultEmailSetting(raw: SettingScalar): string {
  return raw === undefined ? "" : String(raw).trim();
}

function isSentryDisabledSetting(raw: SettingScalar): boolean {
  if (raw === undefined) return false;

  const normalized = String(raw).trim().toLowerCase();

  return (
    normalized === "off" ||
    normalized === "disabled" ||
    normalized === "false" ||
    normalized === "none"
  );
}

function ThankYouCelebration({
  reportId,
  attachmentCount,
  delivery,
  onDone,
}: {
  reportId: string;
  attachmentCount: number;
  delivery: "sending" | "sent";
  onDone: () => void;
}) {
  const shortRef = reportId.slice(0, 8);

  const attachmentLabel =
    attachmentCount === 0
      ? "Context snapshot attached"
      : attachmentCount === 1
        ? "1 screenshot + context attached"
        : `${attachmentCount} screenshots + context attached`;

  return (
    <div
      data-testid="report-bug-thank-you"
      className="report-bug-thankyou-stage"
      onClick={onDone}
      role="status"
      aria-live="polite"
    >
      <div className="report-bug-badge-wrap">
        <span className="report-bug-badge-halo" aria-hidden="true" />
        {SPARKLE_ANGLES.map((angle) => (
          <span
            key={angle}
            className="report-bug-sparkle"
            style={getSparkleStyle(angle)}
            aria-hidden="true"
          />
        ))}
        <div className="report-bug-badge-circle">
          <svg viewBox="0 0 24 24" fill="none" className="size-6" aria-hidden="true">
            <path
              d="M5.5 12.5 10 17 18.5 7.5"
              pathLength={1}
              stroke="currentColor"
              strokeWidth={2.25}
              strokeLinecap="round"
              strokeLinejoin="round"
              className="report-bug-check-path"
            />
          </svg>
        </div>
      </div>

      <div className="report-bug-thankyou-copy mt-4 space-y-1">
        <DialogTitle className="text-center text-base font-semibold">
          Thanks for the report
        </DialogTitle>
        <p className="text-xs text-muted-foreground">
          {attachmentLabel} · <span className="font-mono text-foreground">#{shortRef}</span>
          {delivery === "sending" ? " · Sending" : ""}
        </p>
      </div>

      <div className="report-bug-auto-close-track" aria-hidden="true">
        <div className="report-bug-auto-close-fill" />
      </div>
    </div>
  );
}

function ReportBugOverlay() {
  const rpc = useRpc<typeof rpcContract>();
  const settings = useSettings();
  const visibleContext = experimental_useVisibleAppContext();
  const appContext = experimental_useAppContext();

  const openSignal = useSyncExternalStore(subscribeOpenSignal, readOpenSignal, readOpenSignal);

  const [state, dispatch] = useReducer(transitionDialogState, {
    kind: "closed",
  });

  const [isDragOver, setIsDragOver] = useState(false);
  const [serverStatus, setServerStatus] = useState<BugReportStatus | null>(null);
  const stateKindRef = useRef<DialogViewState["kind"]>(state.kind);
  stateKindRef.current = state.kind;
  const lastHandledSequence = useRef(0);
  const preparedSnapshotRef = useRef<PreparedDomSnapshot | null>(null);
  const preservedDraftRef = useRef<BugReportDraft | null>(null);
  const autoCloseTimerRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const errorBufferRef = useRef<ReturnType<typeof installClientErrorBuffer> | null>(null);

  const messageId = useId();
  const emailId = useId();

  const latestContextInputs = useRef({ visibleContext, appContext });
  latestContextInputs.current = { visibleContext, appContext };

  const cancelAutoClose = useCallback(() => {
    if (autoCloseTimerRef.current !== null) {
      window.clearTimeout(autoCloseTimerRef.current);
      autoCloseTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    const buffer = installClientErrorBuffer(window);
    errorBufferRef.current = buffer;

    return () => {
      buffer.dispose();
      errorBufferRef.current = null;
    };
  }, []);

  useEffect(() => {
    return () => cancelAutoClose();
  }, [cancelAutoClose]);

  const refreshServerStatus = useCallback(async () => {
    try {
      const next = await rpc.call("status", null);
      setServerStatus(next);

      if (next.defaultEmail.trim() !== "") {
        dispatch({ type: "HYDRATE_DEFAULT_EMAIL", email: next.defaultEmail });
      }
    } catch {
      // Non-fatal; settings values provide optimistic defaults.
    }
  }, [rpc]);

  const startAutoCapture = useCallback(
    (sessionId: string, prepared: PreparedDomSnapshot | null) => {
      dispatch({ type: "AUTO_CAPTURE_STARTED", sessionId });

      const target =
        prepared ??
        (() => {
          try {
            return document.body !== null ? prepareRedactedDomSnapshot(document, window) : null;
          } catch {
            return null;
          }
        })();

      if (target === null) {
        dispatch({
          type: "AUTO_CAPTURE_FAILED",
          sessionId,
          reason: "Screen capture is unavailable in this browser view.",
        });

        return;
      }

      void rasterizeRedactedSnapshot(target, document)
        .then((capture) => {
          dispatch({ type: "AUTO_CAPTURE_RESOLVED", sessionId, capture });
        })
        .catch((error) => {
          dispatch({
            type: "AUTO_CAPTURE_FAILED",
            sessionId,
            reason: error instanceof Error ? error.message : "Could not encode viewport capture.",
          });
        });
    },
    [],
  );

  useEffect(() => {
    if (openSignal.sequence === 0) return;

    if (openSignal.sequence === lastHandledSequence.current) return;

    lastHandledSequence.current = openSignal.sequence;
    preparedSnapshotRef.current = openSignal.preparedSnapshot;
    cancelAutoClose();
    setIsDragOver(false);

    const sessionId = crypto.randomUUID();
    const recentErrors = errorBufferRef.current?.read() ?? [];

    const context = captureCurrentContext({
      visibleContext: latestContextInputs.current.visibleContext,
      appContext: latestContextInputs.current.appContext,
      recentErrors,
      doc: document,
      win: window,
    });

    const settingEmail = parseDefaultEmailSetting(settings.values?.defaultEmail);
    const defaultEmail = settingEmail || serverStatus?.defaultEmail || "";

    const includeAuto = parseAutoScreenshotSetting(settings.values?.includeAutoScreenshotByDefault);

    const saved = preservedDraftRef.current;

    const hasSavedDraft =
      saved !== null && (saved.message.trim() !== "" || saved.userScreenshots.length > 0);

    const shouldCapture = hasSavedDraft ? saved.includeAutoScreenshot : includeAuto;

    if (hasSavedDraft) {
      dispatch({
        type: "RESTORE_DRAFT",
        sessionId,
        context,
        autoCapture: shouldCapture ? { status: "capturing" } : { status: "idle" },
        draft: saved,
      });
    } else {
      dispatch({
        type: "OPEN",
        sessionId,
        context,
        defaultEmail,
        includeAutoScreenshotByDefault: includeAuto,
        capturePending: shouldCapture,
      });
    }

    if (shouldCapture) {
      startAutoCapture(sessionId, openSignal.preparedSnapshot);
    }

    void refreshServerStatus();
  }, [
    cancelAutoClose,
    openSignal,
    refreshServerStatus,
    serverStatus?.defaultEmail,
    settings.values?.defaultEmail,
    settings.values?.includeAutoScreenshotByDefault,
    startAutoCapture,
  ]);

  // Autofocus notes cleanly whenever composing view mounts.
  useEffect(() => {
    if (state.kind !== "composing") return;

    const frame = window.requestAnimationFrame(() => {
      textareaRef.current?.focus();
    });

    return () => window.cancelAnimationFrame(frame);
  }, [state.kind]);

  const closeDialog = useCallback(
    (preserveDraft: boolean) => {
      cancelAutoClose();
      setIsDragOver(false);

      if (preserveDraft && state.kind === "composing") {
        preservedDraftRef.current = state.draft;
      } else if (!preserveDraft) {
        preservedDraftRef.current = null;
        preparedSnapshotRef.current = null;
      }

      dispatch({ type: "CLOSE" });
    },
    [cancelAutoClose, state],
  );

  const attachFiles = useCallback(
    async (files: readonly File[]) => {
      if (state.kind !== "composing") return;

      const sessionId = state.sessionId;

      const autoCount =
        state.draft.includeAutoScreenshot && state.autoCapture.status === "ready" ? 1 : 0;

      const available = MAX_SCREENSHOT_ATTACHMENTS - autoCount - state.draft.userScreenshots.length;

      if (available <= 0) {
        toast.error(`You can attach up to ${MAX_SCREENSHOT_ATTACHMENTS} screenshots per report.`);

        return;
      }

      const candidates = files.filter(isAcceptedScreenshotFile).slice(0, available);

      if (candidates.length === 0) {
        toast.error("Drop or paste PNG, JPEG, WebP, or GIF screenshots.");

        return;
      }

      for (let idx = 0; idx < candidates.length; idx += 1) {
        const file = candidates[idx];

        if (file === undefined) continue;

        try {
          const item = await compressUserImageFile(
            file,
            state.draft.userScreenshots.length + idx + 1,
          );

          dispatch({ type: "ADD_USER_SCREENSHOT", sessionId, item });
        } catch (error) {
          toast.error(error instanceof Error ? error.message : "Could not attach screenshot.");
        }
      }
    },
    [state],
  );

  const sendPayloadInBackground = useCallback(
    (
      payload: SubmitBugReportInput,
      snapshotForRetry: {
        sessionId: string;
        context: BugContextSnapshot;
        autoCapture: AutoCaptureState;
        draft: BugReportDraft;
      },
    ) => {
      void rpc
        .call("submit", payload)
        .then((result) => {
          if (result.status === "disabled") {
            cancelAutoClose();

            if (stateKindRef.current === "thank-you") {
              dispatch({
                type: "RESTORE_DRAFT",
                sessionId: snapshotForRetry.sessionId,
                context: snapshotForRetry.context,
                autoCapture: snapshotForRetry.autoCapture,
                draft: snapshotForRetry.draft,
              });
            }

            toast.error("Bug reporting is disabled in plugin settings.");

            return;
          }

          preservedDraftRef.current = null;
          dispatch({ type: "SUBMIT_CONFIRMED", reportId: result.reportId });
        })
        .catch((error) => {
          cancelAutoClose();

          const detail =
            error instanceof Error ? error.message : "Couldn't reach Sentry. Try again.";

          if (stateKindRef.current === "thank-you") {
            dispatch({
              type: "RESTORE_DRAFT",
              sessionId: snapshotForRetry.sessionId,
              context: snapshotForRetry.context,
              autoCapture: snapshotForRetry.autoCapture,
              draft: snapshotForRetry.draft,
            });
            dispatch({ type: "SET_VALIDATION_ERROR", error: detail });

            return;
          }

          toast.error("Couldn't send bug report", {
            description: detail,
            action: {
              label: "Retry",
              onClick: () => {
                const retryId = payload.eventId ?? generateClientEventId();
                dispatch({
                  type: "OPTIMISTIC_SUBMIT",
                  reportId: retryId,
                  attachmentCount: payload.attachments.length,
                });
                cancelAutoClose();
                autoCloseTimerRef.current = window.setTimeout(() => {
                  autoCloseTimerRef.current = null;
                  dispatch({ type: "CLOSE" });
                }, THANK_YOU_AUTOCLOSE_MS);
                sendPayloadInBackground({ ...payload, eventId: retryId }, snapshotForRetry);
              },
            },
            cancel: {
              label: "Reopen",
              onClick: () => {
                dispatch({
                  type: "RESTORE_DRAFT",
                  sessionId: snapshotForRetry.sessionId,
                  context: snapshotForRetry.context,
                  autoCapture: snapshotForRetry.autoCapture,
                  draft: snapshotForRetry.draft,
                });
                dispatch({ type: "SET_VALIDATION_ERROR", error: detail });
              },
            },
          });
        });
    },
    [cancelAutoClose, rpc],
  );

  const submitCurrentReport = useCallback(() => {
    if (state.kind !== "composing") return;

    const trimmedMessage = state.draft.message.trim();
    const trimmedEmail = state.draft.email.trim();
    const attachments = [];

    if (state.draft.includeAutoScreenshot && state.autoCapture.status === "ready") {
      attachments.push(state.autoCapture.capture.attachment);
    }

    for (const item of state.draft.userScreenshots) {
      attachments.push(item.attachment);
    }

    const eventId = generateClientEventId();

    const candidateInput: SubmitBugReportInput = {
      eventId,
      message: trimmedMessage,
      context: state.context,
      attachments: attachments.slice(0, MAX_SCREENSHOT_ATTACHMENTS),
    };

    if (trimmedEmail !== "") {
      candidateInput.email = trimmedEmail;
    }

    const parsed = submitBugReportInputSchema.safeParse(candidateInput);

    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0];
      const field = firstIssue?.path[0];

      dispatch({
        type: "SET_VALIDATION_ERROR",
        error:
          field === "email"
            ? "Enter a valid email address, or clear it."
            : field === "attachments"
              ? (firstIssue?.message ?? "Screenshots exceed the 6 MB limit.")
              : "Add a short note describing what went wrong.",
      });

      return;
    }

    const snapshotForRetry = {
      sessionId: state.sessionId,
      context: state.context,
      autoCapture: state.autoCapture,
      draft: state.draft,
    };

    preservedDraftRef.current = null;
    dispatch({
      type: "OPTIMISTIC_SUBMIT",
      reportId: eventId,
      attachmentCount: parsed.data.attachments.length,
    });

    cancelAutoClose();
    autoCloseTimerRef.current = window.setTimeout(() => {
      autoCloseTimerRef.current = null;
      dispatch({ type: "CLOSE" });
    }, THANK_YOU_AUTOCLOSE_MS);

    sendPayloadInBackground(parsed.data, snapshotForRetry);
  }, [cancelAutoClose, sendPayloadInBackground, state]);

  const handleFormSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    submitCurrentReport();
  };

  const handleTextareaKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      submitCurrentReport();
    }
  };

  const handlePaste = (event: ClipboardEvent<HTMLElement>) => {
    const files = extractClipboardImageFiles(event.clipboardData);

    if (files.length === 0) return;

    event.preventDefault();
    void attachFiles(files);
  };

  const handleDrop = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    setIsDragOver(false);

    if (event.dataTransfer.files.length === 0) return;

    void attachFiles([...event.dataTransfer.files]);
  };

  const isDisabled =
    isSentryDisabledSetting(settings.values?.sentryDsn) || serverStatus?.disabledBySetting === true;

  const isOpen = state.kind !== "closed";

  if (!isOpen) return null;

  return (
    <>
      <Dialog
        open={isOpen}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            closeDialog(state.kind === "composing");
          }
        }}
      >
        <DialogContent
          data-report-bug-overlay=""
          className={
            state.kind === "thank-you"
              ? "sm:max-w-[380px] overflow-hidden focus:outline-none"
              : "sm:max-w-[540px] gap-4 overflow-hidden focus:outline-none"
          }
          onPaste={state.kind === "composing" ? handlePaste : undefined}
          onDragOver={
            state.kind === "composing"
              ? (event) => {
                  event.preventDefault();
                  setIsDragOver(true);
                }
              : undefined
          }
          onDragLeave={
            state.kind === "composing"
              ? (event) => {
                  if (
                    event.relatedTarget instanceof Node &&
                    event.currentTarget.contains(event.relatedTarget)
                  ) {
                    return;
                  }

                  setIsDragOver(false);
                }
              : undefined
          }
          onDrop={state.kind === "composing" ? handleDrop : undefined}
        >
          {state.kind === "thank-you" ? (
            <ThankYouCelebration
              reportId={state.reportId}
              attachmentCount={state.attachmentCount}
              delivery={state.delivery}
              onDone={() => closeDialog(false)}
            />
          ) : isDisabled ? (
            <>
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2">
                  <Icon name="Bug" className="size-4 text-muted-foreground" />
                  Report a bug
                </DialogTitle>
                <DialogDescription>
                  {openSignal.openPluginDetails !== null
                    ? "Bug reporting is turned off in Report a bug plugin settings."
                    : "Bug reporting is turned off in Tools → Plugins → Report a bug."}
                </DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <Button size="sm" variant="ghost" onClick={() => closeDialog(false)}>
                  Close
                </Button>
                {openSignal.openPluginDetails !== null ? (
                  <Button
                    size="sm"
                    onClick={() => {
                      const openDetails = openSignal.openPluginDetails;

                      closeDialog(false);
                      openDetails?.();
                    }}
                  >
                    Open plugin settings
                  </Button>
                ) : null}
              </DialogFooter>
            </>
          ) : (
            <>
              {isDragOver ? (
                <div
                  className="pointer-events-none absolute inset-2 z-20 flex flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed border-primary bg-background/90 backdrop-blur-xs"
                  aria-hidden="true"
                >
                  <Icon name="Images" className="size-6 text-primary" />
                  <p className="text-sm font-medium text-foreground">Drop screenshots to attach</p>
                </div>
              ) : null}

              <DialogHeader className="space-y-1">
                <DialogTitle className="flex items-center gap-2">
                  <span className="inline-flex size-6 items-center justify-center rounded-md bg-primary/12 text-primary">
                    <Icon name="Bug" className="size-3.5" />
                  </span>
                  <span>Report a bug</span>
                </DialogTitle>
                <DialogDescription>
                  Sends your note, current view reference, and redacted screen snapshot to Sentry.
                  Chat text and titles stay private.
                </DialogDescription>
              </DialogHeader>

              <form className="space-y-3.5" onSubmit={handleFormSubmit} noValidate>
                <div className="space-y-1.5">
                  <label
                    htmlFor={messageId}
                    className="flex items-center justify-between text-xs font-medium text-foreground"
                  >
                    <span>What happened?</span>
                    <span className="font-normal text-muted-foreground">
                      Paste screenshots anytime (⌘V)
                    </span>
                  </label>
                  <Textarea
                    ref={textareaRef}
                    id={messageId}
                    className="min-h-[108px] resize-y text-sm"
                    placeholder="What you did, what you expected, and what actually happened…"
                    maxLength={BUG_REPORT_MESSAGE_MAX_CHARS}
                    value={state.draft.message}
                    onChange={(event) =>
                      dispatch({
                        type: "SET_MESSAGE",
                        message: event.target.value,
                      })
                    }
                    onKeyDown={handleTextareaKeyDown}
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-foreground">Screenshots</span>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/gif"
                      multiple
                      className="hidden"
                      aria-label="Add screenshot files"
                      onChange={(event) => {
                        const files = event.target.files;

                        if (files !== null && files.length > 0) {
                          void attachFiles([...files]);
                        }

                        event.target.value = "";
                      }}
                    />
                  </div>

                  <div className="flex items-stretch gap-2 overflow-x-auto pb-0.5">
                    {state.draft.includeAutoScreenshot ? (
                      state.autoCapture.status === "capturing" ? (
                        <div className="report-bug-shimmer flex h-[74px] w-[124px] shrink-0 flex-col justify-end rounded-md border border-border p-1.5">
                          <span className="text-[10px] font-medium text-muted-foreground">
                            Capturing view…
                          </span>
                        </div>
                      ) : state.autoCapture.status === "ready" ? (
                        <div className="group relative h-[74px] w-[124px] shrink-0 overflow-hidden rounded-md border border-border bg-muted/40">
                          <button
                            type="button"
                            className="block size-full cursor-pointer text-left focus-visible:outline-2 focus-visible:outline-ring"
                            aria-label="Preview redacted viewport screenshot"
                            onClick={() => {
                              if (state.autoCapture.status !== "ready") return;

                              dispatch({
                                type: "OPEN_LIGHTBOX",
                                image: {
                                  title: `Current view (${state.autoCapture.capture.redactedRegionCount} regions redacted)`,
                                  previewUrl: state.autoCapture.capture.previewUrl,
                                  redacted: true,
                                },
                              });
                            }}
                          >
                            <img
                              src={state.autoCapture.capture.previewUrl}
                              alt="Redacted viewport screenshot"
                              className="size-full object-cover object-top"
                            />
                            <span className="absolute inset-x-0 bottom-0 flex items-center gap-1 bg-gradient-to-t from-black/80 via-black/45 to-transparent px-1.5 py-1 text-[10px] font-medium text-white">
                              <Icon
                                name="ShieldCheck"
                                className="size-3 shrink-0 text-emerald-400"
                              />
                              <span className="truncate">Redacted view</span>
                            </span>
                          </button>
                          <button
                            type="button"
                            aria-label="Exclude viewport screenshot"
                            className="absolute top-1 right-1 inline-flex size-5 cursor-pointer items-center justify-center rounded-full bg-black/65 text-white opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:size-7 pointer-coarse:opacity-100"
                            onClick={() =>
                              dispatch({
                                type: "TOGGLE_AUTO_SCREENSHOT",
                                include: false,
                              })
                            }
                          >
                            <Icon name="X" className="size-3" />
                          </button>
                        </div>
                      ) : state.autoCapture.status === "unavailable" ? (
                        <button
                          type="button"
                          className="flex h-[74px] w-[124px] shrink-0 cursor-pointer flex-col items-center justify-center gap-1 rounded-md border border-dashed border-border bg-muted/20 px-2 text-center text-[11px] text-muted-foreground hover:bg-muted/40"
                          onClick={() =>
                            startAutoCapture(state.sessionId, preparedSnapshotRef.current)
                          }
                        >
                          <Icon name="RotateCcw" className="size-3.5" />
                          <span>Retry capture</span>
                        </button>
                      ) : null
                    ) : (
                      <button
                        type="button"
                        className="flex h-[74px] w-[124px] shrink-0 cursor-pointer flex-col items-center justify-center gap-1 rounded-md border border-dashed border-border bg-muted/20 px-2 text-center text-[11px] text-muted-foreground hover:border-ring/50 hover:text-foreground"
                        onClick={() => {
                          dispatch({
                            type: "TOGGLE_AUTO_SCREENSHOT",
                            include: true,
                          });

                          if (
                            state.autoCapture.status === "idle" ||
                            state.autoCapture.status === "unavailable"
                          ) {
                            startAutoCapture(state.sessionId, preparedSnapshotRef.current);
                          }
                        }}
                      >
                        <Icon name="ShieldCheck" className="size-3.5" />
                        <span>+ Redacted view</span>
                      </button>
                    )}

                    {state.draft.userScreenshots.map((item) => (
                      <div
                        key={item.id}
                        className="group relative h-[74px] w-[108px] shrink-0 overflow-hidden rounded-md border border-border bg-muted/40"
                      >
                        <button
                          type="button"
                          className="block size-full cursor-pointer focus-visible:outline-2 focus-visible:outline-ring"
                          aria-label={`Preview ${item.attachment.filename}`}
                          onClick={() =>
                            dispatch({
                              type: "OPEN_LIGHTBOX",
                              image: {
                                title: `${item.attachment.filename} (${formatBytesCompact(item.byteSize)})`,
                                previewUrl: item.previewUrl,
                                redacted: false,
                              },
                            })
                          }
                        >
                          <img
                            src={item.previewUrl}
                            alt={item.attachment.filename}
                            className="size-full object-cover"
                          />
                        </button>
                        <button
                          type="button"
                          aria-label={`Remove ${item.attachment.filename}`}
                          className="absolute top-1 right-1 inline-flex size-5 cursor-pointer items-center justify-center rounded-full bg-black/65 text-white opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:size-7 pointer-coarse:opacity-100"
                          onClick={() =>
                            dispatch({
                              type: "REMOVE_USER_SCREENSHOT",
                              id: item.id,
                            })
                          }
                        >
                          <Icon name="X" className="size-3" />
                        </button>
                      </div>
                    ))}

                    {state.draft.userScreenshots.length +
                      (state.draft.includeAutoScreenshot ? 1 : 0) <
                    MAX_SCREENSHOT_ATTACHMENTS ? (
                      <button
                        type="button"
                        className="flex h-[74px] w-[104px] shrink-0 cursor-pointer flex-col items-center justify-center gap-1 rounded-md border border-dashed border-border bg-muted/15 px-2 text-[11px] text-muted-foreground transition-colors hover:border-ring/50 hover:bg-muted/35 hover:text-foreground"
                        onClick={() => fileInputRef.current?.click()}
                      >
                        <Icon name="Plus" className="size-3.5" />
                        <span>Add image</span>
                      </button>
                    ) : null}
                  </div>
                </div>

                <div className="rounded-md border border-border/80 bg-muted/25">
                  <button
                    type="button"
                    className="flex w-full cursor-pointer items-center justify-between gap-2 px-2.5 py-2 text-left text-xs text-muted-foreground hover:text-foreground"
                    aria-expanded={state.draft.contextExpanded}
                    onClick={() => dispatch({ type: "TOGGLE_CONTEXT_EXPANDED" })}
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <Icon name="EyeOff" className="size-3.5 shrink-0 text-emerald-500" />
                      <span className="truncate font-medium text-foreground">
                        {state.context.view} · {state.context.routePattern}
                      </span>
                      <span className="shrink-0 text-[11px] text-muted-foreground">
                        {state.context.viewport.width}×{state.context.viewport.height}
                      </span>
                    </span>
                    <Icon
                      name={state.draft.contextExpanded ? "ChevronDown" : "ChevronRight"}
                      className="size-3.5 shrink-0"
                    />
                  </button>

                  <div
                    className={getDisclosureRevealClass(state.draft.contextExpanded)}
                    aria-hidden={!state.draft.contextExpanded}
                  >
                    <div className="min-h-0 overflow-hidden">
                      <div className="space-y-2 border-t border-border/70 px-2.5 py-2">
                        <div className="flex flex-wrap gap-1.5">
                          {summarizeContextChips(state.context).map((chip) => (
                            <span
                              key={chip.label}
                              className="inline-flex items-center gap-1 rounded bg-background/80 px-1.5 py-0.5 text-[11px] text-muted-foreground ring-1 ring-border/60"
                            >
                              <span className="text-muted-foreground">{chip.label}:</span>
                              <span className="font-mono text-[10.5px] text-foreground">
                                {chip.value}
                              </span>
                            </span>
                          ))}
                        </div>
                        <pre className="max-h-32 overflow-auto rounded bg-background/70 p-2 font-mono text-[10.5px] leading-relaxed text-muted-foreground">
                          {JSON.stringify(state.context, null, 2)}
                        </pre>
                      </div>
                    </div>
                  </div>
                </div>

                {state.draft.showEmailField ? (
                  <div className="space-y-1">
                    <label htmlFor={emailId} className="text-xs font-medium text-foreground">
                      Follow-up email (optional)
                    </label>
                    <Input
                      id={emailId}
                      type="email"
                      autoComplete="email"
                      placeholder="you@example.com"
                      value={state.draft.email}
                      onChange={(event) =>
                        dispatch({
                          type: "SET_EMAIL",
                          email: event.target.value,
                        })
                      }
                    />
                  </div>
                ) : (
                  <div>
                    <button
                      type="button"
                      className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"
                      onClick={() => dispatch({ type: "SHOW_EMAIL_FIELD", show: true })}
                    >
                      <Icon name="Mail" className="size-3.5" />
                      <span>Add follow-up email (optional)</span>
                    </button>
                  </div>
                )}

                {state.validationError !== null ? (
                  <p role="alert" className="text-xs text-destructive-text">
                    {state.validationError}
                  </p>
                ) : null}

                <DialogFooter className="items-center pt-1">
                  <Button
                    size="sm"
                    variant="ghost"
                    type="button"
                    onClick={() => closeDialog(false)}
                  >
                    Cancel
                  </Button>
                  <Button size="sm" type="submit" disabled={state.draft.message.trim() === ""}>
                    <span>Send report</span>
                    <kbd className="ml-1 hidden rounded bg-primary-foreground/15 px-1 py-0.5 font-mono text-[10px] sm:inline">
                      ⌘↵
                    </kbd>
                  </Button>
                </DialogFooter>
              </form>
            </>
          )}
        </DialogContent>
      </Dialog>

      {state.kind === "composing" && state.lightboxImage !== null ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) dispatch({ type: "OPEN_LIGHTBOX", image: null });
          }}
        >
          <DialogContent data-report-bug-overlay="" className="sm:max-w-3xl gap-3">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2 text-sm">
                {state.lightboxImage.redacted ? (
                  <Icon name="ShieldCheck" className="size-4 text-emerald-500" />
                ) : (
                  <Icon name="Images" className="size-4 text-muted-foreground" />
                )}
                <span>{state.lightboxImage.title}</span>
              </DialogTitle>
            </DialogHeader>
            <div className="max-h-[70vh] overflow-auto rounded-md border border-border bg-black/40 p-1">
              <img
                src={state.lightboxImage.previewUrl}
                alt={state.lightboxImage.title}
                className="mx-auto max-h-[65vh] w-auto rounded object-contain"
              />
            </div>
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  );
}

function RecentReportsSection() {
  const rpc = useRpc<typeof rpcContract>();
  const [status, setStatus] = useState<BugReportStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [clear, setClear] = useState<
    { kind: "idle" | "pending" } | { kind: "failed"; message: string }
  >({ kind: "idle" });

  const revision = useRef(0);

  const load = useCallback(async () => {
    const request = ++revision.current;

    try {
      const next = await rpc.call("status", null);

      if (request !== revision.current) return;
      setStatus(next);
      setLoadError(null);
    } catch (error) {
      if (request === revision.current) {
        setLoadError(
          `Could not load reports: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    } finally {
      if (request === revision.current) setLoading(false);
    }
  }, [rpc]);

  useEffect(() => {
    void load();
  }, [load]);

  useRealtime("report-sent", () => {
    void load();
  });

  const clearHistory = async () => {
    if (!status || clear.kind === "pending") return;
    setClear({ kind: "pending" });

    try {
      await rpc.call("clearHistory", null);
      const cleared = new Set(status.recentReports.map(({ id }) => id));
      setStatus(
        (current) =>
          current && {
            ...current,
            recentReports: current.recentReports.filter(({ id }) => !cleared.has(id)),
          },
      );
      setClear({ kind: "idle" });
      void load();
    } catch (error) {
      setClear({
        kind: "failed",
        message: `Could not clear history: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  };

  if (loading) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Loading recent reports…
      </p>
    );
  }

  return (
    <div className="space-y-3 text-sm">
      {loadError && (
        <div role="alert" className="flex items-center gap-2 text-destructive-text">
          {loadError}
          <Button size="sm" variant="outline" onClick={() => void load()}>
            Retry
          </Button>
        </div>
      )}
      {clear.kind === "failed" && (
        <p role="alert" className="text-destructive-text">
          {clear.message}
        </p>
      )}
      <div className="flex items-center justify-between gap-2">
        <p className="text-muted-foreground">
          {status === null
            ? null
            : status.configured
              ? `Sending to Sentry (${status.source === "plugin-setting" ? "custom DSN" : status.source === "server-config" ? "server DSN" : "Omnyo default"}).`
              : "Bug reporting is disabled by setting."}
        </p>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => requestOpenBugDialog()}>
            Report a bug
          </Button>
          {(status?.recentReports.length ?? 0) > 0 ? (
            <Button
              size="sm"
              variant="ghost"
              aria-busy={clear.kind === "pending"}
              disabled={clear.kind === "pending"}
              onClick={() => void clearHistory()}
            >
              {clear.kind === "pending" ? "Clearing history…" : "Clear history"}
            </Button>
          ) : null}
        </div>
      </div>

      {status === null ? null : status.recentReports.length === 0 ? (
        <p className="text-xs text-muted-foreground">No bug reports sent yet.</p>
      ) : (
        <ul className="divide-y divide-border rounded-md border border-border">
          {status.recentReports.map((receipt) => (
            <li
              key={receipt.id}
              className="flex items-center justify-between gap-3 px-3 py-2 text-xs"
            >
              <div className="min-w-0 space-y-0.5">
                <p className="truncate font-medium text-foreground">{receipt.summary}</p>
                <p className="text-muted-foreground">
                  {receipt.view} · {receipt.routePattern} · {receipt.screenshotCount} screenshot
                  {receipt.screenshotCount === 1 ? "" : "s"}
                </p>
              </div>
              <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                #{receipt.id.slice(0, 8)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default definePluginApp((app) => {
  app.experimental_sidebarFooter.register({
    kind: "action",
    id: "report-bug",
    label: "Report a bug",
    icon: "Bug",
    onActivate: ({ openPluginDetails }) => {
      requestOpenBugDialog(openPluginDetails);
    },
  });

  app.commands.register({
    id: "open",
    title: "Report a bug",
    run: () => {
      requestOpenBugDialog();
    },
  });

  app.slots.experimental_appOverlay({
    id: "dialog",
    component: ReportBugOverlay,
  });

  app.slots.settingsSection({
    id: "recent-reports",
    title: "Recent bug reports",
    component: RecentReportsSection,
  });
});

export { requestOpenBugDialog };
