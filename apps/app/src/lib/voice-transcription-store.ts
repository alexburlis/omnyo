import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { assertNever } from "@omnyo/domain/core-ui";
import type { VoiceDiagnostic } from "@omnyo/server-contract";
import { appToast } from "@/components/ui/app-toast";
import { transcribeVoiceInput } from "@/lib/api";
import { downloadBlob } from "@/lib/download-blob";
import { fileToBase64 } from "@/lib/file-to-base64";
import {
  getNativeShell,
  shellRefreshAuth,
  shellShareFile,
} from "@/lib/native-shell/native-shell";
import { createRandomUuid } from "@/lib/random-uuid";
import {
  reportVoiceDiagnostic,
  voiceHttpStatus,
} from "@/lib/voice-diagnostics";
import {
  deleteVoiceRecordingRecovery,
  saveVoiceRecordingForRecovery,
} from "@/lib/voice-recovery-store";
import {
  holdWebInterfaceRefresh,
  registerWebInterfaceRefreshBlocker,
} from "@/lib/web-interface-refresh-blockers";

const HTML_DOCUMENT_PATTERN = /<!doctype html|<html[\s>]/i;

const AUTO_RETRY_DELAYS_MS = [1_000, 2_500] as const;

const TRANSIENT_HTTP_STATUSES = new Set([408, 429, 502, 503, 504]);

export type VoiceTranscriptionPhase =
  | { kind: "capturing" }
  | { kind: "transcribing"; attempt: number }
  | { kind: "failed"; reason: string; retryable: boolean }
  | { kind: "resolved"; text: string }
  | { kind: "cancelled" };

export interface VoiceTranscriptionSnapshot {
  id: string;
  targetKey: string;
  mode: "draft" | "send";
  durationMs: number;
  createdAtMs: number;
  phase: VoiceTranscriptionPhase;
  hasAudio: boolean;
  cancel: () => void;
  retry: () => void;
  download: () => void;
  dismiss: () => void;
}

export interface OptimisticVoiceMeta {
  jobIds: readonly string[];
  durationMs: number;
  hasUploads: boolean;
}

export interface CapturedVoiceTranscriptions {
  ids: readonly string[];
  durationMs: number;
  wait: () => Promise<string>;
  cancel: () => void;
  restore: () => void;
}

export interface FailedVoiceSendEntry {
  id: string;
  conversationKey: string;
  jobIds: readonly string[];
  durationMs: number;
  reason: string;
  prefixText: string;
  hasAttachments: boolean;
  retrySend: () => void;
  moveToDraft: () => void;
  download: () => void;
  dismiss: () => void;
}

export class VoiceTranscriptionCancelledError extends Error {
  constructor(message = "Voice transcription cancelled.") {
    super(message);
    this.name = "VoiceTranscriptionCancelledError";
  }
}

export class VoiceTranscriptionFailedError extends Error {
  readonly jobIds: readonly string[];
  readonly reason: string;

  constructor(jobIds: readonly string[], reason: string) {
    super(reason);
    this.name = "VoiceTranscriptionFailedError";
    this.jobIds = [...jobIds];
    this.reason = reason;
  }
}

export interface VoiceTranscriptionTrace {
  report: VoiceDiagnostic;
  started: number;
  failed: boolean;
}

export type VoiceTranscribeFn = (args: {
  file: File;
  promptContext?: string;
  signal?: AbortSignal;
  recordingId: string;
  attempt: number;
  willRetryProviderFailure: boolean;
}) => Promise<string>;

export interface CreateVoiceTranscriptionJobOptions {
  recordingId?: string;
  targetKey: string;
  mode: "draft" | "send";
  durationMs: number;
  promptContext?: string;
  onTranscribe?: VoiceTranscribeFn;
  onDeliverDraft?: (text: string) => void | Promise<void>;
  trace?: VoiceTranscriptionTrace;
}

interface VoiceJobAudio {
  file: File;
  mimeType: string;
  durationMs: number;
}

interface VoiceJobDeferred {
  resultPromise: Promise<string>;
  resolveResult: (text: string) => void;
  rejectResult: (error: Error) => void;
}

type VoiceJobState =
  | { kind: "capturing"; deferred: VoiceJobDeferred }
  | {
      kind: "transcribing";
      audio: VoiceJobAudio;
      attempt: number;
      generation: number;
      controller: AbortController;
      deferred: VoiceJobDeferred;
    }
  | {
      kind: "failed";
      audio: VoiceJobAudio | null;
      attempt: number;
      reason: string;
      retryable: boolean;
    }
  | { kind: "resolved"; text: string; deliveredDraft: boolean }
  | { kind: "cancelled" };

type VoiceJobDelivery =
  | { kind: "draft"; visible: boolean }
  | { kind: "send-claimed"; restoreVisible: boolean };

interface VoiceJobRecord {
  id: string;
  targetKey: string;
  mode: "draft" | "send";
  durationMs: number;
  createdAtMs: number;
  promptContext: string | undefined;
  onTranscribe: VoiceTranscribeFn;
  onDeliverDraft: ((text: string) => void | Promise<void>) | undefined;
  trace: VoiceTranscriptionTrace | undefined;
  state: VoiceJobState;
  delivery: VoiceJobDelivery;
  nextGeneration: number;
  snapshot: VoiceTranscriptionSnapshot;
}

type VoiceJobEvent =
  | {
      type: "start-transcription";
      audio: VoiceJobAudio;
      controller: AbortController;
    }
  | { type: "bump-attempt"; generation: number }
  | { type: "resolve"; generation: number; text: string }
  | { type: "fail-capture"; reason: string }
  | {
      type: "fail-transcription";
      generation: number;
      reason: string;
      retryable: boolean;
    }
  | { type: "cancel" }
  | { type: "dismiss" }
  | { type: "claim-for-send" }
  | { type: "restore-to-draft" };

