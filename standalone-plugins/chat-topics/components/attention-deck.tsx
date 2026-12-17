import {
  experimental_Icon as Icon,
  experimental_ProjectIcon as ProjectIcon,
} from "@omnyo/plugin-sdk/app";
import type { MouseEvent, ReactNode } from "react";
import { windowedNav } from "../lib/attention-deck.ts";
import { RowAge } from "./row-rail.tsx";

interface DeckThread {
  threadId: string;
  projectId: string;
}

interface AttentionDeckProps {
  projectId: string;
  projectName: string | null;
  failed: boolean;
  at: number | null;
  before: readonly DeckThread[];
  after: readonly DeckThread[];
  reason?: string | null;
  action: ReactNode;
  onOpen: (event: MouseEvent<HTMLDivElement>) => void;
  onNext: () => void;
  children: ReactNode;
}

function HiddenChats({ threads }: { threads: readonly DeckThread[] }) {
  const encoded = windowedNav(threads);

  return encoded === undefined ? null : (
    <div aria-hidden="true" data-sidebar-windowed-nav={encoded} />
  );
}

export function AttentionDeck({
  projectId,
  projectName,
  failed,
  at,
  before,
  after,
  reason = null,
  action,
  onOpen,
  onNext,
  children,
}: AttentionDeckProps) {
  const others = before.length + after.length;

  return (
    <div
      className="ct-deck"
      data-attention-deck=""
      data-failed={failed ? "" : undefined}
      data-stacked={others > 0 ? "" : undefined}
    >
      <HiddenChats threads={before} />
      <div className="ct-deck-card">
        <div className="ct-deck-head" onClick={onOpen}>
          <ProjectIcon projectId={projectId} className="ct-deck-face" />
          <span className="ct-deck-project">{projectName}</span>
          {failed ? (
            <span className="ct-deck-failed">Failed</span>
          ) : at === null ? null : (
            <RowAge at={at} verb="Last activity" />
          )}
        </div>
        {children}
        {reason === null ? null : <p className="ct-deck-reason">{reason}</p>}
        <div className="ct-deck-actions">
          {action}
          {others === 0 ? null : (
            <button
              type="button"
              className="ct-deck-button"
              data-deck-next=""
              title="Show the next chat that needs you"
              onClick={onNext}
            >
              Next
              <Icon name="ChevronRight" aria-hidden className="size-3" />
            </button>
          )}
        </div>
      </div>
      <HiddenChats threads={after} />
    </div>
  );
}

interface DeckActionProps {
  label: string;
  icon: string;
  primary?: boolean;
  disabled?: boolean;
  opensThread?: boolean;
  description: string;
  onClick: () => void;
}

export function DeckAction({
  label,
  icon,
  primary = false,
  disabled = false,
  opensThread = false,
  description,
  onClick,
}: DeckActionProps) {
  return (
    <button
      type="button"
      className="ct-deck-button"
      data-primary={primary ? "" : undefined}
      data-sidebar-thread-tap={opensThread ? "" : undefined}
      aria-label={description}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon name={icon} aria-hidden className="size-3.5" />
      {label}
    </button>
  );
}
