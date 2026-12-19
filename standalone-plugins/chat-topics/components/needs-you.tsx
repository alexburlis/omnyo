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
