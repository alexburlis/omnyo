import { Fragment, useMemo, useState, type ReactNode } from "react";
import {
  describePendingInteractionToolUse,
  formatPendingInteractionSubjectDetailLines,
} from "@omnyo/domain/core-ui";
import { extractShellCommandFromString } from "@omnyo/thread-view";
import { Button } from "@omnyo/shared-ui/button";
import { Icon, type IconName } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { SegmentedControl } from "@omnyo/shared-ui/segmented-control";
import { useMinuteNow } from "@omnyo/shared-ui/hooks/use-minute-now";
import {
  QuestionOptionCompare,
  hasOptionPreviews,
  type QuestionFormController,
} from "@omnyo/shared-ui/question-form";
import type { Question } from "@omnyo/shared-ui/question-form-state";
import {
  QuestionMarkdown,
  QuestionPreview,
} from "@/components/ui/question-form";
import { MarkdownPreview } from "@/components/ui/markdown-preview";
import { buildMarkdownMessageLinkRouting } from "@/components/ui/markdown-link-routing";
import { CopyButton } from "@/components/ui/copy-button";
import { ConversationMessageContent } from "@/components/thread/timeline/ConversationMessageContent";
import { formatShortMessageTime } from "@/components/thread/timeline/MessageActionBar";
import {
  presentationIconName,
  presentationTintStyle,
} from "@/components/thread/timeline/presentation-display";
import { PluginCompactIconMask } from "@/components/plugin/PluginIcon";
import { usePluginIconUrl } from "@/lib/plugin-logos";
import {
  DecisionFileChangesDiffList,
  DecisionHighlightedCode,
  selectFileChangeTimelineItems,
} from "./DecisionCodeAndDiff";
import type { DecisionBackgroundMessage } from "./decision-background";
import type { DecisionTimelineContextValue } from "./DecisionTimelineContext";
import type {
  ApprovalDecisionRequest,
  PlanReviewDecisionRequest,
} from "./useThreadDecisionRequest";

type DecisionContextView = "background" | "compare";

export interface DecisionContextSource {
  background: readonly DecisionBackgroundMessage[];
  timeline: DecisionTimelineContextValue | null;
  onOpenInChat?: (rowId: string) => void;
}

function agentContextOf(question: Question): string | null {
  const context = question.context?.trim();

  return context ? context : null;
}

export function hasDecisionContext(
  question: Question,
  background: readonly DecisionBackgroundMessage[],
): boolean {
  return (
    agentContextOf(question) !== null ||
    hasOptionPreviews(question) ||
    background.length > 0
  );
}

function unwrapBacktickedCommand(command: string): string {
  const trimmed = command.trim();

  return trimmed.length > 2 &&
    trimmed.startsWith("`") &&
    trimmed.endsWith("`") &&
    !trimmed.slice(1, -1).includes("`")
    ? trimmed.slice(1, -1)
    : command;
}

function BriefFrame({
  layout,
  header,
  children,
  clipWhenStacked = true,
  ariaLabel = "What this decision refers to",
}: {
  layout: "columns" | "stacked";
  header: ReactNode;
  children: ReactNode;
  clipWhenStacked?: boolean;
  ariaLabel?: string;
}) {
  if (layout === "stacked") {
    return (
      <section
        aria-label={ariaLabel}
        data-decision-context=""
        className="mb-3 overflow-hidden rounded-xl border border-(--material-line) bg-surface-raised"
      >
        <div className="@container flex min-h-9 flex-wrap items-center gap-2 border-b border-border-hairline px-3 py-1.5">
          {header}
        </div>
        {clipWhenStacked ? (
          <ClippedContext>{children}</ClippedContext>
        ) : (
          <div className="p-3">{children}</div>
        )}
      </section>
    );
  }

  return (
    <section
      aria-label={ariaLabel}
      data-decision-context=""
      className="relative min-h-0 min-w-0 overflow-y-auto"
    >
      <div className="mx-auto max-w-[840px] px-5 pb-8 pt-3.5">
        <div className="@container mb-2.5 flex flex-wrap items-center gap-2">
          {header}
        </div>
        {children}
      </div>
    </section>
  );
}

