import { useState } from "react";
import { Button } from "@omnyo/shared-ui/button";
import { Icon, type BuiltinIconName } from "@omnyo/shared-ui/icon";

export type NeedsYouActionKind = "answer" | "retry";

const ACTION: Readonly<Record<NeedsYouActionKind, { label: string; icon: BuiltinIconName }>> = {
  answer: { label: "Answer", icon: "MessageQuestion" },
  retry: { label: "Retry", icon: "RotateCcw" },
};

interface NeedsYouActionProps {
  kind: NeedsYouActionKind;
  title: string;
  disabled?: boolean;
  onAct: () => void;
}

export function NeedsYouAction({ kind, title, disabled = false, onAct }: NeedsYouActionProps) {
  const { label, icon } = ACTION[kind];

  return (
    <Button
      type="button"
      size="xs"
      variant="soft"
      className="ct-need-act"
      data-need-action={kind}
      aria-label={`${label} ${title}`}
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

export function RetryAllButton({
  className,
  onRetry,
}: {
  className: string;
  onRetry: () => Promise<void>;
}) {
  const [pending, setPending] = useState(false);

  return (
    <button
      type="button"
      className={className}
      disabled={pending}
      onClick={async () => {
        setPending(true);

        try {
          await onRetry();
        } finally {
          setPending(false);
        }
      }}
    >
      Retry all
    </button>
  );
}
