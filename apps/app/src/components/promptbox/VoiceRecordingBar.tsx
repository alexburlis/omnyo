import { Button } from "@omnyo/shared-ui/button";
import { Icon, type IconName } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@omnyo/shared-ui/tooltip";
import { WaveformVisualizer } from "./WaveformVisualizer.js";

interface VoiceRecordingBarProps {
  isCompact: boolean;
  state: "starting" | "recording" | "transcribing";
  stream: MediaStream | null;
  microphoneWarning: string | null;
  submitIcon: IconName;
  onConfirm: () => void;
  onSend?: () => void;
  onCancel: () => void;
}

const CONTROL_BUTTON_CLASS =
  "size-8 shrink-0 rounded-full p-0 max-md:size-7 max-md:pointer-coarse:size-9";

const ACTION_BUTTON_CLASS =
  "size-8 shrink-0 rounded-md p-0 max-md:size-7 max-md:pointer-coarse:size-9";

export function VoiceRecordingBar({
  isCompact: _isCompact,
  state,
  stream,
  microphoneWarning,
  submitIcon,
  onConfirm,
  onSend,
  onCancel,
}: VoiceRecordingBarProps) {
  const isRecording = state === "recording";

  const status = isRecording
    ? (microphoneWarning ?? "Recording")
    : state === "starting"
      ? "Starting microphone…"
      : "Transcribing…";

  return (
    <div
      data-voice-recording-bar=""
      className="flex h-full min-w-0 flex-row items-center gap-2 px-2 py-1 max-md:py-0.5"
    >
      <Button
        type="button"
        size="icon"
        variant="ghost"
        aria-label={
          state === "starting"
            ? "Cancel voice input"
            : state === "transcribing"
              ? "Cancel transcription"
              : "Cancel recording"
        }
        onClick={onCancel}
        className={CONTROL_BUTTON_CLASS}
      >
        <Icon name="X" aria-hidden="true" className="size-4" />
      </Button>
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <span
          role="status"
          title={microphoneWarning ?? undefined}
          className={cn(
            "truncate text-sm text-muted-foreground",
            isRecording && microphoneWarning && "text-destructive-text",
          )}
        >
          {status}
        </span>
        {isRecording && !microphoneWarning ? (
          <div className="h-7 min-w-0 flex-1" aria-hidden="true">
            <WaveformVisualizer stream={stream} active />
          </div>
        ) : null}
        {!isRecording ? (
          <Icon
            name="Spinner"
            aria-hidden="true"
            className="size-4 shrink-0 text-muted-foreground motion-safe:animate-spin"
          />
        ) : null}
      </div>
      {isRecording ? (
        <>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                size="icon"
                variant="secondary"
                aria-label="Stop and add to draft"
                onClick={onConfirm}
                className={ACTION_BUTTON_CLASS}
              >
                <Icon
                  name="Square"
                  aria-hidden="true"
                  className="size-3.5 fill-current [&_*]:stroke-0"
                />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top">Stop and add to draft</TooltipContent>
          </Tooltip>
          {onSend && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  size="icon"
                  variant="default"
                  aria-label="Send voice input"
                  onClick={onSend}
                  className={ACTION_BUTTON_CLASS}
                >
                  <Icon
                    name={submitIcon}
                    aria-hidden="true"
                    className="size-4"
                  />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top">Transcribe and send</TooltipContent>
            </Tooltip>
          )}
        </>
      ) : null}
    </div>
  );
}
