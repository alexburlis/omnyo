import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  cancelVoiceTranscriptionJob,
  formatVoiceDuration,
  useFailedVoiceSends,
  useVoiceSurfaceVisibility,
  useVoiceTranscriptionJobsByIds,
  type OptimisticVoiceMeta,
} from "@/lib/voice-transcription-store";
import { VoiceEqualizerBars } from "@/components/promptbox/VoiceDraftChips";
import { UserMessageBubble } from "./UserMessageBubble.js";

function cancelVoiceJobs(jobIds: readonly string[]): void {
  for (const jobId of jobIds) cancelVoiceTranscriptionJob(jobId);
}

export function VoiceMessageStatusPill({
  pendingVoice,
  onCancel,
  className,
}: {
  pendingVoice: OptimisticVoiceMeta;
  onCancel?: () => void;
  className?: string;
}) {
  const jobs = useVoiceTranscriptionJobsByIds(pendingVoice.jobIds);
  useVoiceSurfaceVisibility(pendingVoice.jobIds);

  const duration = formatVoiceDuration(pendingVoice.durationMs);

  const retrying = jobs.some(
    (job) => job.phase.kind === "transcribing" && job.phase.attempt > 1,
  );

  const label = pendingVoice.hasUploads
    ? duration
      ? `Transcribing & uploading · ${duration}`
      : "Transcribing & uploading…"
    : retrying
      ? duration
        ? `Retrying voice · ${duration}`
        : "Retrying voice…"
      : duration
        ? `Transcribing voice · ${duration}`
        : "Transcribing voice…";

  return (
    <div
      role="status"
      data-voice-message-status="transcribing"
      className={cn(
        "flex items-center gap-2 text-sm text-muted-foreground",
        className,
      )}
    >
      <VoiceEqualizerBars />
      <Icon
        name="Spinner"
        className="hidden size-3.5 shrink-0 animate-spin motion-reduce:block"
        aria-hidden="true"
      />
      <span className="min-w-0 truncate tabular-nums">{label}</span>
      <Button
        type="button"
        size="icon"
        variant="ghost"
        aria-label="Cancel voice message"
        className="-my-1 -mr-1.5 ml-auto size-6 shrink-0 rounded-full text-muted-foreground hover:bg-state-hover hover:text-foreground"
        onClick={onCancel ?? (() => cancelVoiceJobs(pendingVoice.jobIds))}
      >
        <Icon name="X" className="size-3.5" aria-hidden="true" />
      </Button>
    </div>
  );
}

export function VoiceMessageFailureBubble({
  prefixText,
  durationMs,
  reason,
  hasAttachments,
  onRetry,
  onMoveToDraft,
  onDownload,
  onDismiss,
  visibilityKeys = [],
}: {
  prefixText?: string;
  durationMs: number;
  reason: string;
  hasAttachments?: boolean;
  onRetry: () => void;
  onMoveToDraft?: () => void;
  onDownload?: () => void;
  onDismiss: () => void;
  visibilityKeys?: readonly string[];
}) {
  useVoiceSurfaceVisibility(visibilityKeys);
  const duration = formatVoiceDuration(durationMs);

  const heading = duration
    ? `Couldn't transcribe voice (${duration})`
    : "Couldn't transcribe voice";

  return (
    <UserMessageBubble label={null} actions={null}>
      <div
        role="alert"
        data-voice-message-status="failed"
        className="flex flex-col gap-1.5"
      >
        {prefixText ? (
          <div className="max-h-[8lh] overflow-hidden whitespace-pre-wrap break-words text-foreground">
            {prefixText}
          </div>
        ) : null}
        {hasAttachments ? (
          <p className="text-xs text-muted-foreground">Attached files kept</p>
        ) : null}
        <div className="flex items-start gap-1.5 text-sm text-destructive-text">
          <Icon
            name="AlertCircle"
            className="mt-0.5 size-4 shrink-0"
            aria-hidden="true"
          />
          <div className="min-w-0">
            <div className="font-medium">{heading}</div>
            {reason ? (
              <div className="text-xs text-muted-foreground">{reason}</div>
            ) : null}
          </div>
        </div>
        <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
          <Button type="button" size="xs" variant="soft" onClick={onRetry}>
            Retry send
          </Button>
          {onMoveToDraft ? (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={onMoveToDraft}
            >
              Move to draft
            </Button>
          ) : null}
          {onDownload ? (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={onDownload}
            >
              Download
            </Button>
          ) : null}
          <Button
            type="button"
            size="xs"
            variant="ghost"
            className="text-muted-foreground"
            onClick={onDismiss}
          >
            Dismiss
          </Button>
        </div>
      </div>
    </UserMessageBubble>
  );
}

export function FailedVoiceSendBubbles({
  conversationKey,
}: {
  conversationKey: string;
}) {
  const entries = useFailedVoiceSends(conversationKey);
  useVoiceSurfaceVisibility(entries.map((entry) => entry.id));

  if (entries.length === 0) return null;

  return (
    <div className="mt-2 flex flex-col gap-2" data-failed-voice-sends="">
      {entries.map((entry) => (
        <VoiceMessageFailureBubble
          key={entry.id}
          prefixText={entry.prefixText}
          durationMs={entry.durationMs}
          reason={entry.reason}
          hasAttachments={entry.hasAttachments}
          onRetry={entry.retrySend}
          onMoveToDraft={entry.moveToDraft}
          onDownload={entry.download}
          onDismiss={entry.dismiss}
          visibilityKeys={[entry.id, ...entry.jobIds]}
        />
      ))}
    </div>
  );
}

export function VoiceQueueStatusRow({
  pendingVoice,
  prefixText,
  compact,
}: {
  pendingVoice: OptimisticVoiceMeta;
  prefixText?: string;
  compact: boolean;
}) {
  useVoiceSurfaceVisibility(pendingVoice.jobIds);
  const duration = formatVoiceDuration(pendingVoice.durationMs);

  const label = pendingVoice.hasUploads
    ? duration
      ? `Transcribing & uploading · ${duration}`
      : "Transcribing & uploading…"
    : duration
      ? `Transcribing voice · ${duration}`
      : "Transcribing voice…";

  return (
    <div
      role="status"
      data-voice-queue-status="transcribing"
      className={cn(
        "flex min-w-0 flex-1 items-center gap-1.5 text-muted-foreground",
        compact ? "text-xs leading-4" : "text-sm leading-5",
      )}
    >
      <VoiceEqualizerBars className="h-2.5" />
      <Icon
        name="Spinner"
        className="hidden size-3 shrink-0 animate-spin motion-reduce:block"
        aria-hidden="true"
      />
      <span className="min-w-0 truncate tabular-nums">
        {prefixText ? `${prefixText} · ${label}` : label}
      </span>
    </div>
  );
}
