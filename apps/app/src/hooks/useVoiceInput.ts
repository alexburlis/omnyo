import { fileToBase64 } from "@/lib/file-to-base64";
import {
  getNativeShell,
  isNativeIosShell,
  shellOpenSettings,
  shellRefreshAuth,
  shellSetKeepAwake,
  shellShareFile,
} from "@/lib/native-shell/native-shell";
import {
  deleteVoiceRecordingRecovery,
  pruneVoiceRecordingRecoveries,
  saveVoiceRecordingForRecovery,
} from "@/lib/voice-recovery-store";
import { createMicrophoneRecordingStream } from "@/lib/microphone-recording-stream";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  holdWebInterfaceRefresh,
  registerWebInterfaceRefreshBlocker,
} from "@/lib/web-interface-refresh-blockers";
import { useMicrophoneSignal } from "./useMicrophoneSignal";
import { useAudioInputDevices } from "./useAudioInputDevices";
import { appToast } from "@/components/ui/app-toast";
import { downloadBlob } from "@/lib/download-blob";
import {
  attachVoiceJobAudio,
  createVoiceTranscriptionJob,
  failVoiceJobCapture,
  type VoiceTranscriptionSnapshot,
} from "@/lib/voice-transcription-store";
import { createRandomUuid } from "@/lib/random-uuid";
import type { VoiceDiagnostic } from "@omnyo/server-contract";
import {
  initializeVoiceDiagnostics,
  reportVoiceDiagnostic,
  voiceClientIdentity,
  voiceCaptureCause,
  voiceHttpStatus,
} from "@/lib/voice-diagnostics";
import {
  requestAudioInputStream,
  useAudioInputDevicePreferenceValue,
} from "@/lib/audio-input-device-preference";
import {
  isDocumentVisible,
  subscribeToDocumentVisibility,
} from "@/lib/document-visibility";
import {
  readVoiceSupportEnvironment,
  resolveVoiceSupport,
  voiceUnsupportedMessage,
  type VoiceUnsupportedReason,
} from "./voice-input-support";

type VoiceInputState =
  | "idle"
  | "starting"
  | "recording"
  | "transcribing"
  | "error";

interface UseVoiceInputOptions {
  backgroundTranscription?: boolean;
  backgroundTargetKey?: string;
  onTranscript: (transcript: string) => void | Promise<void>;
  onTranscribe: (args: {
    file: File;
    promptContext?: string;
    signal?: AbortSignal;
    recordingId: string;
    attempt: number;
    willRetryProviderFailure: boolean;
  }) => Promise<string>;
  getPromptContext?: () => string | undefined;
  onPrepare?: () => void;
}

interface VoiceRecording {
  trace: VoiceTrace;
  snapshot(): void;
  background: boolean;
  chunks: Blob[];
  startedAtMs: number | null;
  promptContext: string | undefined;
  shouldTranscribe: boolean;
  accepted: boolean;
  storeJobId: string | null;
  onTranscript: UseVoiceInputOptions["onTranscript"];
  onTranscriptionError: (() => void) | undefined;
  onCaptureReleased: (() => void) | undefined;
  previousDelivery: Promise<void>;
  releaseDelivery: (() => void) | null;
  ownedStream: MediaStream | null;
  ownedRecordingStream: ReturnType<
    typeof createMicrophoneRecordingStream
  > | null;
}

const MIN_RECORDING_DURATION_MS = 1_000;

const CHUNK_TIMESLICE_MS = 250;

const HTML_DOCUMENT_PATTERN = /<!doctype html|<html[\s>]/i;

const AUTO_RETRY_DELAYS_MS = [1_000, 2_500] as const;

const TRANSIENT_HTTP_STATUSES = new Set([408, 429, 502, 503, 504]);

function waitForRetryDelay(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) {
    return Promise.resolve(false);
  }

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

function releaseDetachedRecordingCapture(recording: VoiceRecording): void {
  recording.ownedRecordingStream?.close();
  recording.ownedRecordingStream = null;
  recording.ownedStream?.getTracks().forEach((track) => track.stop());
  recording.ownedStream = null;
}

function createVoiceTrace() {
  const started = Date.now();

  const report: VoiceDiagnostic = {
    recordingId: createRandomUuid(),
    attempt: 1,
    occurredAt: started,
    ...voiceClientIdentity(),
    outcome: "failed",
    stage: "starting",
    cause: "capture_failed",
    httpStatus: null,
    elapsedMs: 0,
    durationMs: 0,
    audioBytes: 0,
    chunkCount: 0,
    mime: "none",
    recorderState: "unknown",
    audioContextState: "unknown",
    trackState: "unknown",
    trackMuted: null,
    silent: false,
    wasHidden: !isDocumentVisible(),
  };

  return { report, started, failed: false };
}