function Eyebrow({
  icon,
  label,
  hint,
}: {
  icon: IconName;
  label: string;
  hint?: string;
}) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5 whitespace-nowrap text-xs font-medium text-muted-foreground">
      <Icon name={icon} className="size-3.5 shrink-0" aria-hidden="true" />
      <span className="min-w-0 truncate">{label}</span>
      {hint ? (
        <span className="font-normal text-subtle-foreground">· {hint}</span>
      ) : null}
    </span>
  );
}

export function DecisionContextPane({
  controller,
  threadId,
  providerName,
  source,
  layout,
}: {
  controller: QuestionFormController;
  threadId: string;
  providerName: string;
  source: DecisionContextSource;
  layout: "columns" | "stacked";
}) {
  const question = controller.currentQuestion;
  const agentContext = agentContextOf(question);
  const previews = hasOptionPreviews(question);
  const hasBackground = agentContext !== null || source.background.length > 0;

  const [chosenView, setChosenView] = useState<DecisionContextView | null>(
    null,
  );

  const [shownCount, setShownCount] = useState(1);

  const view: DecisionContextView =
    previews && (!hasBackground || chosenView !== "background")
      ? "compare"
      : "background";

  const latest = source.background[0];

  const showEarlierButton =
    view === "background" &&
    agentContext === null &&
    shownCount < source.background.length ? (
      <Button
        type="button"
        size="xs"
        variant="ghost"
        className="text-muted-foreground"
        onClick={() => setShownCount((count) => count + 1)}
      >
        <Icon name="ArrowUp" className="size-3" aria-hidden="true" />
        Show earlier
      </Button>
    ) : null;

  const openInChat =
    view === "background" &&
    agentContext === null &&
    latest !== undefined &&
    source.onOpenInChat ? (
      <Button
        type="button"
        size="xs"
        variant="ghost"
        className="shrink-0 text-muted-foreground"
        onClick={() => source.onOpenInChat?.(latest.id)}
      >
        <span className="@max-[20rem]:sr-only">Open in chat</span>
        <Icon name="ArrowUpRight" className="size-3" aria-hidden="true" />
      </Button>
    ) : null;

  const header = (
    <>
      {previews && hasBackground ? (
        <SegmentedControl
          ariaLabel="Context"
          size="sm"
          value={view}
          onValueChange={setChosenView}
          options={[
            {
              value: "background",
              label: agentContext !== null ? "Brief" : "Background",
              icon: "AlignLeft",
            },
            { value: "compare", label: "Compare options", icon: "Columns2" },
          ]}
        />
      ) : view === "compare" ? (
        <Eyebrow
          icon="Columns2"
          label="Option previews"
          hint="click one to choose"
        />
      ) : agentContext !== null ? (
        <Eyebrow icon="Sparkles" label={`Context from ${providerName}`} />
      ) : (
        <Eyebrow
          icon="AlignLeft"
          label={`What ${providerName} said before asking`}
        />
      )}
      <span className="flex-1" />
      {showEarlierButton}
      {openInChat}
    </>
  );

  const body =
    view === "compare" ? (
      <QuestionOptionCompare
        controller={controller}
        renderPreview={(preview) => (
          <QuestionPreview preview={preview} threadId={threadId} />
        )}
      />
    ) : agentContext !== null ? (
      <QuestionMarkdown content={agentContext} threadId={threadId} />
    ) : (
      <BackgroundMessages
        key={latest?.id}
        messages={source.background}
        shownCount={shownCount}
        threadId={threadId}
        timeline={source.timeline}
      />
    );

  return (
    <BriefFrame
      layout={layout}
      header={header}
      clipWhenStacked={view !== "compare"}
      ariaLabel="What this question refers to"
    >
      {body}
    </BriefFrame>
  );
}

