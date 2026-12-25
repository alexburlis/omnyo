import { Link } from "react-router-dom";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { PromptStackCard } from "@/components/promptbox/banner/PromptStackCard";
import { useRegisterComposerError } from "@/components/promptbox/chrome/composer-chrome-registry";

type OwnerRecovery =
  | { kind: "lost-parent"; pending: boolean; takeOver: () => void }
  | { kind: "failed"; href: string; title: string }
  | { kind: "unavailable-workflow" };

function OwnerRecoveryContent({
  recovery,
  compact = false,
}: {
  recovery: OwnerRecovery;
  compact?: boolean;
}) {
  return (
    <div
      className={
        compact
          ? "flex min-w-0 flex-wrap items-center gap-2 text-xs"
          : "space-y-1.5 text-xs"
      }
    >
      {compact ? (
        <Icon
          name="AlertTriangle"
          className="size-3.5 shrink-0 text-warning-text"
          aria-hidden="true"
        />
      ) : null}
      {recovery.kind === "lost-parent" ? (
        <>
          <p className={compact ? "min-w-0 flex-1" : undefined}>
            This chat’s parent is unavailable. Take over to manage this chat
            directly.
          </p>
          <Button
            type="button"
            size={compact ? "xs" : "sm"}
            variant="secondary"
            disabled={recovery.pending}
            onClick={recovery.takeOver}
          >
            Take over chat
          </Button>
        </>
      ) : null}
      {recovery.kind === "failed" ? (
        <>
          <p className={compact ? "min-w-0 flex-1" : undefined}>
            The owning chat hit an error. Open it to review the recovery
            options.
          </p>
          <Link to={recovery.href} className="shrink-0 font-medium underline">
            Open {recovery.title}
          </Link>
        </>
      ) : null}
      {recovery.kind === "unavailable-workflow" ? (
        <p className={compact ? "min-w-0 flex-1" : undefined}>
          The workflow’s owning chat is unavailable. Open the workflow that
          started this chat to review its run.
        </p>
      ) : null}
    </div>
  );
}

export function ThreadOwnerRecovery({ recovery }: { recovery: OwnerRecovery }) {
  const heading =
    recovery.kind === "lost-parent"
      ? "Parent chat unavailable"
      : recovery.kind === "failed"
        ? "Owning chat failed"
        : "Workflow owner unavailable";

  const version =
    recovery.kind === "lost-parent"
      ? `lost-parent:${recovery.pending}`
      : recovery.kind === "failed"
        ? `failed:${recovery.href}:${recovery.title}`
        : "unavailable-workflow";

  const registered = useRegisterComposerError({
    id: "thread-owner-recovery",
    priority: 50,
    tone: "warning",
    heading,
    version,
    renderPrimary: () => <OwnerRecoveryContent recovery={recovery} />,
    renderCompactRow: () => (
      <OwnerRecoveryContent recovery={recovery} compact />
    ),
  });

  if (registered) return null;

  return (
    <PromptStackCard
      tone="warning"
      ariaLabel="Chat ownership"
      className="px-3.5 py-2 text-xs"
    >
      <OwnerRecoveryContent recovery={recovery} />
    </PromptStackCard>
  );
}
