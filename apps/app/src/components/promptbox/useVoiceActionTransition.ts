import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  MOTION_DURATION_MS,
  prefersReducedMotion,
} from "@omnyo/shared-ui/motion";
import type { VoiceUnsupportedReason } from "@/hooks/voice-input-support";
import type { VoiceTranscriptionSnapshot } from "@/lib/voice-transcription-store";

export const VOICE_ACTION_EXIT_MS = MOTION_DURATION_MS.fast;

type VoiceActionTransition = "entering" | "active" | "exiting";

type PromptVoiceState =
  | "idle"
  | "starting"
  | "recording"
  | "transcribing"
  | "error";

export interface PromptVoiceConfig {
  state: PromptVoiceState;
  microphoneWarning: string | null;
  isSupported: boolean;
  unsupportedReason?: VoiceUnsupportedReason | null;
  stream: MediaStream | null;
  start: () => void | Promise<void>;
  stop: () => void;
  send: () => void;
  cancel: () => void;
  pendingTranscriptions?: readonly VoiceTranscriptionSnapshot[];
  canSend?: boolean;
  canPromoteOnSubmit?: boolean;
}

function shouldFinishVoiceCompletionTransitionImmediately(): boolean {
  return (
    prefersReducedMotion() ||
    (typeof document !== "undefined" && document.visibilityState === "hidden")
  );
}

export function useVoiceActionTransition(voice: PromptVoiceConfig | undefined) {
  const isVoiceStarting = voice?.state === "starting";
  const isVoiceRecording = voice?.state === "recording";
  const isVoiceProcessing = voice?.state === "transcribing";

  const showVoiceActionGroup =
    isVoiceStarting || isVoiceRecording || isVoiceProcessing;

  const voiceActionState = isVoiceStarting
    ? "starting"
    : isVoiceRecording
      ? "recording"
      : isVoiceProcessing
        ? "transcribing"
        : null;

  const lastVoiceActionStateRef = useRef<
    "starting" | "recording" | "transcribing"
  >(voiceActionState ?? "recording");

  const renderedVoiceActionState =
    voiceActionState ?? lastVoiceActionStateRef.current;

  useLayoutEffect(() => {
    if (voiceActionState !== null) {
      lastVoiceActionStateRef.current = voiceActionState;
    }
  }, [voiceActionState]);

  const [voiceAction, setVoiceAction] = useState<{
    present: boolean;
    transition: VoiceActionTransition;
  }>(() => ({
    present: showVoiceActionGroup,
    transition: showVoiceActionGroup ? "active" : "exiting",
  }));

  const isVoiceActionPresent = voiceAction.present;
  const voiceActionTransition = voiceAction.transition;
  const isVoiceActionVisible = voiceActionTransition === "active";
  const wasVoiceActionShownRef = useRef(showVoiceActionGroup);
  const voiceActionRevealFrameRef = useRef<number | null>(null);
  const voiceActionRemovalTimeoutRef = useRef<number | null>(null);
  const voiceCompletionTimeoutRef = useRef<number | null>(null);
  const voiceCompletionPromiseRef = useRef<Promise<void> | null>(null);
  const voiceCompletionResolveRef = useRef<(() => void) | null>(null);

  useLayoutEffect(() => {
    const wasVoiceActionShown = wasVoiceActionShownRef.current;
    wasVoiceActionShownRef.current = showVoiceActionGroup;

    if (voiceActionRevealFrameRef.current !== null) {
      window.cancelAnimationFrame(voiceActionRevealFrameRef.current);
      voiceActionRevealFrameRef.current = null;
    }

    if (voiceActionRemovalTimeoutRef.current !== null) {
      window.clearTimeout(voiceActionRemovalTimeoutRef.current);
      voiceActionRemovalTimeoutRef.current = null;
    }

    if (showVoiceActionGroup) {
      if (wasVoiceActionShown || prefersReducedMotion()) {
        setVoiceAction({ present: true, transition: "active" });

        return;
      }

      setVoiceAction({ present: true, transition: "entering" });
      voiceActionRevealFrameRef.current = window.requestAnimationFrame(() => {
        voiceActionRevealFrameRef.current = null;
        setVoiceAction({ present: true, transition: "active" });
      });

      return;
    }

    if (!wasVoiceActionShown || prefersReducedMotion()) {
      setVoiceAction({ present: false, transition: "exiting" });

      return;
    }

    setVoiceAction({ present: true, transition: "exiting" });
    voiceActionRemovalTimeoutRef.current = window.setTimeout(() => {
      voiceActionRemovalTimeoutRef.current = null;
      setVoiceAction({ present: false, transition: "exiting" });
    }, VOICE_ACTION_EXIT_MS);
  }, [showVoiceActionGroup]);

  useEffect(
    () => () => {
      if (voiceActionRevealFrameRef.current !== null) {
        window.cancelAnimationFrame(voiceActionRevealFrameRef.current);
      }

      if (voiceActionRemovalTimeoutRef.current !== null) {
        window.clearTimeout(voiceActionRemovalTimeoutRef.current);
      }

      if (voiceCompletionTimeoutRef.current !== null) {
        window.clearTimeout(voiceCompletionTimeoutRef.current);
      }

      voiceCompletionResolveRef.current?.();
    },
    [],
  );

  const exitVoiceAction = useCallback(() => {
    if (voiceActionRevealFrameRef.current !== null) {
      window.cancelAnimationFrame(voiceActionRevealFrameRef.current);
      voiceActionRevealFrameRef.current = null;
    }

    setVoiceAction((prev) => ({ ...prev, transition: "exiting" }));
  }, []);

  const playVoiceCompletionTransition = useCallback((): Promise<void> => {
    exitVoiceAction();

    if (shouldFinishVoiceCompletionTransitionImmediately()) {
      if (voiceCompletionTimeoutRef.current !== null) {
        window.clearTimeout(voiceCompletionTimeoutRef.current);
        voiceCompletionTimeoutRef.current = null;
      }

      const resolvePendingTransition = voiceCompletionResolveRef.current;
      voiceCompletionPromiseRef.current = null;
      voiceCompletionResolveRef.current = null;
      resolvePendingTransition?.();

      return Promise.resolve();
    }

    if (voiceCompletionPromiseRef.current) {
      return voiceCompletionPromiseRef.current;
    }

    const transition = new Promise<void>((resolve) => {
      voiceCompletionResolveRef.current = resolve;
      voiceCompletionTimeoutRef.current = window.setTimeout(() => {
        voiceCompletionTimeoutRef.current = null;
        voiceCompletionPromiseRef.current = null;
        voiceCompletionResolveRef.current = null;
        resolve();
      }, VOICE_ACTION_EXIT_MS);
    });

    voiceCompletionPromiseRef.current = transition;

    return transition;
  }, [exitVoiceAction]);

  return {
    showVoiceActionGroup,
    renderedVoiceActionState,
    isVoiceActionPresent,
    isVoiceActionVisible,
    voiceActionTransition,
    exitVoiceAction,
    playVoiceCompletionTransition,
  };
}