export function PlanReviewContextPane({
  request,
  threadId,
  source,
  layout,
}: {
  request: PlanReviewDecisionRequest;
  threadId: string;
  source: DecisionContextSource;
  layout: "columns" | "stacked";
}) {
  const linkRouting = useMemo(
    () =>
      buildMarkdownMessageLinkRouting({
        onOpenLink: source.timeline?.onOpenLink,
        onOpenLocalFileLink: source.timeline?.onOpenLocalFileLink,
        threadId,
        workspaceRootPath: source.timeline?.workspaceRootPath,
      }),
    [
      source.timeline?.onOpenLink,
      source.timeline?.onOpenLocalFileLink,
      source.timeline?.workspaceRootPath,
      threadId,
    ],
  );

  const header = (
    <>
      <Eyebrow icon="FileText" label="Implementation plan" />
      {request.planFilePath ? (
        <code
          title={request.planFilePath}
          className="min-w-0 truncate rounded bg-surface-recessed px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground"
        >
          {request.planFilePath}
        </code>
      ) : null}
      <span className="flex-1" />
      <CopyButton text={request.plan} label="Copy plan" />
    </>
  );

  return (
    <BriefFrame
      layout={layout}
      header={header}
      clipWhenStacked={false}
      ariaLabel="Plan details"
    >
      <div data-testid="plan-review-request" className="min-w-0">
        <MarkdownPreview
          allowHtml
          content={request.plan}
          linkRouting={linkRouting}
        />
      </div>
    </BriefFrame>
  );
}

export function ApprovalContextPane({
  request,
  threadId,
  providerName,
  source,
  layout,
}: {
  request: ApprovalDecisionRequest;
  threadId: string;
  providerName: string;
  source: DecisionContextSource;
  layout: "columns" | "stacked";
}) {
  const { interaction, payload, subject } = request;
  const workspaceRootPath = source.timeline?.workspaceRootPath;
  const latestBackground = source.background[0] ?? null;

  const fileChanges = useMemo(
    () =>
      subject.kind === "file_change" && source.timeline
        ? selectFileChangeTimelineItems(
            source.timeline.timelineRows,
            subject.itemId,
          )
        : [],
    [source.timeline, subject],
  );

  let eyebrow: ReactNode;
  let mainContent: ReactNode;

  switch (subject.kind) {
    case "command": {
      const rawCommand = subject.command;

      const command = unwrapBacktickedCommand(
        extractShellCommandFromString(rawCommand) ?? rawCommand,
      );

      const detailLines = formatPendingInteractionSubjectDetailLines(
        interaction,
      )
        .filter(
          (line) =>
            !line.startsWith("Command: ") &&
            line !== `Action: ${rawCommand}` &&
            line !== `Action: ${command}`,
        )
        .filter((line) => !line.startsWith("Cwd: "));

      eyebrow = (
        <>
          <Eyebrow icon="Terminal" label="Command approval" />
          {subject.cwd ? (
            <span
              title={subject.cwd}
              className="inline-flex min-w-0 items-center gap-1 truncate rounded bg-surface-recessed px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground"
            >
              <Icon name="Folder" className="size-3 shrink-0" aria-hidden />
              <span className="truncate">{subject.cwd}</span>
            </span>
          ) : null}
        </>
      );

      mainContent = (
        <div className="flex flex-col gap-3" data-testid="command-preview">
          <DecisionHighlightedCode
            code={command}
            language="command"
            label="shell"
            commandPrompt
          />
          {detailLines.length > 0 ? (
            <ApprovalDetailLines lines={detailLines} />
          ) : null}
        </div>
      );
      break;
    }

    case "file_change": {
      const detailLines = formatPendingInteractionSubjectDetailLines(
        interaction,
      ).filter(
        (line) =>
          !line.startsWith("Write root: ") &&
          !(fileChanges.length > 0 && line.startsWith("Item: ")),
      );

      eyebrow = (
        <>
          <Eyebrow icon="FileDiff" label="File changes" />
          {subject.writeScope ? (
            <code className="min-w-0 truncate rounded bg-surface-recessed px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
              {subject.writeScope}
            </code>
          ) : null}
        </>
      );

      mainContent = (
        <div className="flex flex-col gap-3">
          {fileChanges.length > 0 ? (
            <DecisionFileChangesDiffList
              changes={fileChanges}
              workspaceRootPath={workspaceRootPath}
            />
          ) : null}
          {detailLines.length > 0 ? (
            <ApprovalDetailLines lines={detailLines} />
          ) : null}
        </div>
      );
      break;
    }

    case "tool_use": {
      const ask = describePendingInteractionToolUse({ ...payload, subject });

      eyebrow = <Eyebrow icon="Wrench" label={`Tool request · ${ask.tool}`} />;
      mainContent = <ApprovalToolUseCard ask={ask} threadId={threadId} />;
      break;
    }

    case "permission_grant": {
      const detailLines =
        formatPendingInteractionSubjectDetailLines(interaction);

      eyebrow = (
        <Eyebrow
          icon="Shield"
          label={
            subject.toolName
              ? `Permission · ${subject.toolName}`
              : "Permission request"
          }
        />
      );
      mainContent =
        detailLines.length > 0 ? (
          <ApprovalDetailLines lines={detailLines} />
        ) : null;
      break;
    }
  }

  return (
    <BriefFrame
      layout={layout}
      header={eyebrow}
      clipWhenStacked={false}
      ariaLabel="Approval details"
    >
      <div className="flex flex-col gap-4">
        {mainContent}
        {latestBackground !== null ? (
          <div className="border-t border-border-hairline pt-3">
            <p className="mb-2 text-xs font-medium text-muted-foreground">
              Why {providerName} asked
            </p>
            <BackgroundMessages
              key={latestBackground.id}
              messages={[latestBackground]}
              shownCount={1}
              threadId={threadId}
              timeline={source.timeline}
            />
          </div>
        ) : null}
      </div>
    </BriefFrame>
  );
}

