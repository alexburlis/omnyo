import { useEffect, useId, useRef } from "react";
import type { ExperimentalVoiceInputTextareaProps } from "@omnyo/plugin-sdk";
import { defineSplit } from "@/lib/define-split";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { useVoiceInput } from "@/hooks/useVoiceInput";
import { prepareVoiceInput, transcribeVoiceInput } from "@/lib/api";
import { useDraftVoiceTranscriptions } from "@/lib/voice-transcription-store";
import { VoiceDraftChips } from "./VoiceDraftChips";
import { WaveformVisualizer } from "./WaveformVisualizer";
import { VoiceInputButton } from "./VoiceInputButton";

import type { ChatSuggestionsProps } from "./ChatSuggestions";

const ChatSuggestions = defineSplit<ChatSuggestionsProps>({
  id: "textarea-chat-suggestions",
  load: () => import("./ChatSuggestions").then((m) => m.ChatSuggestions),
  loading: () => null,
});

function appendTranscript(value: string, transcript: string): string {
  return value && !/\s$/.test(value)
    ? `${value} ${transcript}`
    : `${value}${transcript}`;
}

export function VoiceInputTextarea({
  value,
  onValueChange,
  onVoiceInputActiveChange,
  chatSuggestions,
  disabled,
  className,
  ...props
}: ExperimentalVoiceInputTextareaProps) {
  const targetId = useId();
  const targetKey = `voice-textarea:${targetId}`;
  const pendingTranscriptions = useDraftVoiceTranscriptions(targetKey);
  const anchor = useRef<HTMLDivElement>(null);
  const mountedRef = useRef(true);
  const latestRef = useRef({ value, onValueChange, onVoiceInputActiveChange });
  useEffect(() => {
    latestRef.current = { value, onValueChange, onVoiceInputActiveChange };
  });
  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
      latestRef.current.onVoiceInputActiveChange?.(false);
    };
  }, []);

  const voice = useVoiceInput({
    backgroundTranscription: true,
    backgroundTargetKey: targetKey,
    onPrepare: prepareVoiceInput,
    onTranscribe: async ({
      file,
      signal,
      recordingId,
      attempt,
      willRetryProviderFailure,
    }) => {
      const result = await transcribeVoiceInput(file, undefined, signal, {
        recordingId,
        attempt,
        willRetryProviderFailure,
      });

      return result.text;
    },
    onTranscript: (transcript) => {
      if (!mountedRef.current) return;
      const latest = latestRef.current;
      latest.onValueChange(appendTranscript(latest.value, transcript));
    },
  });

  const isCapturing = voice.state === "starting" || voice.state === "recording";

  useEffect(() => {
    latestRef.current.onVoiceInputActiveChange?.(isCapturing);
  }, [isCapturing]);

  const stopToDraft = () => {
    voice.stopToStoreJob({
      targetKey,
      mode: "draft",
      onDeliverDraft: (transcript) => {
        if (!mountedRef.current) return;
        const latest = latestRef.current;
        latest.onValueChange(appendTranscript(latest.value, transcript));
      },
    });
  };

  const hasPendingChips = pendingTranscriptions.length > 0;

  return (
    <div
      ref={anchor}
      className="relative"
      data-voice-input-idle={voice.isSupported && !isCapturing ? "" : undefined}
    >
      {chatSuggestions && (
        <ChatSuggestions
          key={chatSuggestions.token}
          {...chatSuggestions}
          anchor={anchor}
          onInsert={(text) => {
            if (value.endsWith(chatSuggestions.token))
              onValueChange(
                value.slice(0, -chatSuggestions.token.length) +
                  text.trimEnd() +
                  " ",
              );
          }}
        />
      )}
      <textarea
        {...props}
        value={value}
        disabled={disabled}
        onChange={(event) => onValueChange(event.target.value)}
        className={cn(
          className,
          voice.isSupported &&
            (hasPendingChips
              ? "pb-16 max-md:pointer-coarse:pb-18"
              : "pb-12 max-md:pointer-coarse:pb-14"),
        )}
      />
      {voice.isSupported ? (
        <div className="pointer-events-none absolute inset-x-1 bottom-1 flex flex-col gap-1">
          {hasPendingChips ? (
            <VoiceDraftChips
              jobs={pendingTranscriptions}
              compact
              className="pointer-events-auto px-1.5 py-0"
            />
          ) : null}
          <div className="flex items-center justify-end gap-2">
            {isCapturing ? (
              <div className="flex min-w-0 flex-1 items-center gap-2 animate-in fade-in-0 slide-in-from-bottom-1 zoom-in-[0.985]">
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  aria-label="Cancel recording"
                  className="pointer-events-auto size-8 rounded-full p-0 max-md:pointer-coarse:size-10"
                  onClick={voice.cancel}
                  disabled={disabled}
                >
                  <Icon name="X" className="size-4" />
                </Button>
                <div className="h-7 min-w-0 flex-1">
                  <WaveformVisualizer
                    stream={voice.stream}
                    active={voice.isRecording}
                  />
                </div>
                <span className="sr-only" aria-live="polite">
                  {voice.isRecording ? "Recording" : "Starting microphone"}
                </span>
                <Button
                  type="button"
                  size="icon"
                  variant="secondary"
                  aria-label="Stop and add text"
                  className="pointer-events-auto size-8 rounded-md p-0 max-md:pointer-coarse:size-10"
                  disabled={disabled}
                  onClick={stopToDraft}
                >
                  <Icon
                    name="Square"
                    className="size-3.5 fill-current [&_*]:stroke-0"
                  />
                </Button>
              </div>
            ) : (
              <VoiceInputButton
                warning={voice.microphoneWarning}
                type="button"
                size="icon"
                variant="ghost"
                aria-label="Start voice input"
                className="pointer-events-auto size-8 rounded-md p-0 max-md:pointer-coarse:size-10"
                disabled={disabled}
                onClick={() => {
                  if (document.activeElement instanceof HTMLElement)
                    document.activeElement.blur();
                  void voice.start();
                }}
              >
                <Icon name="Mic" className="size-4" />
              </VoiceInputButton>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