type VoiceJobTransitionResult =
  | { changed: false }
  | {
      changed: true;
      generation?: number;
      deferred?: VoiceJobDeferred;
      controller?: AbortController;
      attempt?: number;
    };

function createVoiceDeferred(): VoiceJobDeferred {
  let resolveResult: (text: string) => void = () => {};

  let rejectResult: (error: Error) => void = () => {};

  const resultPromise = new Promise<string>((resolve, reject) => {
    resolveResult = resolve;
    rejectResult = reject;
  });

  resultPromise.catch(() => {});

  return { resultPromise, resolveResult, rejectResult };
}

function getJobAudio(state: VoiceJobState): VoiceJobAudio | null {
  switch (state.kind) {
    case "transcribing":
    case "failed":
      return state.audio;
    case "capturing":
    case "resolved":
    case "cancelled":
      return null;
    default:
      return assertNever(state);
  }
}

function derivePhase(state: VoiceJobState): VoiceTranscriptionPhase {
  switch (state.kind) {
    case "capturing":
      return { kind: "capturing" };
    case "transcribing":
      return { kind: "transcribing", attempt: state.attempt };
    case "failed":
      return {
        kind: "failed",
        reason: state.reason,
        retryable: state.retryable,
      };
    case "resolved":
      return { kind: "resolved", text: state.text };
    case "cancelled":
      return { kind: "cancelled" };
    default:
      return assertNever(state);
  }
}

function isJobDismissed(delivery: VoiceJobDelivery): boolean {
  switch (delivery.kind) {
    case "draft":
      return !delivery.visible;
    case "send-claimed":
      return !delivery.restoreVisible;
    default:
      return assertNever(delivery);
  }
}

function transitionVoiceJob(
  job: VoiceJobRecord,
  event: VoiceJobEvent,
): VoiceJobTransitionResult {
  switch (event.type) {
    case "start-transcription": {
      if (job.state.kind === "capturing") {
        const generation = ++job.nextGeneration;
        const attempt = 1;
        job.state = {
          kind: "transcribing",
          audio: event.audio,
          attempt,
          generation,
          controller: event.controller,
          deferred: job.state.deferred,
        };

        return { changed: true, generation, attempt };
      }

      if (
        job.state.kind === "failed" &&
        job.state.retryable &&
        job.state.audio !== null
      ) {
        const generation = ++job.nextGeneration;
        const attempt = Math.min(100, job.state.attempt + 1);
        job.state = {
          kind: "transcribing",
          audio: event.audio,
          attempt,
          generation,
          controller: event.controller,
          deferred: createVoiceDeferred(),
        };
        job.delivery =
          job.delivery.kind === "draft"
            ? { kind: "draft", visible: true }
            : { kind: "send-claimed", restoreVisible: true };

        return { changed: true, generation, attempt };
      }

      return { changed: false };
    }

    case "bump-attempt": {
      if (
        job.state.kind !== "transcribing" ||
        job.state.generation !== event.generation
      ) {
        return { changed: false };
      }

      const attempt = Math.min(100, job.state.attempt + 1);
      job.state = { ...job.state, attempt };

      return { changed: true, attempt };
    }

    case "resolve": {
      if (
        job.state.kind !== "transcribing" ||
        job.state.generation !== event.generation
      ) {
        return { changed: false };
      }

      const deferred = job.state.deferred;
      job.state = { kind: "resolved", text: event.text, deliveredDraft: false };

      return { changed: true, deferred };
    }

    case "fail-capture": {
      if (job.state.kind !== "capturing") {
        return { changed: false };
      }

      const deferred = job.state.deferred;
      job.state = {
        kind: "failed",
        audio: null,
        attempt: 0,
        reason: event.reason,
        retryable: false,
      };

      return { changed: true, deferred };
    }

    case "fail-transcription": {
      if (
        job.state.kind !== "transcribing" ||
        job.state.generation !== event.generation
      ) {
        return { changed: false };
      }

      const { deferred, audio, attempt } = job.state;
      job.state = {
        kind: "failed",
        audio,
        attempt,
        reason: event.reason,
        retryable: event.retryable,
      };

      return { changed: true, deferred };
    }

    case "cancel": {
      if (job.state.kind === "cancelled" || job.state.kind === "resolved") {
        return { changed: false };
      }

      const controller =
        job.state.kind === "transcribing" ? job.state.controller : undefined;

      const deferred =
        job.state.kind === "capturing" || job.state.kind === "transcribing"
          ? job.state.deferred
          : undefined;

      job.state = { kind: "cancelled" };
      job.delivery =
        job.delivery.kind === "draft"
          ? { kind: "draft", visible: false }
          : { kind: "send-claimed", restoreVisible: false };

      return { changed: true, controller, deferred };
    }

    case "dismiss":
      job.delivery =
        job.delivery.kind === "draft"
          ? { kind: "draft", visible: false }
          : { kind: "send-claimed", restoreVisible: false };

      return { changed: true };

    case "claim-for-send": {
      const restoreVisible = !isJobDismissed(job.delivery);
      job.mode = "send";
      job.delivery = { kind: "send-claimed", restoreVisible };

      return { changed: true };
    }

    case "restore-to-draft":
      if (job.state.kind === "cancelled" || isJobDismissed(job.delivery)) {
        return { changed: false };
      }

      job.mode = "draft";
      job.delivery = { kind: "draft", visible: true };

      return { changed: true };

    default:
      return assertNever(event);
  }
}

const MAX_COMPLETED_JOBS = 16;

const MAX_ALIAS_ENTRIES = 128;

