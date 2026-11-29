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

  const [isVoiceActionPresent, setIsVoiceActionPresent] =
    useState(showVoiceActionGroup);

  const [voiceActionTransition, setVoiceActionTransition] =
    useState<VoiceActionTransition>(
      showVoiceActionGroup ? "active" : "exiting",
    );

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
      setIsVoiceActionPresent(true);

      if (wasVoiceActionShown || prefersReducedMotion()) {
        setVoiceActionTransition("active");

        return;
      }

      setVoiceActionTransition("entering");
      voiceActionRevealFrameRef.current = window.requestAnimationFrame(() => {
        voiceActionRevealFrameRef.current = null;
        setVoiceActionTransition("active");
      });

      return;
    }

    setVoiceActionTransition("exiting");

    if (!wasVoiceActionShown) {
      setIsVoiceActionPresent(false);

      return;
    }

    if (prefersReducedMotion()) {
      setIsVoiceActionPresent(false);

      return;
    }

    voiceActionRemovalTimeoutRef.current = window.setTimeout(() => {
      voiceActionRemovalTimeoutRef.current = null;
      setIsVoiceActionPresent(false);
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

    setVoiceActionTransition("exiting");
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
    isVoiceStarting,
    isVoiceRecording,
    isVoiceProcessing,
    showVoiceActionGroup,
    renderedVoiceActionState,
    isVoiceActionPresent,
    isVoiceActionVisible,
    voiceActionTransition,
    exitVoiceAction,
    playVoiceCompletionTransition,
  };
}
