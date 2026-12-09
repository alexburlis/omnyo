import { Fragment, useState, type ReactNode } from "react";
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
import { ConversationMessageContent } from "@/components/thread/timeline/ConversationMessageContent";
import { formatShortMessageTime } from "@/components/thread/timeline/MessageActionBar";
import type { DecisionBackgroundMessage } from "./decision-background";
import type { DecisionTimelineContextValue } from "./DecisionTimelineContext";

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

  const view: DecisionContextView =
    previews && (!hasBackground || chosenView !== "background")
      ? "compare"
      : "background";

  const latest = source.background[0];

  const openInChat =
    view === "background" &&
    agentContext === null &&
    latest !== undefined &&
    source.onOpenInChat ? (
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className="shrink-0 text-muted-foreground"
        onClick={() => source.onOpenInChat?.(latest.id)}
      >
        <span className="@max-[20rem]:sr-only">Open in chat</span>
        <Icon name="ArrowUpRight" className="size-3.5" aria-hidden="true" />
      </Button>
    ) : null;

  const switcher =
    previews && hasBackground ? (
      <SegmentedControl
        ariaLabel="Context"
        size="sm"
        value={view}
        onValueChange={setChosenView}
        options={[
          { value: "background", label: "Background", icon: "AlignLeft" },
          { value: "compare", label: "Compare options", icon: "Columns2" },
        ]}
      />
    ) : view === "compare" ? (
      <SourceLabel icon="Columns2" label="Option previews" />
    ) : agentContext !== null ? (
      <SourceLabel icon="Sparkles" label={`Context from ${providerName}`} />
    ) : (
      <SourceLabel
        icon="AlignLeft"
        label={`What ${providerName} said before asking`}
      />
    );

  const body =
    view === "compare" ? (
      <div className="flex flex-col gap-3">
        {previews && hasBackground ? (
          <SourceLabel
            icon="Columns2"
            label="Option previews"
            hint="click one to choose it"
            small
          />
        ) : null}
        <QuestionOptionCompare
          controller={controller}
          renderPreview={(preview) => (
            <QuestionPreview preview={preview} threadId={threadId} />
          )}
        />
      </div>
    ) : agentContext !== null ? (
      <QuestionMarkdown content={agentContext} threadId={threadId} />
    ) : (
      <BackgroundMessages
        key={latest?.id}
        messages={source.background}
        threadId={threadId}
        providerName={providerName}
        timeline={source.timeline}
        showSourceLabel={previews}
      />
    );

  if (layout === "stacked")
    return (
      <section
        aria-label="What this question refers to"
        data-decision-context=""
        className="mb-4 overflow-hidden rounded-2xl border border-(--material-line) bg-surface-raised"
      >
        <div className="@container flex h-11 items-center gap-2.5 border-b border-(--material-line) pl-3.5 pr-2">
          {switcher}
          <span className="flex-1" />
          {openInChat}
        </div>
        {view === "compare" ? (
          <div className="p-3">{body}</div>
        ) : (
          <ClippedContext>{body}</ClippedContext>
        )}
      </section>
    );

  return (
    <section
      aria-label="What this question refers to"
      data-decision-context=""
      className="relative min-h-0 min-w-0 overflow-y-auto"
    >
      <div className="sticky top-0 z-10 flex h-12 items-center gap-2.5 border-b border-border-hairline bg-background/92 pl-7 pr-5 backdrop-blur-sm">
        {switcher}
        <span className="flex-1" />
        {openInChat}
      </div>
      <div className="max-w-[820px] px-7 pb-10 pt-5">{body}</div>
    </section>
  );
}

function SourceLabel({
  icon,
  label,
  hint,
  small = false,
}: {
  icon: IconName;
  label: string;
  hint?: string;
  small?: boolean;
}) {
  return (
    <span
      className={cn(
        "inline-flex min-w-0 items-center gap-2 whitespace-nowrap font-medium",
        small ? "text-xs text-muted-foreground" : "text-sm text-foreground",
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          "grid shrink-0 place-items-center rounded-md bg-surface-recessed text-muted-foreground",
          small ? "size-4.5" : "size-5",
        )}
      >
        <Icon name={icon} className="size-3" />
      </span>
      <span className="min-w-0 truncate">{label}</span>
      {hint ? (
        <span className="font-normal text-subtle-foreground">· {hint}</span>
      ) : null}
    </span>
  );
}

function ClippedContext({ children }: { children: ReactNode }) {
  const [expanded, setExpanded] = useState(false);

  return (
    <div>
      <div
        data-decision-context-clip={expanded ? undefined : ""}
        className={cn(
          "relative px-3.5 pt-3.5",
          !expanded &&
            "max-h-57 overflow-hidden after:pointer-events-none after:absolute after:inset-x-0 after:bottom-0 after:h-18 after:bg-linear-to-b after:from-transparent after:to-surface-raised-solid",
        )}
      >
        {children}
      </div>
      <div className="flex justify-center pb-2.5 pt-1">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          aria-expanded={expanded}
          className="text-muted-foreground"
          onClick={() => setExpanded((current) => !current)}
        >
          {expanded ? "Show less" : "Show all"}
          <Icon
            name={expanded ? "ChevronUp" : "ChevronDown"}
            className="size-3.5"
            aria-hidden="true"
          />
        </Button>
      </div>
    </div>
  );
}

function BackgroundMessages({
  messages,
  threadId,
  providerName,
  timeline,
  showSourceLabel,
}: {
  messages: readonly DecisionBackgroundMessage[];
  threadId: string;
  providerName: string;
  timeline: DecisionTimelineContextValue | null;
  showSourceLabel: boolean;
}) {
  const [shownCount, setShownCount] = useState(1);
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
      {shownCount < messages.length ? (
        <div className="mb-4 flex items-center gap-2.5 text-xs text-subtle-foreground before:h-px before:flex-1 before:bg-border-hairline after:h-px after:flex-1 after:bg-border-hairline">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="min-w-0 text-muted-foreground"
            onClick={() => setShownCount((count) => count + 1)}
          >
            <Icon name="ArrowUp" className="size-3.5" aria-hidden="true" />
            <span className="truncate">Show earlier message</span>
          </Button>
        </div>
      ) : null}
      {earlier.map((row) => (
        <Fragment key={row.id}>
          <div className="mb-3 flex items-center gap-2.5 text-xs text-subtle-foreground before:h-px before:flex-1 before:bg-border-hairline after:h-px after:flex-1 after:bg-border-hairline">
            Earlier · {formatShortMessageTime(row.createdAt, new Date(now))}
          </div>
          {renderMessage(row)}
        </Fragment>
      ))}
      <p className="mb-3 flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
        {showSourceLabel || earlier.length > 0 ? (
          <span className="min-w-0 font-medium">
            What {providerName} said before asking
          </span>
        ) : (
          <span className="whitespace-nowrap">Latest message</span>
        )}
        <span className="whitespace-nowrap text-subtle-foreground">
          · {formatShortMessageTime(latest.createdAt, new Date(now))}
        </span>
      </p>
      {renderMessage(latest)}
    </div>
  );
}