const MAX_SNAPSHOT_ENTRIES = 128;

const MAX_FAILED_SENDS = 64;

function trimMapLru<K, V>(map: Map<K, V>, max: number): void {
  while (map.size > max) {
    const oldest = map.keys().next().value;

    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

function isTerminalVoiceJob(job: VoiceJobRecord): boolean {
  if (job.state.kind === "cancelled") return true;

  if (job.state.kind === "resolved") return true;

  if (job.state.kind === "failed" && isJobDismissed(job.delivery)) return true;

  return false;
}

function pruneCompletedVoiceJobs(): void {
  const completed: string[] = [];

  for (const [id, job] of jobs) {
    if (isTerminalVoiceJob(job)) completed.push(id);
  }

  while (completed.length > MAX_COMPLETED_JOBS) {
    const oldestId = completed.shift();

    if (oldestId === undefined) break;
    const oldestJob = jobs.get(oldestId);

    if (oldestJob === undefined) continue;
    jobs.delete(oldestId);
    jobListenersById.delete(oldestId);
    rebuildTargetSnapshot(oldestJob.targetKey);
  }
}

function deleteEmptyTargetListenerSet(key: string): void {
  const listeners = targetListeners.get(key);

  if (listeners !== undefined && listeners.size === 0) {
    targetListeners.delete(key);
  }
}

const EMPTY_JOBS: readonly VoiceTranscriptionSnapshot[] = [];

const EMPTY_FAILED_SENDS: readonly FailedVoiceSendEntry[] = [];

const jobs = new Map<string, VoiceJobRecord>();

const targetAliases = new Map<string, string>();

const targetListeners = new Map<string, Set<() => void>>();

const targetSnapshots = new Map<
  string,
  readonly VoiceTranscriptionSnapshot[]
>();

const draftDeliveryTails = new Map<string, Promise<void>>();

const jobListenersById = new Map<string, Set<() => void>>();

const optimisticMeta = new Map<string, OptimisticVoiceMeta>();

const optimisticMetaListeners = new Set<() => void>();

const failedSends = new Map<string, FailedVoiceSendEntry>();

const failedSendSnapshots = new Map<string, readonly FailedVoiceSendEntry[]>();

const failedSendListeners = new Set<() => void>();

const visibleSurfaceCounts = new Map<string, number>();

const conversationAliases = new Map<string, string>();

registerWebInterfaceRefreshBlocker(() => {
  for (const job of jobs.values()) {
    if (job.state.kind === "capturing" || job.state.kind === "transcribing") {
      return true;
    }
  }

  return false;
});

function resolveTargetKey(key: string): string {
  let current = key;
  const seen = new Set<string>();

  while (!seen.has(current)) {
    seen.add(current);
    const next = targetAliases.get(current);

    if (next === undefined) break;
    current = next;
  }

  return current;
}

function resolveConversationKey(key: string): string {
  let current = key;
  const seen = new Set<string>();

  while (!seen.has(current)) {
    seen.add(current);
    const next = conversationAliases.get(current);

    if (next === undefined) break;
    current = next;
  }

  return current;
}

function normalizeTranscript(rawText: string): string {
  return rawText.replace(/\s+/g, " ").trim();
}

function sanitizeErrorMessage(raw: string): string | null {
  let normalized = raw.replace(/\s+/g, " ").trim();

  if (normalized.length === 0) return null;
  const htmlDocumentMatch = normalized.search(HTML_DOCUMENT_PATTERN);

  if (htmlDocumentMatch >= 0) {
    normalized = normalized.slice(0, htmlDocumentMatch).trim();
  }

  if (normalized.length === 0) return null;
  normalized = normalized.replace(/^HTTP\s+\d{3}:\s*/i, "").trim();

  return normalized.length === 0 ? null : normalized;
}

export function formatVoiceErrorMessage(error: unknown): string {
  if (error instanceof DOMException) {
    switch (error.name) {
      case "NotAllowedError":
      case "SecurityError":
        return "Microphone permission denied";
      case "NotFoundError":
      case "DevicesNotFoundError":
        return "No microphone was found";
      case "NotReadableError":
      case "TrackStartError":
        return "Microphone is unavailable or already in use";
      case "AbortError":
        return "Voice capture was aborted";
      default:
        return "Failed to transcribe voice recording";
    }
  }

  if (error instanceof Error && error.message.trim().length > 0) {
    const message = sanitizeErrorMessage(error.message);

    if (message) return message;
  }

  return "Voice input failed";
}

function waitForRetryDelay(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);

  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve(true);
    }, ms);

    const onAbort = () => {
      window.clearTimeout(timer);
      resolve(false);
    };

    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function emitDiagnostic(
  trace: VoiceTranscriptionTrace | undefined,
  stage: VoiceDiagnostic["stage"],
  cause: VoiceDiagnostic["cause"],
  error?: unknown,
): void {
  if (!trace) return;

  if (cause !== "recovered") trace.failed = true;
  reportVoiceDiagnostic({
    ...trace.report,
    occurredAt: Date.now(),
    stage,
    cause,
    outcome: cause === "recovered" ? "recovered" : "failed",
    httpStatus: voiceHttpStatus(error),
    elapsedMs: Math.min(86_400_000, Math.max(0, Date.now() - trace.started)),
  });
}

function isSurfaceVisibleForJob(job: VoiceJobRecord): boolean {
  if ((visibleSurfaceCounts.get(job.id) ?? 0) > 0) return true;

  if ((visibleSurfaceCounts.get(job.targetKey) ?? 0) > 0) return true;

  for (const entry of failedSends.values()) {
    if (
      entry.jobIds.includes(job.id) &&
      ((visibleSurfaceCounts.get(entry.id) ?? 0) > 0 ||
        (visibleSurfaceCounts.get(entry.conversationKey) ?? 0) > 0)
    ) {
      return true;
    }
  }

  return false;
}