export function ProseAskContextPane({
  threadId,
  providerName,
  source,
  layout,
}: {
  threadId: string;
  providerName: string;
  source: DecisionContextSource;
  layout: "columns" | "stacked";
}) {
  const [shownCount, setShownCount] = useState(1);
  const latest = source.background[0];

  const header = (
    <>
      <Eyebrow
        icon="AlignLeft"
        label={`What ${providerName} said before asking`}
      />
      <span className="flex-1" />
      {shownCount < source.background.length ? (
        <Button
          type="button"
          size="xs"
          variant="ghost"
          className="text-muted-foreground"
          onClick={() => setShownCount((count) => count + 1)}
        >
          <Icon name="ArrowUp" className="size-3" aria-hidden="true" />
          Show earlier
        </Button>
      ) : null}
      {latest !== undefined && source.onOpenInChat ? (
        <Button
          type="button"
          size="xs"
          variant="ghost"
          className="shrink-0 text-muted-foreground"
          onClick={() => source.onOpenInChat?.(latest.id)}
        >
          <span className="@max-[20rem]:sr-only">Open in chat</span>
          <Icon name="ArrowUpRight" className="size-3" aria-hidden="true" />
        </Button>
      ) : null}
    </>
  );

  return (
    <BriefFrame
      layout={layout}
      header={header}
      clipWhenStacked={false}
      ariaLabel="Message context"
    >
      <BackgroundMessages
        key={latest?.id}
        messages={source.background}
        shownCount={shownCount}
        threadId={threadId}
        timeline={source.timeline}
      />
    </BriefFrame>
  );
}

function ApprovalDetailLines({ lines }: { lines: readonly string[] }) {
  return (
    <ul className="min-w-0 max-w-full space-y-1 rounded-xl border border-(--material-line) bg-surface-raised px-3.5 py-2.5 text-xs text-muted-foreground [overflow-wrap:anywhere]">
      {lines.map((line) => (
        <li key={line}>{line}</li>
      ))}
    </ul>
  );
}

