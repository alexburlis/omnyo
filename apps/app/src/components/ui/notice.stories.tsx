import type { ReactNode } from "react";
import { Alert, AlertDescription, AlertTitle } from "@omnyo/shared-ui/alert";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { Notice } from "@omnyo/shared-ui/notice";

export default { title: "ui/Notice" };

const LONG_PATH =
  "/Users/alex/worktrees/omnyo/claude--banner-narrow-widths/apps/app/src/components/promptbox/banner/WaitingToSendCard.tsx";

function Banners() {
  return (
    <>
      <Notice
        tone="error"
        icon="Unavailable"
        heading="Blocked"
        data-story-banner="blocked"
      >
        Follow up in this chat when the dependency is ready (Active chats
        finishing so the coordinator can restart).
      </Notice>
      <Notice
        tone="error"
        icon="CircleX"
        role="alert"
        heading="Child chat failed"
        meta="+2 more"
        data-story-banner="failed-actions"
        actions={
          <>
            <Button variant="ghost" size="xs">
              <Icon name="ArrowUpRight" aria-hidden="true" />
              <span>Open chat</span>
            </Button>
            <Button variant="soft" size="xs">
              Retry
            </Button>
            <Button variant="ghost" size="icon-xs" aria-label="Dismiss">
              <Icon name="X" aria-hidden="true" />
            </Button>
          </>
        }
        footer={
          <p className="pl-5.5 text-destructive-text">
            Could not retry run. Try again.
          </p>
        }
      >
        The provider stopped responding after 3 attempts.
      </Notice>
      <Notice
        tone="warning"
        icon="BellDot"
        heading="Needs you"
        data-story-banner="needs-you"
        actions={
          <Button variant="soft" size="xs">
            Reply
          </Button>
        }
      >
        Choose which release channel to publish to.
      </Notice>
      <Notice
        tone="success"
        heading="Ready to archive"
        data-story-banner="ready-archive"
        actions={
          <>
            <Button variant="ghost" size="xs">
              Not ready
            </Button>
            <Button variant="ghost" size="xs">
              <Icon name="Archive" aria-hidden="true" />
              Archive
            </Button>
          </>
        }
      />
      <Notice
        tone="warning"
        heading="Codex CLI is not installed"
        data-story-banner="provider-requirement"
        actions={
          <>
            <Button variant="ghost" size="xs">
              Use Claude
            </Button>
            <Button variant="soft" size="xs">
              Install
            </Button>
          </>
        }
      >
        Install it on this machine to start chats with Codex.
      </Notice>
      <Notice tone="neutral" heading="Saved to" data-story-banner="long-token">
        <code className="font-mono">{LONG_PATH}</code>
      </Notice>
      <Notice
        tone="warning"
        data-story-banner="no-heading-action"
        actions={
          <Button variant="ghost" size="icon-xs" aria-label="Dismiss">
            <Icon name="X" aria-hidden="true" />
          </Button>
        }
      >
        Switched to a fallback model because the selected one is unavailable.
      </Notice>
      <div className="rounded-xl border border-border bg-card">
        <Notice
          tone="error"
          variant="bare"
          heading="Diff unavailable"
          className="px-3 py-1.5"
          data-story-banner="bare"
          actions={
            <Button variant="ghost" size="xs">
              Retry
            </Button>
          }
        >
          The file is too large to render inline.
        </Notice>
      </div>
      <div className="rounded-xl border border-destructive/25 bg-destructive/[0.04] py-1.5 pl-3.5 pr-1.5">
        <Notice
          tone="error"
          variant="bare"
          heading="The run stopped"
          data-story-banner="continue"
          meta={
            <button
              type="button"
              className="inline-flex items-center gap-0.5 whitespace-nowrap align-top text-subtle-foreground"
            >
              <span>Technical details</span>
              <Icon name="ChevronDown" className="size-3" aria-hidden="true" />
            </button>
          }
          actions={
            <>
              <Button type="button" size="xs" variant="soft">
                <Icon
                  name="Sparkles"
                  className="text-muted-foreground"
                  aria-hidden="true"
                />
                <span>Continue with a different model</span>
                <Icon
                  name="ChevronDown"
                  className="text-muted-foreground"
                  aria-hidden="true"
                />
              </Button>
              <Button type="button" size="xs" className="font-medium">
                <Icon name="RotateCcw" aria-hidden="true" />
                <span>Continue now</span>
              </Button>
            </>
          }
        >
          <span className="text-muted-foreground">
            Claude Code reached its usage limit.
          </span>
        </Notice>
      </div>
      <Alert data-story-banner="alert">
        <Icon name="Info" />
        <AlertTitle>Server access</AlertTitle>
        <AlertDescription>
          This machine shares its server with everyone on your tailnet who signs
          in with an approved account.
        </AlertDescription>
      </Alert>
    </>
  );
}

function Stage({ children }: { children: ReactNode }) {
  return <div className="flex min-w-0 flex-col gap-2 p-3">{children}</div>;
}

export function Gallery() {
  return (
    <Stage>
      <Banners />
    </Stage>
  );
}

export function NarrowPanes() {
  return (
    <div className="flex flex-col gap-4 p-3">
      {[240, 288, 320].map((width) => (
        <div key={width} className="flex flex-col gap-1">
          <p className="text-2xs text-muted-foreground">{width} px pane</p>
          <div
            data-story-pane={width}
            className="flex flex-col gap-2"
            style={{ width }}
          >
            <Banners />
          </div>
        </div>
      ))}
    </div>
  );
}