function downloadJobAudio(job: VoiceJobRecord): void {
  const audio = getJobAudio(job.state);

  if (!audio) return;
  const { file, mimeType } = audio;
  const canNativeShare = getNativeShell()?.has("share-file");

  if (canNativeShare) {
    void fileToBase64(file)
      .then((base64) =>
        shellShareFile({
          name: file.name,
          mimeType,
          base64,
        }),
      )
      .then((shared) => {
        if (!shared) downloadBlob(file, file.name);
      })
      .catch(() => downloadBlob(file, file.name));

    return;
  }

  downloadBlob(file, file.name);
}

function buildSnapshot(job: VoiceJobRecord): VoiceTranscriptionSnapshot {
  return {
    id: job.id,
    targetKey: job.targetKey,
    mode: job.mode,
    durationMs: job.durationMs,
    createdAtMs: job.createdAtMs,
    phase: derivePhase(job.state),
    hasAudio: getJobAudio(job.state) !== null,
    cancel: () => cancelVoiceTranscriptionJob(job.id),
    retry: () => retryVoiceTranscriptionJob(job.id),
    download: () => downloadJobAudio(job),
    dismiss: () => dismissVoiceTranscriptionJob(job.id),
  };
}

function isVisibleDraftJob(job: VoiceJobRecord): boolean {
  if (
    job.mode !== "draft" ||
    job.delivery.kind !== "draft" ||
    !job.delivery.visible
  ) {
    return false;
  }

  return (
    job.state.kind === "capturing" ||
    job.state.kind === "transcribing" ||
    job.state.kind === "failed"
  );
}

function rebuildTargetSnapshot(targetKey: string): void {
  const resolvedKey = resolveTargetKey(targetKey);
  const items: VoiceTranscriptionSnapshot[] = [];

  for (const job of jobs.values()) {
    if (
      resolveTargetKey(job.targetKey) === resolvedKey &&
      isVisibleDraftJob(job)
    ) {
      items.push(job.snapshot);
    }
  }

  items.sort((left, right) => left.createdAtMs - right.createdAtMs);

  if (items.length === 0) {
    targetSnapshots.delete(resolvedKey);
  } else {
    targetSnapshots.delete(resolvedKey);
    targetSnapshots.set(resolvedKey, items);
    trimMapLru(targetSnapshots, MAX_SNAPSHOT_ENTRIES);
  }

  const listeners = targetListeners.get(resolvedKey);

  if (listeners) {
    for (const listener of [...listeners]) listener();
  }
}

function notifyJobIdListeners(jobId: string): void {
  const listeners = jobListenersById.get(jobId);

  if (listeners) {
    for (const listener of [...listeners]) listener();
  }
}

function notifyJobListeners(job: VoiceJobRecord): void {
  job.snapshot = buildSnapshot(job);
  rebuildTargetSnapshot(job.targetKey);
  notifyJobIdListeners(job.id);

  if (isTerminalVoiceJob(job)) pruneCompletedVoiceJobs();
}

function rebuildFailedSendSnapshot(conversationKey: string): void {
  const resolvedKey = resolveConversationKey(conversationKey);
  const items: FailedVoiceSendEntry[] = [];

  for (const entry of failedSends.values()) {
    if (resolveConversationKey(entry.conversationKey) === resolvedKey) {
      items.push(entry);
    }
  }

  if (items.length === 0) {
    failedSendSnapshots.delete(resolvedKey);
  } else {
    failedSendSnapshots.delete(resolvedKey);
    failedSendSnapshots.set(resolvedKey, items);
    trimMapLru(failedSendSnapshots, MAX_SNAPSHOT_ENTRIES);
  }
}

function notifyFailedSendListeners(conversationKey?: string): void {
  if (conversationKey !== undefined) {
    rebuildFailedSendSnapshot(conversationKey);
  } else {
    const keys = new Set<string>(failedSendSnapshots.keys());

    for (const entry of failedSends.values()) {
      keys.add(resolveConversationKey(entry.conversationKey));
    }

    for (const key of keys) rebuildFailedSendSnapshot(key);
  }

  for (const listener of [...failedSendListeners]) listener();
}

function notifyOptimisticMetaListeners(): void {
  for (const listener of [...optimisticMetaListeners]) listener();
}

function defaultTranscribe(
  args: Parameters<VoiceTranscribeFn>[0],
): Promise<string> {
  return transcribeVoiceInput(args.file, args.promptContext, args.signal, {
    recordingId: args.recordingId,
    attempt: args.attempt,
    willRetryProviderFailure: args.willRetryProviderFailure,
  }).then((result) => result.text);
}

function enqueueDraftDelivery(job: VoiceJobRecord, text: string): void {
  if (
    !job.onDeliverDraft ||
    job.state.kind !== "resolved" ||
    job.state.deliveredDraft
  ) {
    return;
  }

  const resolvedTarget = resolveTargetKey(job.targetKey);
  const previous = draftDeliveryTails.get(resolvedTarget) ?? Promise.resolve();
  const deliver = job.onDeliverDraft;

  const next = previous
    .catch(() => {})
    .then(async () => {
      if (
        job.delivery.kind !== "draft" ||
        job.mode !== "draft" ||
        job.state.kind !== "resolved" ||
        job.state.deliveredDraft
      ) {
        return;
      }

      job.state = { ...job.state, deliveredDraft: true };
      await deliver(text);
    });

  draftDeliveryTails.set(resolvedTarget, next);
  void next.finally(() => {
    if (draftDeliveryTails.get(resolvedTarget) === next) {
      draftDeliveryTails.delete(resolvedTarget);
    }
  });
}

