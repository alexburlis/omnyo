import type { ReactNode } from "react";
import { experimental_ProjectIcon as ProjectIcon } from "@omnyo/plugin-sdk/app";
import { RowAge } from "./row-rail.tsx";
import { Button } from "@omnyo/shared-ui/button";
import { Icon, type BuiltinIconName } from "@omnyo/shared-ui/icon";
import { windowedNav } from "../lib/needs-you.ts";

interface HiddenThread {
  threadId: string;
  projectId: string;
}

export type NeedsYouActionKind = "answer" | "reply" | "retry";

const ACTION: Readonly<
  Record<NeedsYouActionKind, { label: string; icon: BuiltinIconName; on: string }>
> = {
  answer: { label: "Answer", icon: "MessageQuestion", on: "Answer" },
  reply: { label: "Reply", icon: "MessageSquare", on: "Reply to" },
  retry: { label: "Retry", icon: "RotateCcw", on: "Retry" },
};

interface NeedsYouActionProps {
  kind: NeedsYouActionKind;
  title: string;
  disabled?: boolean;
  opensThread?: boolean;
  onAct: () => void;
}

export function NeedsYouAction({
  kind,
  title,
  disabled = false,
  opensThread = false,
  onAct,
}: NeedsYouActionProps) {
  const { label, icon, on } = ACTION[kind];

  return (
    <Button
      type="button"
      size="xs"
      variant="soft"
      className="ct-need-act"
      data-need-action={kind}
      data-sidebar-thread-tap={opensThread ? "" : undefined}
      aria-label={`${on} ${title}`}
      disabled={disabled}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onAct();
      }}
    >
      <Icon name={icon} aria-hidden />
      <span className="ct-need-act-label">{label}</span>
    </Button>
  );
}

interface NeedsYouFootProps {
  toggle: "more" | "fewer" | null;
  hidden: readonly HiddenThread[];
  failed: number;
  onToggle: () => void;
  onRetryAll: () => void;
}

export function NeedsYouFoot({ toggle, hidden, failed, onToggle, onRetryAll }: NeedsYouFootProps) {
  return (
    <>
      <HiddenChats threads={hidden} />
      {toggle === null && failed < 2 ? null : (
        <div className="ct-need-foot">
          {toggle === null ? null : (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              data-need-more=""
              aria-expanded={toggle === "fewer"}
              onClick={onToggle}
            >
              {toggle === "fewer" ? "Show fewer" : `Show ${hidden.length} more`}
              <Icon name={toggle === "fewer" ? "ChevronUp" : "ChevronDown"} aria-hidden />
            </Button>
          )}
          {failed < 2 ? null : (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              className="ct-need-retry-all"
              data-need-retry-all=""
              onClick={onRetryAll}
            >
              Retry {failed} failed
            </Button>
          )}
        </div>
      )}
    </>
  );
}

function HiddenChats({ threads }: { threads: readonly HiddenThread[] }) {
  const encoded = windowedNav(threads);

  return encoded === undefined ? null : (
    <div aria-hidden="true" data-sidebar-windowed-nav={encoded} />
  );
}

interface NeedsYouStackProps {
  threads: readonly HiddenThread[];
  index: number;
  projectName: string | undefined;
  failed: boolean;
  at: number;
  action: ReactNode;
  children: ReactNode;
  onOpen: () => void;
  onNext: () => void;
}

export function NeedsYouStack({
  threads,
  index,
  projectName,
  failed,
  at,
  action,
  children,
  onOpen,
  onNext,
}: NeedsYouStackProps) {
  const thread = threads[index];

  return (
    <div className="ct-stack" data-behind={Math.min(threads.length - 1, 2)}>
      <HiddenChats threads={threads.slice(0, index)} />
      <div className="ct-stack-card" data-failed={failed ? "" : undefined}>
        <button type="button" className="ct-stack-head" onClick={onOpen} tabIndex={-1}>
          <ProjectIcon className="ct-stack-icon" projectId={thread.projectId} />
          <span className="ct-stack-project">{projectName}</span>
          {failed ? (
            <span className="ct-stack-failed">Failed</span>
          ) : (
            <RowAge at={at} verb="Last activity" />
          )}
        </button>
        {children}
        <div className="ct-stack-actions">
          {action}
          {threads.length > 1 ? (
            <Button type="button" variant="soft" size="xs" data-deck-next="" onClick={onNext}>
              Next <Icon name="ChevronRight" aria-hidden />
            </Button>
          ) : null}
        </div>
      </div>
      <HiddenChats threads={threads.slice(index + 1)} />
    </div>
  );
}
