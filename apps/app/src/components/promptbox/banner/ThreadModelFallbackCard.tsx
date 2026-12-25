import { useState } from "react";
import type { ThreadTimelineModelFallback } from "@omnyo/domain";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { PromptStackCard } from "@/components/promptbox/banner/PromptStackCard";
import { useRegisterComposerStripItem } from "@/components/promptbox/chrome/composer-chrome-registry";
import { ComposerStripRow } from "@/components/promptbox/chrome/ComposerStripRow";
import { rawStringLocalStorage } from "@/lib/browser-storage";

interface ThreadModelFallbackCardProps {
  fallback: ThreadTimelineModelFallback;
  threadId: string;
}

function dismissalStorageKey(threadId: string): string {
  return `omnyo.thread.model-fallback-dismissed.${threadId}`;
}

function modelLabel(model: string): string {
  const parts = model
    .replace(/^(?:anthropic[-/])?claude-/i, "")
    .split("-")
    .filter(Boolean);

  const versionStart = parts.findIndex((part) => /^\d+$/.test(part));
  const nameParts = versionStart === -1 ? parts : parts.slice(0, versionStart);
  const versionParts = versionStart === -1 ? [] : parts.slice(versionStart);

  const name = nameParts
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");

  const [major, minor, ...qualifiers] = versionParts;

  const version = major
    ? [minor ? `${major}.${minor}` : major, ...qualifiers].join(" ")
    : "";

  return [name, version].filter(Boolean).join(" ") || model;
}

export function ThreadModelFallbackCard({
  fallback,
  threadId,
}: ThreadModelFallbackCardProps) {
  const occurrence = String(fallback.sourceSeq);
  const storageKey = dismissalStorageKey(threadId);

  const [dismissedState, setDismissedState] = useState(() => ({
    storageKey,
    occurrence: rawStringLocalStorage.getItem(storageKey, ""),
  }));

  if (dismissedState.storageKey !== storageKey) {
    setDismissedState({
      storageKey,
      occurrence: rawStringLocalStorage.getItem(storageKey, ""),
    });
  }

  const dismissed =
    dismissedState.storageKey === storageKey &&
    dismissedState.occurrence === occurrence;

  const dismiss = () => {
    rawStringLocalStorage.setItem(storageKey, occurrence);
    setDismissedState({ storageKey, occurrence });
  };

  const row = (
    <div
      role="status"
      aria-live="polite"
      className="flex min-w-0 flex-1 items-center gap-1.5 text-xs"
    >
      <Icon
        name="AlertTriangle"
        className="size-3.5 shrink-0 text-warning-text"
        aria-hidden="true"
      />
      <span className="shrink-0 font-medium text-foreground">
        Model fallback
      </span>
      <span
        className="min-w-0 flex-1 truncate text-muted-foreground"
        title={fallback.message}
      >
        Switched from {modelLabel(fallback.originalModel)} to{" "}
        {modelLabel(fallback.fallbackModel)}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label="Dismiss model fallback"
        className="shrink-0 text-muted-foreground"
        onClick={dismiss}
      >
        <Icon name="X" aria-hidden="true" />
      </Button>
    </div>
  );

  const registered = useRegisterComposerStripItem(
    dismissed
      ? null
      : {
          id: "model-fallback",
          category: "notice",
          priority: 50,
          drawerGroup: "notices",
          tone: "warning",
          version: `${occurrence}:${fallback.originalModel}:${fallback.fallbackModel}`,
          renderStrip: () => (
            <ComposerStripRow role="status" aria-live="polite">
              <Icon
                name="AlertTriangle"
                className="size-3.5 shrink-0 text-warning-text"
                aria-hidden="true"
              />
              <span className="shrink-0 font-medium text-foreground">
                Model fallback
              </span>
              <span
                className="min-w-0 flex-1 truncate text-muted-foreground"
                title={fallback.message}
              >
                Switched from {modelLabel(fallback.originalModel)} to{" "}
                {modelLabel(fallback.fallbackModel)}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="Dismiss model fallback"
                className="shrink-0 text-muted-foreground"
                onClick={dismiss}
              >
                <Icon name="X" aria-hidden="true" />
              </Button>
            </ComposerStripRow>
          ),
          renderDrawerSection: () => row,
        },
  );

  if (dismissed || registered) {
    return null;
  }

  return (
    <PromptStackCard ariaLabel="Model fallback" className="overflow-hidden">
      <div className="flex min-h-8 items-center py-1.5 pl-3.5 pr-1.5">
        {row}
      </div>
    </PromptStackCard>
  );
}