function showFailureToastIfHidden(job: VoiceJobRecord, reason: string): void {
  if (
    job.state.kind !== "failed" ||
    isJobDismissed(job.delivery) ||
    isSurfaceVisibleForJob(job)
  ) {
    return;
  }

  const audio = getJobAudio(job.state);

  appToast.error("Voice input failed", {
    id: job.id,
    description: reason,
    persistent: true,
    ...(audio
      ? {
          action: {
            label: "Retry",
            onClick: () => retryVoiceTranscriptionJob(job.id),
          },
          cancel: {
            label: "Download recording",
            onClick: () => downloadJobAudio(job),
          },
        }
      : {}),
  });
}

function isGenerationActive(job: VoiceJobRecord, generation: number): boolean {
  return (
    job.state.kind === "transcribing" && job.state.generation === generation
  );
}

async function runJobTranscription(
  job: VoiceJobRecord,
  generation: number,
  abortController: AbortController,
  audio: VoiceJobAudio,
  initialAttempt: number,
): Promise<void> {
  const releaseRefresh = holdWebInterfaceRefresh();
  let attempt = initialAttempt;

  if (job.trace) job.trace.report.attempt = attempt;
  appToast.dismiss(job.id);
  notifyJobListeners(job);

  let authRefreshed = false;
  let transientRetries = 0;

  try {
    for (;;) {
      let emptyTranscript = false;

      try {
        const transcript = await job.onTranscribe({
          file: audio.file,
          promptContext: job.promptContext,
          signal: abortController.signal,
          recordingId: job.id,
          attempt,
          willRetryProviderFailure:
            transientRetries < AUTO_RETRY_DELAYS_MS.length,
        });

        if (
          abortController.signal.aborted ||
          !isGenerationActive(job, generation)
        ) {
          return;
        }

        const normalized = normalizeTranscript(transcript);

        if (normalized.length === 0) {
          emptyTranscript = true;
          throw new Error("Voice transcription returned an empty result.");
        }

        const resolved = transitionVoiceJob(job, {
          type: "resolve",
          generation,
          text: normalized,
        });

        if (!resolved.changed) {
          return;
        }

        void deleteVoiceRecordingRecovery(job.id);
        appToast.dismiss(job.id);

        if (job.trace?.failed) {
          emitDiagnostic(job.trace, "delivery", "recovered");
        }

        resolved.deferred?.resolveResult(normalized);
        notifyJobListeners(job);

        if (job.mode === "draft" && job.delivery.kind === "draft") {
          enqueueDraftDelivery(job, normalized);
        }

        return;
      } catch (error) {
        if (
          abortController.signal.aborted ||
          !isGenerationActive(job, generation)
        ) {
          return;
        }

        const httpStatus = voiceHttpStatus(error);

        if (
          httpStatus === 401 &&
          !authRefreshed &&
          getNativeShell()?.has("refresh-auth")
        ) {
          authRefreshed = true;

          if (
            (await shellRefreshAuth()) &&
            !abortController.signal.aborted &&
            isGenerationActive(job, generation)
          ) {
            const bumped = transitionVoiceJob(job, {
              type: "bump-attempt",
              generation,
            });

            if (bumped.changed && bumped.attempt !== undefined) {
              attempt = bumped.attempt;

              if (job.trace) job.trace.report.attempt = attempt;
              notifyJobListeners(job);
              continue;
            }
          }
        }

        const retryDelayMs =
          !emptyTranscript &&
          (error instanceof TypeError ||
            (httpStatus !== null && TRANSIENT_HTTP_STATUSES.has(httpStatus)))
            ? AUTO_RETRY_DELAYS_MS[transientRetries]
            : undefined;

        if (retryDelayMs !== undefined) {
          transientRetries += 1;

          const canRetry = await waitForRetryDelay(
            retryDelayMs,
            abortController.signal,
          );

          if (canRetry && isGenerationActive(job, generation)) {
            const bumped = transitionVoiceJob(job, {
              type: "bump-attempt",
              generation,
            });

            if (bumped.changed && bumped.attempt !== undefined) {
              attempt = bumped.attempt;

              if (job.trace) job.trace.report.attempt = attempt;
              notifyJobListeners(job);
              continue;
            }
          }

          return;
        }

        const reason = formatVoiceErrorMessage(error);
        emitDiagnostic(
          job.trace,
          "request",
          emptyTranscript
            ? "empty_transcript"
            : httpStatus !== null
              ? "http_error"
              : "transport_error",
          error,
        );

        const failed = transitionVoiceJob(job, {
          type: "fail-transcription",
          generation,
          reason,
          retryable: true,
        });

        if (!failed.changed) {
          return;
        }

        failed.deferred?.rejectResult(
          new VoiceTranscriptionFailedError([job.id], reason),
        );
        notifyJobListeners(job);
        showFailureToastIfHidden(job, reason);

        return;
      }
    }
  } finally {
    releaseRefresh();
  }
}