type VoiceTrace = ReturnType<typeof createVoiceTrace>;

function emitVoiceDiagnostic(
  trace: VoiceTrace,
  stage: VoiceDiagnostic["stage"],
  cause: VoiceDiagnostic["cause"],
  error?: unknown,
): void {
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

function normalizeTranscript(rawText: string): string {
  return rawText.replace(/\s+/g, " ").trim();
}

function sanitizeErrorMessage(raw: string): string | null {
  let normalized = raw.replace(/\s+/g, " ").trim();

  if (normalized.length === 0) {
    return null;
  }

  const htmlDocumentMatch = normalized.search(HTML_DOCUMENT_PATTERN);

  if (htmlDocumentMatch >= 0) {
    normalized = normalized.slice(0, htmlDocumentMatch).trim();
  }

  if (normalized.length === 0) {
    return null;
  }

  normalized = normalized.replace(/^HTTP\s+\d{3}:\s*/i, "").trim();

  if (normalized.length === 0) {
    return null;
  }

  return normalized;
}

function resolveRecordingErrorMessage(
  error: unknown,
  hasPreferredAudioInput = false,
): string {
  if (error instanceof DOMException) {
    switch (error.name) {
      case "NotAllowedError":
      case "SecurityError":
        return "Microphone permission denied";
      case "NotFoundError":
      case "DevicesNotFoundError":
        return hasPreferredAudioInput
          ? "Selected microphone was not found"
          : "No microphone was found";
      case "NotReadableError":
      case "TrackStartError":
        return "Microphone is unavailable or already in use";
      case "AbortError":
        return "Voice capture was aborted";
      default:
        return "Failed to start voice recording";
    }
  }

  if (error instanceof Error && error.message.trim().length > 0) {
    const message = sanitizeErrorMessage(error.message);

    if (message) {
      return message;
    }
  }

  return "Voice input failed";
}

function resolvePreferredAudioMimeType(): string | null {
  if (typeof MediaRecorder === "undefined") return null;
  const candidates = ["audio/webm", "audio/mp4", "audio/ogg"];

  for (const candidate of candidates) {
    if (MediaRecorder.isTypeSupported(candidate)) {
      return candidate;
    }
  }

  return null;
}

function createRecordingFile(audioBlob: Blob, mimeType: string): File {
  const extension = mimeType.includes("ogg")
    ? "ogg"
    : mimeType.includes("mp4")
      ? "mp4"
      : "webm";

  return new File([audioBlob], `recording.${extension}`, {
    type: mimeType,
  });
}

export function useVoiceInput(options: UseVoiceInputOptions) {
  const preferredAudioInputDeviceId = useAudioInputDevicePreferenceValue();

  const {
    devices,
    hasDeviceAccess,
    refresh: refreshDevices,
  } = useAudioInputDevices();

  const [captureError, setCaptureError] = useState<string | null>(null);
  const traceRef = useRef<VoiceTrace | null>(null);

  const recordingStreamRef = useRef<ReturnType<
    typeof createMicrophoneRecordingStream
  > | null>(null);

  const deviceRequestRef = useRef(0);
  const startingRef = useRef(false);
  const recordingPreferenceRef = useRef(preferredAudioInputDeviceId);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recordingRef = useRef<VoiceRecording | null>(null);
  const stoppedRecordingRef = useRef<VoiceRecording | null>(null);
  const deliveryTailRef = useRef(Promise.resolve());
  const transcriptionAbortRef = useRef<AbortController | null>(null);
  const wakeLockSentinelRef = useRef<WakeLockSentinel | null>(null);
  const wakeLockRequestRef = useRef<Promise<void> | null>(null);
  const shouldHoldWakeLockRef = useRef(false);
  const optionsRef = useRef(options);
  optionsRef.current = options;

  useEffect(
    () =>
      registerWebInterfaceRefreshBlocker(
        () =>
          startingRef.current ||
          recordingRef.current !== null ||
          stoppedRecordingRef.current !== null,
      ),
    [],
  );

  const [state, setState] = useState<VoiceInputState>("idle");
  const [isSupported, setIsSupported] = useState(false);

  const [unsupportedReason, setUnsupportedReason] =
    useState<VoiceUnsupportedReason | null>("unsupported-browser");

  const [stream, setStream] = useState<MediaStream | null>(null);

  const { silent } = useMicrophoneSignal(stream, false);
  const silentRef = useRef(silent);
  silentRef.current = silent;

  useEffect(() => {
    initializeVoiceDiagnostics();
    void pruneVoiceRecordingRecoveries();
  }, []);

  useEffect(() => {
    setCaptureError(null);
  }, [preferredAudioInputDeviceId]);

  useEffect(() => {
    if (!stream) return;
    const tracks = stream.getAudioTracks();

    const update = () => {
      setCaptureError(
        tracks.some((track) => track.readyState === "ended")
          ? "Microphone disconnected during recording. Choose another microphone."
          : tracks.some((track) => track.muted)
            ? "Microphone is not providing audio. Check your microphone or choose another."
            : null,
      );
    };

    update();

    for (const track of tracks) {
      track.addEventListener("mute", update);
      track.addEventListener("unmute", update);
      track.addEventListener("ended", update);
    }

    return () => {
      for (const track of tracks) {
        track.removeEventListener("mute", update);
        track.removeEventListener("unmute", update);
        track.removeEventListener("ended", update);
      }
    };
  }, [stream]);

  const showError = useCallback(
    (
      message: string,
      recordingId?: string,
      action?: { label: string; onClick: () => void },
    ) => {
      setState("error");
      appToast.error("Voice input failed", {
        id: recordingId,
        description: message,
        persistent: true,
        ...(action ? { action } : {}),
      });
    },
    [],
  );

  const stopMediaStream = useCallback(() => {
    deviceRequestRef.current += 1;
    recordingStreamRef.current?.close();
    recordingStreamRef.current = null;
    const stream = streamRef.current;

    if (!stream) return;
    stream.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    setStream(null);
  }, []);

  const switchMicrophone = useCallback(
    async (deviceId: string | null) => {
      const recordingStream = recordingStreamRef.current;

      if (!recordingStream) return;
      const request = ++deviceRequestRef.current;

      try {
        const next = await requestAudioInputStream(
          navigator.mediaDevices,
          deviceId,
        );

        if (
          deviceRequestRef.current !== request ||
          recordingStreamRef.current !== recordingStream
        ) {
          next.getTracks().forEach((track) => track.stop());

          return;
        }

        try {
          recordingStream.replace(next);
        } catch (error) {
          next.getTracks().forEach((track) => track.stop());
          throw error;
        }

        const previous = streamRef.current;
        streamRef.current = next;

        if (recordingRef.current) {
          recordingRef.current.ownedStream = next;
        }

        setStream(next);
        previous?.getTracks().forEach((track) => track.stop());
        setCaptureError(null);
        void refreshDevices();
      } catch (error) {
        if (
          deviceRequestRef.current === request &&
          recordingStreamRef.current === recordingStream
        ) {
          setCaptureError(resolveRecordingErrorMessage(error));
        }
      }
    },
    [refreshDevices],
  );

  useEffect(() => {
    if (state !== "recording" || !stream) return;

    const recover = () => {
      if (!recordingStreamRef.current) return;
      setCaptureError(
        "Microphone disconnected. Switching to an available microphone…",
      );
      void switchMicrophone(null);
    };

    const tracks = stream.getAudioTracks();

    for (const track of tracks) track.addEventListener("ended", recover);

    return () => {
      for (const track of tracks) track.removeEventListener("ended", recover);
    };
  }, [state, stream, switchMicrophone]);

  useEffect(() => {
    if (
      state === "recording" &&
      recordingPreferenceRef.current !== preferredAudioInputDeviceId
    ) {
      recordingPreferenceRef.current = preferredAudioInputDeviceId;
      void switchMicrophone(preferredAudioInputDeviceId);
    }
  }, [state, preferredAudioInputDeviceId, switchMicrophone]);

  const requestRecordingWakeLock = useCallback(() => {
    shellSetKeepAwake(true);

    if (
      typeof window === "undefined" ||
      typeof navigator === "undefined" ||
      typeof document === "undefined" ||
      !("wakeLock" in navigator) ||
      window.isSecureContext === false ||
      document.visibilityState !== "visible"
    ) {
      return;
    }

    const wakeLock = navigator.wakeLock;

    if (!wakeLock) {
      return;
    }

    const currentSentinel = wakeLockSentinelRef.current;

    if (currentSentinel && !currentSentinel.released) {
      return;
    }

    if (wakeLockRequestRef.current) {
      return;
    }

    wakeLockRequestRef.current = wakeLock
      .request("screen")
      .then((sentinel) => {
        if (!shouldHoldWakeLockRef.current) {
          if (!sentinel.released) {
            void sentinel.release().catch(() => {});
          }

          return;
        }

        wakeLockSentinelRef.current = sentinel;
        sentinel.addEventListener("release", () => {
          if (wakeLockSentinelRef.current === sentinel) {
            wakeLockSentinelRef.current = null;
          }
        });
      })
      .catch(() => {})
      .finally(() => {
        wakeLockRequestRef.current = null;
      });
  }, []);

  const releaseRecordingWakeLock = useCallback(() => {
    if (shouldHoldWakeLockRef.current) {
      shellSetKeepAwake(false);
    }

    shouldHoldWakeLockRef.current = false;

    const sentinel = wakeLockSentinelRef.current;
    wakeLockSentinelRef.current = null;

    if (!sentinel || sentinel.released) {
      return;
    }

    void sentinel.release().catch(() => {});
  }, []);

  useEffect(() => {
    const support = resolveVoiceSupport(readVoiceSupportEnvironment());
    setIsSupported(support.isSupported);
    setUnsupportedReason(support.reason);
  }, []);

  useEffect(() => {
    return () => {
      const recorder = mediaRecorderRef.current;
      const recording = recordingRef.current;
      let keepBackgroundStreamAlive = false;

      if (recorder && recorder.state === "recording") {
        if (recording?.background) {
          recording.shouldTranscribe = true;
          recording.accepted = true;
          const bgTargetKey = optionsRef.current.backgroundTargetKey;

          if (bgTargetKey && !recording.storeJobId) {
            const startedAtMs = recording.startedAtMs ?? Date.now();
            const durationMs = Math.max(0, Date.now() - startedAtMs);

            if (durationMs >= MIN_RECORDING_DURATION_MS) {
              const job = createVoiceTranscriptionJob({
                recordingId: recording.trace.report.recordingId,
                targetKey: bgTargetKey,
                mode: "draft",
                durationMs,
                promptContext: recording.promptContext,
                onTranscribe: optionsRef.current.onTranscribe,
                onDeliverDraft: recording.onTranscript,
                trace: recording.trace,
              });

              recording.storeJobId = job.id;
            }
          }

          if (!recording.storeJobId) {
            recording.previousDelivery = deliveryTailRef.current;
            deliveryTailRef.current = new Promise<void>((resolve) => {
              recording.releaseDelivery = resolve;
            });
          }

          recording.snapshot();
          keepBackgroundStreamAlive = true;
          deviceRequestRef.current += 1;
          recordingStreamRef.current = null;
          streamRef.current = null;
        } else if (recording) recording.shouldTranscribe = false;

        try {
          recorder.stop();
        } catch {
          if (keepBackgroundStreamAlive && recording) {
            releaseDetachedRecordingCapture(recording);
          }

          recording?.releaseDelivery?.();
        }
      }

      mediaRecorderRef.current = null;
      recordingRef.current = null;

      releaseRecordingWakeLock();

      if (!keepBackgroundStreamAlive) {
        stopMediaStream();
      }
    };
  }, [releaseRecordingWakeLock, stopMediaStream]);

  useEffect(() => {
    return subscribeToDocumentVisibility(() => {
      if (!isDocumentVisible() && traceRef.current)
        traceRef.current.report.wasHidden = true;

      if (isDocumentVisible() && shouldHoldWakeLockRef.current) {
        requestRecordingWakeLock();
      }
    });
  }, [requestRecordingWakeLock]);

  const start = useCallback(async () => {
    if (!isSupported) {
      showError(voiceUnsupportedMessage(unsupportedReason));

      return;
    }

    if (
      startingRef.current ||
      state === "starting" ||
      state === "recording" ||
      (!options.backgroundTranscription && state === "transcribing") ||
      mediaRecorderRef.current?.state === "recording"
    ) {
      return;
    }

    startingRef.current = true;
    setState("starting");
    options.onPrepare?.();
    const request = ++deviceRequestRef.current;
    const promptContext = options.getPromptContext?.();
    const trace = createVoiceTrace();
    traceRef.current = trace;

    const snapshot = () => {
      const track = streamRef.current?.getAudioTracks()[0];
      trace.report.trackState = track?.readyState ?? "unknown";
      trace.report.trackMuted = track?.muted ?? null;
      trace.report.silent = silentRef.current;
      trace.report.recorderState = mediaRecorderRef.current?.state ?? "unknown";

      const contextState: string | undefined =
        recordingStreamRef.current?.state();

      trace.report.audioContextState =
        contextState === "running" ||
        contextState === "suspended" ||
        contextState === "interrupted" ||
        contextState === "closed"
          ? contextState
          : "unknown";
    };

    try {
      const stream = await requestAudioInputStream(
        navigator.mediaDevices,
        preferredAudioInputDeviceId,
      ).catch((error: unknown) => {
        if (request === deviceRequestRef.current) {
          setCaptureError(
            resolveRecordingErrorMessage(
              error,
              preferredAudioInputDeviceId !== null,
            ),
          );
        }

        throw error;
      });

      if (request !== deviceRequestRef.current) {
        stream.getTracks().forEach((track) => track.stop());

        return;
      }

      setCaptureError(null);
      void refreshDevices();
      recordingPreferenceRef.current = preferredAudioInputDeviceId;
      streamRef.current = stream;
      setStream(stream);
      shouldHoldWakeLockRef.current = true;
      requestRecordingWakeLock();

      const recordingStream =
        typeof AudioContext === "undefined" || isNativeIosShell()
          ? null
          : createMicrophoneRecordingStream(stream);

      recordingStreamRef.current = recordingStream;

      if (recordingStream) await recordingStream.resume();

      if (request !== deviceRequestRef.current) return;
      const recorderInput = recordingStream?.stream ?? stream;
      const preferredMimeType = resolvePreferredAudioMimeType();

      const recorder = preferredMimeType
        ? new MediaRecorder(recorderInput, { mimeType: preferredMimeType })
        : new MediaRecorder(recorderInput);

      mediaRecorderRef.current = recorder;

      const recording: VoiceRecording = {
        trace,
        snapshot,
        background: options.backgroundTranscription === true,
        chunks: [],
        startedAtMs: null,
        promptContext,
        shouldTranscribe: true,
        accepted: false,
        storeJobId: null,
        onTranscript: options.onTranscript,
        onTranscriptionError: undefined,
        onCaptureReleased: undefined,
        previousDelivery: Promise.resolve(),
        releaseDelivery: null,
        ownedStream: stream,
        ownedRecordingStream: recordingStream,
      };

      recordingRef.current = recording;

      recorder.onstart = () => {
        if (request !== deviceRequestRef.current) return;
        recording.startedAtMs = Date.now();
        setState("recording");
      };

      recorder.ondataavailable = (event: BlobEvent) => {
        if (event.data.size > 0) {
          recording.chunks.push(event.data);
          trace.report.chunkCount = Math.min(
            1_000_000,
            trace.report.chunkCount + 1,
          );
          trace.report.audioBytes = Math.min(
            100 * 1024 * 1024,
            trace.report.audioBytes + event.data.size,
          );
        }
      };

      let recorderFailed = false;
      recorder.onerror = () => {
        snapshot();
        recorderFailed = true;
      };

      recorder.onstop = async () => {
        if (mediaRecorderRef.current === recorder) snapshot();

        if (stoppedRecordingRef.current === recording) {
          stoppedRecordingRef.current = null;
        }

        if (mediaRecorderRef.current === recorder) {
          mediaRecorderRef.current = null;
          recordingRef.current = null;
          releaseRecordingWakeLock();
          stopMediaStream();
          recording.ownedRecordingStream = null;
          recording.ownedStream = null;
        } else {
          releaseDetachedRecordingCapture(recording);
        }

        if (streamRef.current === null) recording.onCaptureReleased?.();

        const background = recording.background;

        if (background && !recording.accepted) setState("idle");

        const reportError = (
          message: string,
          cause: VoiceDiagnostic["cause"],
        ) => {
          emitVoiceDiagnostic(trace, "finalizing", cause);
          recording.onTranscriptionError?.();

          if (!background) setState("error");
          appToast.error("Voice input failed", {
            id: trace.report.recordingId,
            description: message,
            persistent: true,
          });
        };

        if (!recording.shouldTranscribe) {
          recording.releaseDelivery?.();

          if (!background || !recording.accepted) setState("idle");

          return;
        }

        const startedAtMs = recording.startedAtMs ?? Date.now();
        const durationMs = Date.now() - startedAtMs;
        trace.report.durationMs = Math.min(86_400_000, Math.max(0, durationMs));

        if (recorderFailed && recording.chunks.length === 0) {
          if (recording.storeJobId) {
            failVoiceJobCapture(
              recording.storeJobId,
              "Voice recording failed",
              "recorder_failed",
            );
          } else {
            reportError("Voice recording failed", "recorder_failed");
          }

          recording.releaseDelivery?.();

          return;
        }

        if (durationMs < MIN_RECORDING_DURATION_MS) {
          if (recording.storeJobId) {
            failVoiceJobCapture(
              recording.storeJobId,
              "Recording too short (minimum 1 second)",
              "recording_short",
            );
          } else {
            reportError(
              "Recording too short (minimum 1 second)",
              "recording_short",
            );
          }

          recording.releaseDelivery?.();

          return;
        }

        const chunks = recording.chunks;
        recording.chunks = [];

        if (chunks.length === 0) {
          if (recording.storeJobId) {
            failVoiceJobCapture(
              recording.storeJobId,
              "No audio was captured",
              "recording_empty",
            );
          } else {
            reportError("No audio was captured", "recording_empty");
          }

          recording.releaseDelivery?.();

          return;
        }

        const recordedMimeType =
          recorder.mimeType || preferredMimeType || "audio/webm";

        trace.report.mime = recordedMimeType.includes("webm")
          ? "webm"
          : recordedMimeType.includes("mp4")
            ? "mp4"
            : recordedMimeType.includes("ogg")
              ? "ogg"
              : "other";

        const audioBlob = new Blob(chunks, { type: recordedMimeType });
        const audioFile = createRecordingFile(audioBlob, recordedMimeType);
        const promptContext = recording.promptContext;

        if (recording.storeJobId) {
          attachVoiceJobAudio(recording.storeJobId, {
            file: audioFile,
            mimeType: recordedMimeType,
            durationMs,
          });
          recording.releaseDelivery?.();

          return;
        }

        void saveVoiceRecordingForRecovery({
          recordingId: trace.report.recordingId,
          name: audioFile.name,
          mimeType: recordedMimeType,
          ...(promptContext === undefined ? {} : { promptContext }),
          createdAtMs: Date.now(),
          blob: audioBlob,
        });

        let pending = false;
        let completedTranscript: string | null = null;
        let attempt = 0;

        const transcribeRecording = async () => {
          if (pending) return;
          pending = true;
          const releaseRefresh = holdWebInterfaceRefresh();
          trace.report.attempt = Math.min(100, ++attempt);
          let emptyTranscript = false;
          let authRefreshed = false;
          let transientRetries = 0;

          if (!background) setState("transcribing");

          const abortController = new AbortController();

          if (!background) transcriptionAbortRef.current = abortController;

          try {
            for (;;) {
              emptyTranscript = false;

              try {
                const transcript =
                  completedTranscript ??
                  (await options.onTranscribe({
                    file: audioFile,
                    promptContext,
                    signal: abortController.signal,
                    recordingId: trace.report.recordingId,
                    attempt: trace.report.attempt,
                    willRetryProviderFailure:
                      transientRetries < AUTO_RETRY_DELAYS_MS.length,
                  }));

                if (abortController.signal.aborted) return;
                const normalized = normalizeTranscript(transcript);

                if (normalized.length === 0) {
                  emptyTranscript = true;
                  throw new Error(
                    "Voice transcription returned an empty result.",
                  );
                }

                completedTranscript = normalized;
                await recording.previousDelivery;

                if (abortController.signal.aborted) return;
                await recording.onTranscript(normalized);
                void deleteVoiceRecordingRecovery(trace.report.recordingId);

                if (trace.failed) {
                  appToast.dismiss(trace.report.recordingId);
                  emitVoiceDiagnostic(trace, "delivery", "recovered");
                }

                if (!background) setState("idle");

                return;
              } catch (error) {
                if (abortController.signal.aborted) return;

                if (
                  !background &&
                  error instanceof DOMException &&
                  error.name === "AbortError"
                ) {
                  setState("idle");

                  return;
                }

                const httpStatus = voiceHttpStatus(error);

                if (
                  completedTranscript === null &&
                  httpStatus === 401 &&
                  !authRefreshed &&
                  getNativeShell()?.has("refresh-auth")
                ) {
                  authRefreshed = true;

                  if (
                    (await shellRefreshAuth()) &&
                    !abortController.signal.aborted
                  ) {
                    trace.report.attempt = Math.min(100, ++attempt);
                    continue;
                  }
                }

                const retryDelayMs =
                  completedTranscript === null &&
                  !emptyTranscript &&
                  (error instanceof TypeError ||
                    (httpStatus !== null &&
                      TRANSIENT_HTTP_STATUSES.has(httpStatus)))
                    ? AUTO_RETRY_DELAYS_MS[transientRetries]
                    : undefined;

                if (retryDelayMs !== undefined) {
                  transientRetries += 1;

                  const canRetry = await waitForRetryDelay(
                    retryDelayMs,
                    abortController.signal,
                  );

                  if (canRetry) {
                    trace.report.attempt = Math.min(100, ++attempt);
                    continue;
                  }

                  return;
                }

                emitVoiceDiagnostic(
                  trace,
                  completedTranscript !== null ? "delivery" : "request",
                  completedTranscript !== null
                    ? "delivery_failed"
                    : emptyTranscript
                      ? "empty_transcript"
                      : httpStatus !== null
                        ? "http_error"
                        : "transport_error",
                  error,
                );

                if (completedTranscript === null)
                  recording.onTranscriptionError?.();

                if (!background) setState("error");

                const deliveryNeedsReview =
                  background && completedTranscript !== null;

                const canNativeShare = getNativeShell()?.has("share-file");

                appToast.error(
                  deliveryNeedsReview
                    ? "Voice message needs review"
                    : "Voice input failed",
                  {
                    description: deliveryNeedsReview
                      ? "Check the conversation before resending the restored draft."
                      : resolveRecordingErrorMessage(error),
                    id: trace.report.recordingId,
                    persistent: true,
                    action: deliveryNeedsReview
                      ? undefined
                      : {
                          label: "Retry",
                          onClick: (event) => {
                            if (pending) {
                              event.preventDefault();

                              return;
                            }

                            void transcribeRecording();
                          },
                        },
                    cancel: {
                      label: "Download recording",
                      onClick: () => {
                        if (canNativeShare) {
                          void fileToBase64(audioFile)
                            .then((base64) =>
                              shellShareFile({
                                name: audioFile.name,
                                mimeType: recordedMimeType,
                                base64,
                              }),
                            )
                            .then((shared) => {
                              if (!shared) {
                                downloadBlob(audioFile, audioFile.name);
                              }
                            })
                            .catch(() =>
                              downloadBlob(audioFile, audioFile.name),
                            );

                          return;
                        }

                        downloadBlob(audioFile, audioFile.name);
                      },
                    },
                  },
                );

                return;
              }
            }
          } finally {
            pending = false;
            releaseRefresh();
            recording.releaseDelivery?.();

            if (transcriptionAbortRef.current === abortController) {
              transcriptionAbortRef.current = null;
            }
          }
        };

        await transcribeRecording();
      };

      recorder.start(CHUNK_TIMESLICE_MS);
    } catch (error) {
      if (request !== deviceRequestRef.current) return;
      snapshot();
      emitVoiceDiagnostic(trace, "starting", voiceCaptureCause(error));
      startingRef.current = false;
      stopMediaStream();
      mediaRecorderRef.current = null;
      recordingRef.current = null;
      transcriptionAbortRef.current = null;
      releaseRecordingWakeLock();

      const permissionDeniedAction =
        error instanceof DOMException &&
        (error.name === "NotAllowedError" || error.name === "SecurityError") &&
        getNativeShell()?.has("open-settings")
          ? {
              label: "Open Settings",
              onClick: () => {
                shellOpenSettings();
              },
            }
          : undefined;

      showError(
        resolveRecordingErrorMessage(
          error,
          preferredAudioInputDeviceId !== null,
        ),
        trace.report.recordingId,
        permissionDeniedAction,
      );
    } finally {
      if (request === deviceRequestRef.current) startingRef.current = false;
    }
  }, [
    isSupported,
    options,
    unsupportedReason,
    preferredAudioInputDeviceId,
    releaseRecordingWakeLock,
    refreshDevices,
    requestRecordingWakeLock,
    showError,
    state,
    stopMediaStream,
  ]);

  const stop = useCallback(
    (
      onTranscript?: UseVoiceInputOptions["onTranscript"],
      onTranscriptionError?: () => void,
      orderedDelivery = true,
      _progressToast: string | false = false,
      onCaptureReleased?: () => void,
    ) => {
      if (state !== "recording") {
        return;
      }

      const recorder = mediaRecorderRef.current;
      const recording = recordingRef.current;

      if (!recorder || !recording || recorder.state !== "recording") {
        return;
      }

      recording.shouldTranscribe = true;
      recording.accepted = true;
      recording.onTranscript = onTranscript ?? recording.onTranscript;
      recording.onTranscriptionError = onTranscriptionError;
      recording.onCaptureReleased = onCaptureReleased;

      if (orderedDelivery) {
        recording.previousDelivery = deliveryTailRef.current;
        deliveryTailRef.current = new Promise<void>((resolve) => {
          recording.releaseDelivery = resolve;
        });
      }

      stoppedRecordingRef.current = recording.background ? null : recording;
      setState(recording.background ? "idle" : "transcribing");

      try {
        recording.snapshot();
        recorder.stop();

        if (recording.background && mediaRecorderRef.current === recorder) {
          mediaRecorderRef.current = null;
          recordingRef.current = null;
          deviceRequestRef.current += 1;
          recordingStreamRef.current = null;
          streamRef.current = null;
          setStream(null);
          releaseRecordingWakeLock();
        }
      } catch (error) {
        releaseDetachedRecordingCapture(recording);
        const trace = traceRef.current;

        if (trace) emitVoiceDiagnostic(trace, "finalizing", "recorder_failed");
        recording.onTranscriptionError?.();
        recording.releaseDelivery?.();
        showError(
          resolveRecordingErrorMessage(error),
          trace?.report.recordingId,
        );
      }
    },
    [releaseRecordingWakeLock, showError, state],
  );

  const stopToStoreJob = useCallback(
    (jobOptions: {
      targetKey: string;
      mode: "draft" | "send";
      onDeliverDraft?: (text: string) => void | Promise<void>;
      onCaptureReleased?: () => void;
    }): VoiceTranscriptionSnapshot | null => {
      if (state !== "recording") {
        return null;
      }

      const recorder = mediaRecorderRef.current;
      const recording = recordingRef.current;

      if (!recorder || !recording || recorder.state !== "recording") {
        return null;
      }

      const startedAtMs = recording.startedAtMs;

      const durationMs =
        startedAtMs === null
          ? MIN_RECORDING_DURATION_MS
          : Date.now() - startedAtMs;

      if (startedAtMs !== null && durationMs < MIN_RECORDING_DURATION_MS) {
        recording.shouldTranscribe = false;
        recording.accepted = false;
        recording.onCaptureReleased = jobOptions.onCaptureReleased;
        emitVoiceDiagnostic(recording.trace, "finalizing", "recording_short");
        appToast.error("Voice input failed", {
          id: recording.trace.report.recordingId,
          description: "Recording too short (minimum 1 second)",
          persistent: true,
        });
        setState("idle");

        try {
          recording.snapshot();
          recorder.stop();
        } catch (error) {
          releaseDetachedRecordingCapture(recording);
          showError(
            resolveRecordingErrorMessage(error),
            recording.trace.report.recordingId,
          );
        }

        if (mediaRecorderRef.current === recorder) {
          mediaRecorderRef.current = null;
          recordingRef.current = null;
          deviceRequestRef.current += 1;
          recordingStreamRef.current = null;
          streamRef.current = null;
          setStream(null);
          releaseRecordingWakeLock();
        }

        return null;
      }

      const job = createVoiceTranscriptionJob({
        recordingId: recording.trace.report.recordingId,
        targetKey: jobOptions.targetKey,
        mode: jobOptions.mode,
        durationMs: Math.max(0, durationMs),
        promptContext: recording.promptContext,
        onTranscribe: optionsRef.current.onTranscribe,
        onDeliverDraft: jobOptions.onDeliverDraft,
        trace: recording.trace,
      });

      recording.storeJobId = job.id;
      recording.background = true;
      recording.shouldTranscribe = true;
      recording.accepted = true;
      recording.onCaptureReleased = jobOptions.onCaptureReleased;
      stoppedRecordingRef.current = null;
      setState("idle");

      try {
        recording.snapshot();
        recorder.stop();

        if (mediaRecorderRef.current === recorder) {
          mediaRecorderRef.current = null;
          recordingRef.current = null;
          deviceRequestRef.current += 1;
          recordingStreamRef.current = null;
          streamRef.current = null;
          setStream(null);
          releaseRecordingWakeLock();
        }
      } catch (error) {
        releaseDetachedRecordingCapture(recording);
        failVoiceJobCapture(
          job.id,
          resolveRecordingErrorMessage(error),
          "recorder_failed",
        );

        return null;
      }

      return job;
    },
    [releaseRecordingWakeLock, showError, state],
  );

  useEffect(() => {
    const shell = getNativeShell();

    if (!shell) return;

    return shell.subscribe((event) => {
      if (event.type !== "background") return;
      const recorder = mediaRecorderRef.current;
      const recording = recordingRef.current;

      if (
        !recorder ||
        !recording ||
        recorder.state !== "recording" ||
        !recording.background ||
        recording.startedAtMs === null ||
        Date.now() - recording.startedAtMs < MIN_RECORDING_DURATION_MS
      ) {
        return;
      }

      const bgTargetKey = optionsRef.current.backgroundTargetKey;

      if (bgTargetKey) {
        stopToStoreJob({
          targetKey: bgTargetKey,
          mode: "draft",
          onDeliverDraft: recording.onTranscript,
        });

        return;
      }

      stop();
    });
  }, [stop, stopToStoreJob]);

  const cancel = useCallback(() => {
    const recorder = mediaRecorderRef.current;
    const recording = recordingRef.current ?? stoppedRecordingRef.current;

    if (
      recorder?.state === "inactive" &&
      (state === "recording" || state === "transcribing")
    ) {
      if (recording) recording.shouldTranscribe = false;

      return;
    }

    if (startingRef.current || state === "starting" || state === "recording") {
      startingRef.current = false;

      if (recorder && recorder.state === "recording") {
        if (recording) recording.shouldTranscribe = false;

        try {
          recorder.stop();
        } catch (error) {
          showError(resolveRecordingErrorMessage(error));
        }
      } else {
        if (recording) recording.shouldTranscribe = false;
        transcriptionAbortRef.current?.abort();
        stopMediaStream();
        releaseRecordingWakeLock();
        setState("idle");
      }

      return;
    }

    if (state === "transcribing") {
      const abortController = transcriptionAbortRef.current;

      if (abortController) {
        abortController.abort();
        transcriptionAbortRef.current = null;
      }

      setState("idle");
    }
  }, [releaseRecordingWakeLock, showError, state, stopMediaStream]);

  return {
    state,
    microphoneWarning:
      captureError ??
      (state === "recording" && silent
        ? "No audio detected. Check your microphone or choose another."
        : null) ??
      (hasDeviceAccess && devices.length === 0
        ? "No microphones are available. Connect a microphone or check microphone access."
        : null),
    isSupported,
    unsupportedReason,
    stream,
    isRecording: state === "recording",
    isProcessing: state === "transcribing",
    isListening:
      state === "starting" || state === "recording" || state === "transcribing",
    start,
    stop,
    stopToStoreJob,
    cancel,
  };
}