function ApprovalToolUseCard({
  ask,
  threadId,
}: {
  ask: ReturnType<typeof describePendingInteractionToolUse>;
  threadId: string;
}) {
  const iconUrl = usePluginIconUrl(ask.icon.glyph);

  return (
    <div
      className="min-w-0 max-w-full overflow-hidden rounded-xl border border-(--material-line) bg-surface-raised px-3.5 py-3"
      data-testid="tool-use-ask"
    >
      <div className="flex min-w-0 items-center gap-2 text-xs font-medium text-foreground">
        {iconUrl !== undefined ? (
          <PluginCompactIconMask
            url={iconUrl}
            className="size-3.5"
            style={presentationTintStyle(ask)}
          />
        ) : (
          <Icon
            name={presentationIconName(ask) ?? "Terminal"}
            fallback="Terminal"
            className="size-3.5 shrink-0"
            style={presentationTintStyle(ask)}
          />
        )}
        <span className="min-w-0 truncate font-mono">
          {ask.headline ?? ask.tool}
        </span>
      </div>
      {ask.headline !== null ? (
        <p className="mt-1 text-xs text-muted-foreground">Tool: {ask.tool}</p>
      ) : null}
      {ask.detail !== null ? (
        <div className="mt-2">
          <MarkdownPreview
            content={ask.detail}
            className="text-xs text-muted-foreground"
            linkRouting={buildMarkdownMessageLinkRouting({ threadId })}
            imagePolicy="alt-text"
          />
        </div>
      ) : null}
    </div>
  );
}

function ClippedContext({ children }: { children: ReactNode }) {
  const [expanded, setExpanded] = useState(false);

  return (
    <div>
      <div
        data-decision-context-clip={expanded ? undefined : ""}
        className={cn(
          "relative px-3 pt-2.5",
          !expanded &&
            "max-h-48 overflow-hidden after:pointer-events-none after:absolute after:inset-x-0 after:bottom-0 after:h-14 after:bg-linear-to-b after:from-transparent after:to-surface-raised-solid",
        )}
      >
        {children}
      </div>
      <div className="flex justify-center pb-1.5 pt-0.5">
        <Button
          type="button"
          size="xs"
          variant="ghost"
          aria-expanded={expanded}
          className="text-muted-foreground"
          onClick={() => setExpanded((current) => !current)}
        >
          {expanded ? "Show less" : "Show all"}
          <Icon
            name={expanded ? "ChevronUp" : "ChevronDown"}
            className="size-3"
            aria-hidden="true"
          />
        </Button>
      </div>
    </div>
  );
}

function BackgroundMessages({
  messages,
  shownCount,
  threadId,
  timeline,
}: {
  messages: readonly DecisionBackgroundMessage[];
  shownCount: number;
  threadId: string;
  timeline: DecisionTimelineContextValue | null;
}) {
  const now = useMinuteNow();
  const shown = messages.slice(0, shownCount);
  const latest = shown[0];

  if (latest === undefined) return null;

  const earlier = shown.slice(1).reverse();

  const renderMessage = (row: DecisionBackgroundMessage) => (
    <div data-decision-background-message={row.id}>
      <ConversationMessageContent
        role="assistant"
        id={row.id}
        threadId={threadId}
        turnId={row.turnId}
        text={row.text}
        attachments={row.attachments}
        showActions={false}
        showTimestamp={false}
        streaming={false}
        timestamp={row.createdAt}
        turnGit={row.turnGit}
        projectId={timeline?.projectId}
        workspaceRootPath={timeline?.workspaceRootPath}
        onOpenLink={timeline?.onOpenLink}
        onOpenLocalFileLink={timeline?.onOpenLocalFileLink}
        onOpenPluginPanel={timeline?.onOpenPluginPanel}
      />
    </div>
  );

  return (
    <div className="flex flex-col">
      {earlier.map((row) => (
        <Fragment key={row.id}>
          <div className="mb-2.5 flex items-center gap-2 text-xs text-subtle-foreground before:h-px before:flex-1 before:bg-border-hairline after:h-px after:flex-1 after:bg-border-hairline">
            Earlier · {formatShortMessageTime(row.createdAt, new Date(now))}
          </div>
          <div className="mb-4">{renderMessage(row)}</div>
        </Fragment>
      ))}
      {earlier.length > 0 ? (
        <div className="mb-2.5 flex items-center gap-2 text-xs text-subtle-foreground before:h-px before:flex-1 before:bg-border-hairline after:h-px after:flex-1 after:bg-border-hairline">
          Latest · {formatShortMessageTime(latest.createdAt, new Date(now))}
        </div>
      ) : null}
      {renderMessage(latest)}
    </div>
  );
}