export function createVoiceTranscriptionJob(
  options: CreateVoiceTranscriptionJobOptions,
): VoiceTranscriptionSnapshot {
  const id = options.recordingId ?? createRandomUuid();
  const targetKey = resolveTargetKey(options.targetKey);
  const deferred = createVoiceDeferred();

  const createdAtMs = Date.now();
  const phase: VoiceTranscriptionPhase = { kind: "capturing" };

  const initialSnapshot: VoiceTranscriptionSnapshot = {
    id,
    targetKey,
    mode: options.mode,
    durationMs: options.durationMs,
    createdAtMs,
    phase,
    hasAudio: false,
    cancel: () => cancelVoiceTranscriptionJob(id),
    retry: () => retryVoiceTranscriptionJob(id),
    download: () => {
      const job = jobs.get(id);

      if (job) downloadJobAudio(job);
    },
    dismiss: () => dismissVoiceTranscriptionJob(id),
  };

  const record: VoiceJobRecord = {
    id,
    targetKey,
    mode: options.mode,
    durationMs: options.durationMs,
    createdAtMs,
    promptContext: options.promptContext,
    onTranscribe: options.onTranscribe ?? defaultTranscribe,
    onDeliverDraft: options.onDeliverDraft,
    trace: options.trace,
    state: { kind: "capturing", deferred },
    delivery:
      options.mode === "send"
        ? { kind: "send-claimed", restoreVisible: true }
        : { kind: "draft", visible: true },
    nextGeneration: 0,
    snapshot: initialSnapshot,
  };

  jobs.set(id, record);
  rebuildTargetSnapshot(targetKey);
  notifyJobIdListeners(id);

  return record.snapshot;
}

export function attachVoiceJobAudio(id: string, audio: VoiceJobAudio): void {
  const job = jobs.get(id);

  if (!job || job.state.kind !== "capturing") return;

  const controller = new AbortController();

  const started = transitionVoiceJob(job, {
    type: "start-transcription",
    audio,
    controller,
  });

  if (
    !started.changed ||
    started.generation === undefined ||
    started.attempt === undefined
  ) {
    return;
  }

  job.durationMs = audio.durationMs;

  if (job.trace) {
    job.trace.report.durationMs = Math.min(
      86_400_000,
      Math.max(0, audio.durationMs),
    );
    job.trace.report.mime = audio.mimeType.includes("webm")
      ? "webm"
      : audio.mimeType.includes("mp4")
        ? "mp4"
        : audio.mimeType.includes("ogg")
          ? "ogg"
          : "other";
  }

  void saveVoiceRecordingForRecovery({
    recordingId: job.id,
    name: audio.file.name,
    mimeType: audio.mimeType,
    ...(job.promptContext === undefined
      ? {}
      : { promptContext: job.promptContext }),
    createdAtMs: Date.now(),
    blob: audio.file,
  });

  void runJobTranscription(
    job,
    started.generation,
    controller,
    audio,
    started.attempt,
  );
}

export function failVoiceJobCapture(
  id: string,
  reason: string,
  cause?: VoiceDiagnostic["cause"],
): void {
  const job = jobs.get(id);

  if (!job) return;

  const failed = transitionVoiceJob(job, { type: "fail-capture", reason });

  if (!failed.changed) return;

  if (cause) emitDiagnostic(job.trace, "finalizing", cause);
  failed.deferred?.rejectResult(
    new VoiceTranscriptionFailedError([job.id], reason),
  );
  notifyJobListeners(job);
  showFailureToastIfHidden(job, reason);
}

export function cancelVoiceTranscriptionJob(id: string): void {
  const job = jobs.get(id);

  if (!job) return;

  const cancelled = transitionVoiceJob(job, { type: "cancel" });

  if (!cancelled.changed) return;

  cancelled.controller?.abort();
  void deleteVoiceRecordingRecovery(job.id);
  appToast.dismiss(job.id);
  cancelled.deferred?.rejectResult(new VoiceTranscriptionCancelledError());
  notifyJobListeners(job);
}

export function retryVoiceTranscriptionJob(id: string): void {
  const job = jobs.get(id);

  if (
    !job ||
    job.state.kind !== "failed" ||
    !job.state.retryable ||
    job.state.audio === null
  ) {
    return;
  }

  const audio = job.state.audio;
  const controller = new AbortController();

  const started = transitionVoiceJob(job, {
    type: "start-transcription",
    audio,
    controller,
  });

  if (
    !started.changed ||
    started.generation === undefined ||
    started.attempt === undefined
  ) {
    return;
  }

  void runJobTranscription(
    job,
    started.generation,
    controller,
    audio,
    started.attempt,
  );
}

export function dismissVoiceTranscriptionJob(id: string): void {
  const job = jobs.get(id);

  if (!job) return;
  transitionVoiceJob(job, { type: "dismiss" });
  appToast.dismiss(job.id);
  notifyJobListeners(job);
}

export function downloadVoiceTranscriptionJob(id: string): void {
  const job = jobs.get(id);

  if (job) downloadJobAudio(job);
}

export function getVoiceTranscriptionJob(
  id: string,
): VoiceTranscriptionSnapshot | null {
  return jobs.get(id)?.snapshot ?? null;
}

export function waitForVoiceTranscriptionJob(id: string): Promise<string> {
  const job = jobs.get(id);

  if (!job) {
    return Promise.reject(new VoiceTranscriptionCancelledError());
  }

  switch (job.state.kind) {
    case "resolved":
      return Promise.resolve(job.state.text);
    case "cancelled":
      return Promise.reject(new VoiceTranscriptionCancelledError());
    case "failed":
      return Promise.reject(
        new VoiceTranscriptionFailedError([job.id], job.state.reason),
      );
    case "capturing":
    case "transcribing":
      return job.state.deferred.resultPromise;
    default:
      return assertNever(job.state);
  }
}

