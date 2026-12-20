import { useEffect, useRef } from "react";
import type { ExperimentalVoiceInputTextareaProps } from "@omnyo/plugin-sdk";
import { defineSplit } from "@/lib/define-split";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { useVoiceInput } from "@/hooks/useVoiceInput";
import { prepareVoiceInput, transcribeVoiceInput } from "@/lib/api";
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
    onPrepare: prepareVoiceInput,
    onTranscribe: async ({
      file,
      signal,
      recordingId,
      attempt,
      willRetryProviderFailure,
    }) => {
      if (!mountedRef.current)
        throw new DOMException("Cancelled", "AbortError");

      const result = await transcribeVoiceInput(file, undefined, signal, {
        recordingId,
        attempt,
        willRetryProviderFailure,
      });

      if (!mountedRef.current)
        throw new DOMException("Cancelled", "AbortError");

      return result.text;
    },
    onTranscript: (transcript) => {
      if (!mountedRef.current) return;
      const latest = latestRef.current;
      latest.onValueChange(appendTranscript(latest.value, transcript));
    },
  });

  useEffect(() => {
    latestRef.current.onVoiceInputActiveChange?.(voice.isListening);
  }, [voice.isListening]);

  return (
    <div
      ref={anchor}
      className="relative"
      data-voice-input-idle={
        voice.isSupported && !voice.isListening ? "" : undefined
      }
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
          voice.isSupported && "pb-12 max-md:pointer-coarse:pb-14",
        )}
      />
      {voice.isSupported ? (
        <div className="pointer-events-none absolute inset-x-1 bottom-1 flex items-center justify-end gap-2">
          {voice.isListening ? (
            <div className="flex min-w-0 flex-1 items-center gap-2 animate-in fade-in-0 slide-in-from-bottom-1 zoom-in-[0.985]">
              <Button
                type="button"
                size="icon"
                variant="ghost"
                aria-label={
                  voice.isProcessing
                    ? "Cancel transcription"
                    : "Cancel recording"
                }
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
                {voice.isProcessing ? "Transcribing" : "Recording"}
              </span>
              <Button
                type="button"
                size="icon"
                variant="secondary"
                aria-label={
                  voice.isProcessing
                    ? "Transcribing voice input"
                    : "Stop and add text"
                }
                className="pointer-events-auto size-8 rounded-md p-0 max-md:pointer-coarse:size-10"
                disabled={disabled || voice.isProcessing}
                onClick={() => voice.stop()}
              >
                <Icon
                  name={voice.isProcessing ? "Spinner" : "Square"}
                  className={
                    voice.isProcessing
                      ? "size-4 animate-spin"
                      : "size-3.5 fill-current [&_*]:stroke-0"
                  }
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
      ) : null}
    </div>
  );
}
