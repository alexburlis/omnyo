import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  formatVoiceDuration,
  useVoiceSurfaceVisibility,
  type VoiceTranscriptionSnapshot,
} from "@/lib/voice-transcription-store";

export function VoiceEqualizerBars({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex h-3 shrink-0 items-center gap-[2px] motion-reduce:hidden",
        className,
      )}
    >
      <span className="omnyo-voice-eq-bar h-full w-[2px] rounded-full bg-current opacity-70" />
      <span className="omnyo-voice-eq-bar h-full w-[2px] rounded-full bg-current opacity-70" />
      <span className="omnyo-voice-eq-bar h-full w-[2px] rounded-full bg-current opacity-70" />
    </span>
  );
}

interface VoiceDraftChipsProps {
  jobs: readonly VoiceTranscriptionSnapshot[] | undefined;
  compact?: boolean;
  className?: string;
}

export function VoiceDraftChips({
  jobs,
  compact = false,
  className,
}: VoiceDraftChipsProps) {
  const visibleJobs = jobs ?? [];

  useVoiceSurfaceVisibility(visibleJobs.map((job) => job.id));

  if (visibleJobs.length === 0) return null;

  return (
    <div
      data-voice-draft-chips=""
      className={cn(
        "flex flex-wrap items-center gap-1.5",
        compact ? "px-2 pt-1.5" : "px-3.5 pt-1 pb-1",
        className,
      )}
    >
      {visibleJobs.map((job) => {
        const duration = formatVoiceDuration(job.durationMs);

        if (job.phase.kind === "failed") {
          return (
            <div
              key={job.id}
              role="alert"
              data-voice-draft-chip="failed"
              className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-destructive/35 bg-surface-destructive/60 px-2 py-1 text-xs text-destructive-text"
            >
              <Icon
                name="AlertCircle"
                className="size-3.5 shrink-0"
                aria-hidden="true"
              />
              <span className="min-w-0 truncate" title={job.phase.reason}>
                {job.phase.reason}
              </span>
              {job.hasAudio ? (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  className="h-5 px-1.5 text-2xs text-foreground hover:bg-state-hover"
                  onClick={job.retry}
                >
                  Retry
                </Button>
              ) : null}
              {job.hasAudio ? (
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  aria-label="Download recording"
                  className="size-5 rounded-md text-muted-foreground hover:text-foreground"
                  onClick={job.download}
                >
                  <Icon name="Download" className="size-3" aria-hidden="true" />
                </Button>
              ) : null}
              <Button
                type="button"
                size="icon"
                variant="ghost"
                aria-label="Dismiss failed transcription"
                className="size-5 rounded-md text-muted-foreground hover:text-foreground"
                onClick={job.dismiss}
              >
                <Icon name="X" className="size-3" aria-hidden="true" />
              </Button>
            </div>
          );
        }

        const attempt =
          job.phase.kind === "transcribing" ? job.phase.attempt : 1;

        const label =
          attempt > 1
            ? duration
              ? `Retrying voice · ${duration}`
              : "Retrying voice…"
            : duration
              ? `Transcribing · ${duration}`
              : "Transcribing…";

        return (
          <div
            key={job.id}
            role="status"
            data-voice-draft-chip="transcribing"
            className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-border bg-surface-recessed py-1 pl-2 pr-1 text-xs text-muted-foreground"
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
              aria-label="Cancel transcription"
              className="size-5 shrink-0 rounded-md text-muted-foreground hover:bg-state-hover hover:text-foreground"
              onClick={job.cancel}
            >
              <Icon name="X" className="size-3" aria-hidden="true" />
            </Button>
          </div>
        );
      })}
    </div>
  );
}