function buildCapturedHandle(
  jobRecords: readonly VoiceJobRecord[],
): CapturedVoiceTranscriptions {
  const ids = jobRecords.map((job) => job.id);
  const durationMs = jobRecords.reduce((sum, job) => sum + job.durationMs, 0);
  let restored = false;

  return {
    ids,
    durationMs,
    async wait() {
      const results = await Promise.all(
        jobRecords.map((job) => waitForVoiceTranscriptionJob(job.id)),
      );

      return results.filter((text) => text.length > 0).join(" ");
    },
    cancel() {
      for (const job of jobRecords) cancelVoiceTranscriptionJob(job.id);
    },
    restore() {
      if (restored) return;
      restored = true;

      for (const job of jobRecords) {
        const result = transitionVoiceJob(job, { type: "restore-to-draft" });

        if (!result.changed) continue;
        notifyJobListeners(job);

        if (job.state.kind === "resolved") {
          enqueueDraftDelivery(job, job.state.text);
        }
      }
    },
  };
}

export function createCapturedVoiceForJob(
  id: string,
): CapturedVoiceTranscriptions | null {
  const job = jobs.get(id);

  if (!job) return null;
  transitionVoiceJob(job, { type: "claim-for-send" });
  notifyJobListeners(job);

  return buildCapturedHandle([job]);
}

export function combineCapturedVoiceTranscriptions(
  handles: readonly (CapturedVoiceTranscriptions | null | undefined)[],
): CapturedVoiceTranscriptions | null {
  const records: VoiceJobRecord[] = [];
  const seen = new Set<string>();

  for (const handle of handles) {
    if (!handle) continue;

    for (const id of handle.ids) {
      if (seen.has(id)) continue;
      const record = jobs.get(id);

      if (record) {
        seen.add(id);
        records.push(record);
      }
    }
  }

  if (records.length === 0) return null;
  records.sort((left, right) => left.createdAtMs - right.createdAtMs);

  return buildCapturedHandle(records);
}

export function capturePendingVoiceTranscriptions(
  targetKey: string,
): CapturedVoiceTranscriptions | null {
  const resolvedKey = resolveTargetKey(targetKey);
  const matching: VoiceJobRecord[] = [];

  for (const job of jobs.values()) {
    if (
      resolveTargetKey(job.targetKey) === resolvedKey &&
      job.delivery.kind === "draft" &&
      job.delivery.visible &&
      job.mode === "draft" &&
      (job.state.kind === "capturing" || job.state.kind === "transcribing")
    ) {
      matching.push(job);
    }
  }

  if (matching.length === 0) return null;
  matching.sort((left, right) => left.createdAtMs - right.createdAtMs);

  for (const job of matching) {
    transitionVoiceJob(job, { type: "claim-for-send" });
    appToast.dismiss(job.id);
    job.snapshot = buildSnapshot(job);
  }

  rebuildTargetSnapshot(resolvedKey);

  for (const job of matching) notifyJobIdListeners(job.id);

  return buildCapturedHandle(matching);
}

export function moveVoiceTranscriptionJobs(
  fromTargetKey: string,
  toTargetKey: string,
): void {
  const from = resolveTargetKey(fromTargetKey);
  const to = resolveTargetKey(toTargetKey);

  if (from === to) return;

  const movedIds: string[] = [];

  for (const job of jobs.values()) {
    if (resolveTargetKey(job.targetKey) === from) {
      job.targetKey = to;
      job.snapshot = buildSnapshot(job);
      movedIds.push(job.id);
    }
  }

  const fromListeners = targetListeners.get(from);

  if (fromListeners && fromListeners.size > 0) {
    let toListeners = targetListeners.get(to);

    if (!toListeners) {
      toListeners = new Set();
      targetListeners.set(to, toListeners);
    }

    for (const listener of fromListeners) toListeners.add(listener);
    fromListeners.clear();
    targetListeners.delete(from);
  }

  targetAliases.delete(from);
  targetAliases.set(from, to);
  trimMapLru(targetAliases, MAX_ALIAS_ENTRIES);
  targetSnapshots.delete(from);
  rebuildTargetSnapshot(to);

  for (const id of movedIds) notifyJobIdListeners(id);
}

export function moveFailedVoiceSends(
  fromConversationKey: string,
  toConversationKey: string,
): void {
  const from = resolveConversationKey(fromConversationKey);
  const to = resolveConversationKey(toConversationKey);

  if (from === to) return;

  for (const entry of failedSends.values()) {
    if (resolveConversationKey(entry.conversationKey) === from) {
      failedSends.set(entry.id, { ...entry, conversationKey: to });
    }
  }

  conversationAliases.delete(from);
  conversationAliases.set(from, to);
  trimMapLru(conversationAliases, MAX_ALIAS_ENTRIES);
  failedSendSnapshots.delete(from);
  notifyFailedSendListeners(to);
}

export function registerOptimisticVoiceEntry(
  optimisticId: string,
  meta: OptimisticVoiceMeta,
): void {
  optimisticMeta.set(optimisticId, meta);
  notifyOptimisticMetaListeners();
}

export function unregisterOptimisticVoiceEntry(optimisticId: string): void {
  if (optimisticMeta.delete(optimisticId)) {
    notifyOptimisticMetaListeners();
  }
}

export function getOptimisticVoiceMeta(
  optimisticId: string | null,
): OptimisticVoiceMeta | null {
  if (!optimisticId) return null;

  return optimisticMeta.get(optimisticId) ?? null;
}

export function recordFailedVoiceSend(entry: FailedVoiceSendEntry): void {
  const resolvedKey = resolveConversationKey(entry.conversationKey);

  const normalized: FailedVoiceSendEntry = {
    ...entry,
    conversationKey: resolvedKey,
  };

  failedSends.delete(entry.id);
  failedSends.set(entry.id, normalized);
  trimMapLru(failedSends, MAX_FAILED_SENDS);

  for (const jobId of entry.jobIds) appToast.dismiss(jobId);
  notifyFailedSendListeners(resolvedKey);
}

export function dismissFailedVoiceSend(id: string): void {
  const entry = failedSends.get(id);

  if (!entry) return;
  failedSends.delete(id);

  for (const jobId of entry.jobIds) appToast.dismiss(jobId);
  notifyFailedSendListeners(entry.conversationKey);
}

