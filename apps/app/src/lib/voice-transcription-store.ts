import { useEffect, useMemo, useSyncExternalStore } from "react";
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
  phase: VoiceTranscriptionPhase;
  audio: VoiceJobAudio | null;
  controller: AbortController | null;
  attempt: number;
  inFlight: boolean;
  claimed: boolean;
  deliveredDraft: boolean;
  dismissed: boolean;
  resultPromise: Promise<string>;
  resolveResult: (text: string) => void;
  rejectResult: (error: Error) => void;
  snapshot: VoiceTranscriptionSnapshot;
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

const jobListeners = new Set<() => void>();

const optimisticMeta = new Map<string, OptimisticVoiceMeta>();

const optimisticMetaListeners = new Set<() => void>();

const failedSends = new Map<string, FailedVoiceSendEntry>();

const failedSendSnapshots = new Map<string, readonly FailedVoiceSendEntry[]>();

const failedSendListeners = new Set<() => void>();

const visibleSurfaceCounts = new Map<string, number>();

const conversationAliases = new Map<string, string>();

registerWebInterfaceRefreshBlocker(() => {
  for (const job of jobs.values()) {
    if (job.phase.kind === "capturing" || job.phase.kind === "transcribing") {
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
  if (!job.audio) return;
  const { file, mimeType } = job.audio;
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
    phase: job.phase,
    hasAudio: job.audio !== null,
    cancel: () => cancelVoiceTranscriptionJob(job.id),
    retry: () => retryVoiceTranscriptionJob(job.id),
    download: () => downloadJobAudio(job),
    dismiss: () => dismissVoiceTranscriptionJob(job.id),
  };
}

function isVisibleDraftJob(job: VoiceJobRecord): boolean {
  if (job.claimed || job.dismissed || job.mode !== "draft") return false;

  return (
    job.phase.kind === "capturing" ||
    job.phase.kind === "transcribing" ||
    job.phase.kind === "failed"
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
  targetSnapshots.set(resolvedKey, items.length === 0 ? EMPTY_JOBS : items);

  const listeners = targetListeners.get(resolvedKey);

  if (listeners) {
    for (const listener of [...listeners]) listener();
  }
}

function notifyJobListeners(job: VoiceJobRecord): void {
  job.snapshot = buildSnapshot(job);
  rebuildTargetSnapshot(job.targetKey);

  for (const listener of [...jobListeners]) listener();
}

function rebuildFailedSendSnapshot(conversationKey: string): void {
  const resolvedKey = resolveConversationKey(conversationKey);
  const items: FailedVoiceSendEntry[] = [];

  for (const entry of failedSends.values()) {
    if (resolveConversationKey(entry.conversationKey) === resolvedKey) {
      items.push(entry);
    }
  }

  failedSendSnapshots.set(
    resolvedKey,
    items.length === 0 ? EMPTY_FAILED_SENDS : items,
  );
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

function resetJobResultPromise(job: VoiceJobRecord): void {
  let resolveResult: (text: string) => void = () => {};

  let rejectResult: (error: Error) => void = () => {};

  const resultPromise = new Promise<string>((resolve, reject) => {
    resolveResult = resolve;
    rejectResult = reject;
  });

  resultPromise.catch(() => {});
  job.resultPromise = resultPromise;
  job.resolveResult = resolveResult;
  job.rejectResult = rejectResult;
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
  if (job.deliveredDraft || !job.onDeliverDraft) return;
  const resolvedTarget = resolveTargetKey(job.targetKey);
  const previous = draftDeliveryTails.get(resolvedTarget) ?? Promise.resolve();
  const deliver = job.onDeliverDraft;

  const next = previous
    .catch(() => {})
    .then(async () => {
      if (job.claimed || job.mode !== "draft" || job.deliveredDraft) return;

      if (job.phase.kind !== "resolved") return;
      job.deliveredDraft = true;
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
  if (isSurfaceVisibleForJob(job)) return;

  appToast.error("Voice input failed", {
    id: job.id,
    description: reason,
    persistent: true,
    ...(job.audio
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

function isJobCancelled(job: VoiceJobRecord): boolean {
  return job.phase.kind === "cancelled";
}

async function runJobTranscription(job: VoiceJobRecord): Promise<void> {
  if (job.inFlight || !job.audio) return;

  if (job.phase.kind === "cancelled" || job.phase.kind === "resolved") return;

  job.inFlight = true;
  const releaseRefresh = holdWebInterfaceRefresh();
  const abortController = new AbortController();
  job.controller = abortController;
  job.attempt = Math.min(100, job.attempt + 1);

  if (job.trace) job.trace.report.attempt = job.attempt;
  job.phase = { kind: "transcribing", attempt: job.attempt };
  appToast.dismiss(job.id);
  notifyJobListeners(job);

  let authRefreshed = false;
  let transientRetries = 0;

  try {
    for (;;) {
      let emptyTranscript = false;

      try {
        const transcript = await job.onTranscribe({
          file: job.audio.file,
          promptContext: job.promptContext,
          signal: abortController.signal,
          recordingId: job.id,
          attempt: job.attempt,
          willRetryProviderFailure:
            transientRetries < AUTO_RETRY_DELAYS_MS.length,
        });

        if (abortController.signal.aborted || isJobCancelled(job)) {
          return;
        }

        const normalized = normalizeTranscript(transcript);

        if (normalized.length === 0) {
          emptyTranscript = true;
          throw new Error("Voice transcription returned an empty result.");
        }

        job.phase = { kind: "resolved", text: normalized };
        job.controller = null;
        void deleteVoiceRecordingRecovery(job.id);
        appToast.dismiss(job.id);

        if (job.trace?.failed) {
          emitDiagnostic(job.trace, "delivery", "recovered");
        }

        job.resolveResult(normalized);
        notifyJobListeners(job);

        if (job.mode === "draft" && !job.claimed) {
          enqueueDraftDelivery(job, normalized);
        }

        return;
      } catch (error) {
        if (abortController.signal.aborted || isJobCancelled(job)) {
          return;
        }

        const httpStatus = voiceHttpStatus(error);

        if (
          httpStatus === 401 &&
          !authRefreshed &&
          getNativeShell()?.has("refresh-auth")
        ) {
          authRefreshed = true;

          if ((await shellRefreshAuth()) && !abortController.signal.aborted) {
            job.attempt = Math.min(100, job.attempt + 1);

            if (job.trace) job.trace.report.attempt = job.attempt;
            job.phase = { kind: "transcribing", attempt: job.attempt };
            notifyJobListeners(job);
            continue;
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

          if (canRetry && !isJobCancelled(job)) {
            job.attempt = Math.min(100, job.attempt + 1);

            if (job.trace) job.trace.report.attempt = job.attempt;
            job.phase = { kind: "transcribing", attempt: job.attempt };
            notifyJobListeners(job);
            continue;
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
        job.controller = null;
        job.phase = { kind: "failed", reason, retryable: true };
        job.rejectResult(new VoiceTranscriptionFailedError([job.id], reason));
        notifyJobListeners(job);
        showFailureToastIfHidden(job, reason);

        return;
      }
    }
  } finally {
    job.inFlight = false;

    if (job.controller === abortController) job.controller = null;
    releaseRefresh();
  }
}

export function createVoiceTranscriptionJob(
  options: CreateVoiceTranscriptionJobOptions,
): VoiceTranscriptionSnapshot {
  const id = options.recordingId ?? createRandomUuid();
  const targetKey = resolveTargetKey(options.targetKey);
  let resolveResult: (text: string) => void = () => {};

  let rejectResult: (error: Error) => void = () => {};

  const resultPromise = new Promise<string>((resolve, reject) => {
    resolveResult = resolve;
    rejectResult = reject;
  });

  resultPromise.catch(() => {});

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
    phase,
    audio: null,
    controller: null,
    attempt: 0,
    inFlight: false,
    claimed: options.mode === "send",
    deliveredDraft: false,
    dismissed: false,
    resultPromise,
    resolveResult,
    rejectResult,
    snapshot: initialSnapshot,
  };

  jobs.set(id, record);
  rebuildTargetSnapshot(targetKey);

  for (const listener of [...jobListeners]) listener();

  return record.snapshot;
}

export function attachVoiceJobAudio(id: string, audio: VoiceJobAudio): void {
  const job = jobs.get(id);

  if (!job || job.phase.kind === "cancelled") return;

  job.audio = audio;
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

  void runJobTranscription(job);
}

export function failVoiceJobCapture(
  id: string,
  reason: string,
  cause?: VoiceDiagnostic["cause"],
): void {
  const job = jobs.get(id);

  if (!job || job.phase.kind === "cancelled") return;

  if (cause) emitDiagnostic(job.trace, "finalizing", cause);
  job.controller?.abort();
  job.controller = null;
  job.phase = { kind: "failed", reason, retryable: false };
  job.rejectResult(new VoiceTranscriptionFailedError([job.id], reason));
  notifyJobListeners(job);
  showFailureToastIfHidden(job, reason);
}

export function cancelVoiceTranscriptionJob(id: string): void {
  const job = jobs.get(id);

  if (!job || job.phase.kind === "cancelled" || job.phase.kind === "resolved") {
    return;
  }

  const controller = job.controller;
  job.controller = null;
  job.phase = { kind: "cancelled" };
  job.dismissed = true;
  controller?.abort();
  void deleteVoiceRecordingRecovery(job.id);
  appToast.dismiss(job.id);
  job.rejectResult(new VoiceTranscriptionCancelledError());
  notifyJobListeners(job);
}

export function retryVoiceTranscriptionJob(id: string): void {
  const job = jobs.get(id);

  if (!job || !job.audio) return;

  if (job.phase.kind !== "failed") return;

  resetJobResultPromise(job);
  job.dismissed = false;
  void runJobTranscription(job);
}

export function dismissVoiceTranscriptionJob(id: string): void {
  const job = jobs.get(id);

  if (!job) return;
  job.dismissed = true;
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

  if (job.phase.kind === "resolved") {
    return Promise.resolve(job.phase.text);
  }

  if (job.phase.kind === "cancelled") {
    return Promise.reject(new VoiceTranscriptionCancelledError());
  }

  if (job.phase.kind === "failed") {
    return Promise.reject(
      new VoiceTranscriptionFailedError([job.id], job.phase.reason),
    );
  }

  return job.resultPromise;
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
        if (job.phase.kind === "cancelled" || job.dismissed) continue;
        job.claimed = false;
        job.mode = "draft";
        notifyJobListeners(job);

        if (job.phase.kind === "resolved") {
          enqueueDraftDelivery(job, job.phase.text);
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
  job.claimed = true;
  job.mode = "send";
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
      !job.claimed &&
      !job.dismissed &&
      job.mode === "draft" &&
      (job.phase.kind === "capturing" || job.phase.kind === "transcribing")
    ) {
      matching.push(job);
    }
  }

  if (matching.length === 0) return null;
  matching.sort((left, right) => left.createdAtMs - right.createdAtMs);

  for (const job of matching) {
    job.claimed = true;
    job.mode = "send";
    appToast.dismiss(job.id);
    job.snapshot = buildSnapshot(job);
  }

  rebuildTargetSnapshot(resolvedKey);

  for (const listener of [...jobListeners]) listener();

  return buildCapturedHandle(matching);
}

export function moveVoiceTranscriptionJobs(
  fromTargetKey: string,
  toTargetKey: string,
): void {
  const from = resolveTargetKey(fromTargetKey);
  const to = resolveTargetKey(toTargetKey);

  if (from === to) return;

  for (const job of jobs.values()) {
    if (resolveTargetKey(job.targetKey) === from) {
      job.targetKey = to;
      job.snapshot = buildSnapshot(job);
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
  }

  targetAliases.set(from, to);
  targetSnapshots.delete(from);
  rebuildTargetSnapshot(to);

  for (const listener of [...jobListeners]) listener();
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

  conversationAliases.set(from, to);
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

  failedSends.set(entry.id, normalized);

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
          set.delete(listener);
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

const jobsByIdCache = new Map<
  string,
  { snapshots: readonly VoiceTranscriptionSnapshot[] }
>();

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

export function useVoiceTranscriptionJobsByIds(
  jobIds: readonly string[],
): readonly VoiceTranscriptionSnapshot[] {
  const key = jobIds.join("\0");

  return useSyncExternalStore(
    (listener) => {
      if (jobIds.length === 0) return () => {};

      jobListeners.add(listener);

      return () => {
        jobListeners.delete(listener);
      };
    },
    () => {
      if (key.length === 0) return EMPTY_JOBS;

      const next = jobIds.flatMap((id) => {
        const job = jobs.get(id);

        return job ? [job.snapshot] : [];
      });

      const cached = jobsByIdCache.get(key);

      if (cached && snapshotListMatches(cached.snapshots, next)) {
        return cached.snapshots;
      }

      const stable = next.length === 0 ? EMPTY_JOBS : next;
      jobsByIdCache.set(key, { snapshots: stable });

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
    job.controller?.abort();
  }

  jobs.clear();
  targetAliases.clear();
  targetListeners.clear();
  targetSnapshots.clear();
  draftDeliveryTails.clear();
  jobListeners.clear();
  optimisticMeta.clear();
  optimisticMetaListeners.clear();
  failedSends.clear();
  failedSendSnapshots.clear();
  failedSendListeners.clear();
  visibleSurfaceCounts.clear();
  conversationAliases.clear();
  jobsByIdCache.clear();
}