export function formatVoiceDuration(durationMs: number): string | null {
  if (!Number.isFinite(durationMs) || durationMs < 1_000) return null;
  const totalSeconds = Math.floor(durationMs / 1_000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;

  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

export function useDraftVoiceTranscriptions(
  targetKey: string | null,
): readonly VoiceTranscriptionSnapshot[] {
  return useSyncExternalStore(
    useMemo(
      () => (listener: () => void) => {
        if (targetKey === null) return () => {};

        const resolved = resolveTargetKey(targetKey);
        let set = targetListeners.get(resolved);

        if (!set) {
          set = new Set();
          targetListeners.set(resolved, set);
        }

        set.add(listener);

        return () => {
          const currentKey = resolveTargetKey(targetKey);
          targetListeners.get(currentKey)?.delete(listener);
          deleteEmptyTargetListenerSet(currentKey);
          set.delete(listener);
          deleteEmptyTargetListenerSet(resolved);
        };
      },
      [targetKey],
    ),
    () => {
      if (targetKey === null) return EMPTY_JOBS;

      return targetSnapshots.get(resolveTargetKey(targetKey)) ?? EMPTY_JOBS;
    },
    () => EMPTY_JOBS,
  );
}

function snapshotListMatches(
  left: readonly VoiceTranscriptionSnapshot[],
  right: readonly VoiceTranscriptionSnapshot[],
): boolean {
  if (left.length !== right.length) return false;

  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }

  return true;
}

export function subscribeVoiceTranscriptionJob(
  id: string,
  listener: () => void,
): () => void {
  let listeners = jobListenersById.get(id);

  if (!listeners) {
    listeners = new Set();
    jobListenersById.set(id, listeners);
  }

  listeners.add(listener);

  return () => {
    const current = jobListenersById.get(id);

    if (!current) return;
    current.delete(listener);

    if (current.size === 0) jobListenersById.delete(id);
  };
}

export function useVoiceTranscriptionJobsByIds(
  jobIds: readonly string[],
): readonly VoiceTranscriptionSnapshot[] {
  const key = jobIds.join("\0");

  const cacheRef = useRef<{
    key: string;
    snapshots: readonly VoiceTranscriptionSnapshot[];
  } | null>(null);

  const subscribe = useMemo(
    () => (listener: () => void) => {
      if (key.length === 0) return () => {};

      const unsubscribes = key
        .split("\0")
        .map((id) => subscribeVoiceTranscriptionJob(id, listener));

      return () => {
        for (const unsubscribe of unsubscribes) {
          unsubscribe();
        }
      };
    },
    [key],
  );

  return useSyncExternalStore(
    subscribe,
    () => {
      if (key.length === 0) return EMPTY_JOBS;

      const next = key.split("\0").flatMap((id) => {
        const job = jobs.get(id);

        return job ? [job.snapshot] : [];
      });

      const cached = cacheRef.current;

      if (
        cached !== null &&
        cached.key === key &&
        snapshotListMatches(cached.snapshots, next)
      ) {
        return cached.snapshots;
      }

      const stable = next.length === 0 ? EMPTY_JOBS : next;
      cacheRef.current = { key, snapshots: stable };

      return stable;
    },
    () => EMPTY_JOBS,
  );
}

export function useOptimisticVoiceMeta(
  optimisticId: string | null,
): OptimisticVoiceMeta | null {
  return useSyncExternalStore(
    (listener) => {
      if (!optimisticId) return () => {};

      optimisticMetaListeners.add(listener);

      return () => {
        optimisticMetaListeners.delete(listener);
      };
    },
    () => getOptimisticVoiceMeta(optimisticId),
    () => null,
  );
}

export function useFailedVoiceSends(
  conversationKey: string | null,
): readonly FailedVoiceSendEntry[] {
  return useSyncExternalStore(
    (listener) => {
      if (!conversationKey) return () => {};

      failedSendListeners.add(listener);

      return () => {
        failedSendListeners.delete(listener);
      };
    },
    () => {
      if (!conversationKey) return EMPTY_FAILED_SENDS;

      return (
        failedSendSnapshots.get(resolveConversationKey(conversationKey)) ??
        EMPTY_FAILED_SENDS
      );
    },
    () => EMPTY_FAILED_SENDS,
  );
}

export function useVoiceSurfaceVisibility(keys: readonly string[]): void {
  const signature = keys.join("\0");

  useEffect(() => {
    if (signature.length === 0) return;
    const activeKeys = signature.split("\0").filter((item) => item.length > 0);

    for (const key of activeKeys) {
      visibleSurfaceCounts.set(key, (visibleSurfaceCounts.get(key) ?? 0) + 1);
    }

    return () => {
      for (const key of activeKeys) {
        const next = (visibleSurfaceCounts.get(key) ?? 1) - 1;

        if (next <= 0) visibleSurfaceCounts.delete(key);
        else visibleSurfaceCounts.set(key, next);
      }
    };
  }, [signature]);
}

export function resetVoiceTranscriptionStoreForTest(): void {
  for (const job of jobs.values()) {
    if (job.state.kind === "transcribing") {
      job.state.controller.abort();
    }
  }

  jobs.clear();
  targetAliases.clear();
  targetListeners.clear();
  targetSnapshots.clear();
  draftDeliveryTails.clear();
  jobListenersById.clear();
  optimisticMeta.clear();
  optimisticMetaListeners.clear();
  failedSends.clear();
  failedSendSnapshots.clear();
  failedSendListeners.clear();
  visibleSurfaceCounts.clear();
  conversationAliases.clear();
}
