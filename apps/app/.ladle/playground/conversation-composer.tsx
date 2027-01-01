import type { ReactNode, RefObject } from "react";
import {
  ComposerPanel,
  ComposerPanelsProvider,
} from "@/components/promptbox/ComposerPanels";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { StatusDot, type StatusTone } from "@omnyo/shared-ui/status-dot";
import {
  DOCKED_PROMPT_SURFACE,
  promptBoxFrameClass,
} from "@/components/promptbox/prompt-box-surface";
import { ComposerAboveDock } from "@/components/promptbox/chrome/ComposerCrownBand";
import { COMPOSER_SEND_BUTTON_CLASS } from "@/components/promptbox/composer-tool-button";
import { TimelineWorkingDot } from "@/components/thread/timeline/TimelineStatusIndicator";
import { ThreadTimelineScrollToBottomButton } from "@/views/thread-detail/ThreadTimelineScrollToBottomButton";
import { ComposerChromeProvider } from "@/components/promptbox/chrome/composer-chrome-registry";
import { ComposerErrorCard } from "@/components/promptbox/chrome/ComposerErrorCard";
import { ComposerUnifiedStrip } from "@/components/promptbox/chrome/ComposerUnifiedStrip";
import { MobileTwoTapArchiveButton } from "@/components/promptbox/chrome/MobileTwoTapArchiveButton";
import {
  SampleActivity,
  SampleQueue,
  SampleRecovery,
} from "./composer-samples";
import type { ComposerSample } from "./settings";
import { SampleQuestion } from "./pending-question";
import { glanceExample, scenario } from "./scenarios";
import "./composer-preview.css";

type ComposerChat = {
  archived?: boolean;
  archiveDismissed?: boolean;
  draft: string;
  prompt: string;
  reply: string;
  sent: string[];
  title: string;
  tone: StatusTone;
};

function LiveMark({ tone }: { tone: StatusTone }) {
  return tone === "active" ? <TimelineWorkingDot /> : <StatusDot tone={tone} />;
}

function ArchiveActions({
  mobile,
  compact,
  onArchive,
  onNotReady,
}: {
  mobile: boolean;
  compact: boolean;
  onArchive: () => void;
  onNotReady: () => void;
}) {
  return (
    <div
      role="group"
      aria-label="Ready to archive"
      className="flex shrink-0 items-center gap-1"
    >
      <Button
        type="button"
        variant="ghost"
        size={compact ? "sm" : "xs"}
        aria-label="Not ready"
        className="text-muted-foreground hover:text-foreground max-md:size-9"
        onClick={onNotReady}
      >
        {(mobile || !compact) && (
          <Icon name="Clock" className="size-3.5" aria-hidden="true" />
        )}
        {!mobile && "Not ready"}
      </Button>
      {mobile ? (
        <MobileTwoTapArchiveButton onArchive={onArchive} />
      ) : (
        <Button
          type="button"
          variant={compact ? "soft" : "default"}
          size={compact ? "sm" : "xs"}
          onClick={onArchive}
        >
          <Icon name="Archive" aria-hidden="true" />
          Archive
        </Button>
      )}
    </div>
  );
}

function glanceStatus(chat: ComposerChat, ready: boolean, compact: boolean) {
  if (chat.archived) return "Archived";

  if (ready) return compact ? "Ready" : "Ready to archive";

  if (chat.tone === "active") return "Working";

  return chat.tone === "warning" ? "Needs you" : "Done";
}

function SceneGlance({
  chat,
  summary,
  detailed,
  example,
  panelKey,
  ready,
  compact,
}: {
  example: ReturnType<typeof glanceExample>;
  panelKey: string;
  ready: boolean;
  compact: boolean;
  chat: ComposerChat;
  summary: boolean;
  detailed: boolean;
}) {
  const status = glanceStatus(chat, ready, compact);

  const headline = example?.headline ?? chat.reply.split("\n")[0];

  const files = detailed
    ? [
        ["RegionalTimetableReconnectController.tsx", "Retry logic"],
        [
          "Strasbourg-Central-Kehl-border-crossing-platform-accessibility.json",
          "Station data",
        ],
        ["international-station-aliases.spec.ts", "Search tests"],
        ["screen-reader-focus-after-reconnect.webm", "Phone recording"],
        ["overnight-service-integration-results.md", "3 routes"],
        ["station-search-desktop-before-and-after.png", "Desktop"],
      ]
    : [
        ["StationSearch.tsx", "Shortcut overlay"],
        ["MapView.tsx", "Focus restoration"],
      ];

  return (
    <ComposerPanel
      title="Glance"
      panelKey={panelKey}
      status={summary && <LiveMark tone={chat.tone} />}
      summary={
        summary && (
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="shrink-0 font-medium text-foreground">
              {status}
            </span>
            <span className="truncate">
              {example && compact ? null : "· "}
              {headline}
            </span>
          </span>
        )
      }
      icon={
        <svg
          className="size-3.5 shrink-0"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <circle cx="6.5" cy="7.5" r="2.5" />
          <circle cx="6.5" cy="16.5" r="2.5" />
          <path d="M12 7.5h8.5M12 16.5h8.5" />
        </svg>
      }
    >
      {example ? (
        <div
          data-omnyo-glance-scroll=""
          className="space-y-2 px-3.5 py-3 text-sm leading-snug wrap-anywhere"
        >
          <p className="font-medium">{headline}</p>
          <p>{example.outcome}</p>
          <p className="text-xs text-muted-foreground">{example.evidence}</p>
        </div>
      ) : (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <div className="flex shrink-0 items-center gap-2 py-1.5 pr-3.5 pl-3.5 text-xs">
            <span className="inline-flex shrink-0 items-center gap-1.5 font-medium">
              <LiveMark tone={chat.tone} />
              {status}
            </span>
            <span className="min-w-0 truncate text-muted-foreground">
              · {chat.title}
            </span>
          </div>
          <div
            data-omnyo-glance-scroll=""
            className="min-h-0 min-w-0 flex-1 space-y-2.5 overflow-y-auto overscroll-contain px-3.5 pb-3"
          >
            <p className="text-sm leading-snug font-medium text-pretty">
              {headline}
            </p>
            <section
              aria-label="Deliverables"
              className="min-w-0 space-y-1 border-t border-border-hairline pt-2"
            >
              {files.map(([file, description]) => (
                <div
                  key={file}
                  className="flex items-center gap-2 rounded-lg py-0.5 text-xs"
                >
                  <Icon
                    name="FileCode"
                    className="size-4 shrink-0 text-muted-foreground"
                    aria-hidden
                  />
                  <span
                    className="min-w-0 flex-1 truncate font-medium text-timeline-accent"
                    title={file}
                  >
                    {file}
                  </span>
                  <span className="shrink-0 text-caption text-muted-foreground">
                    {description}
                  </span>
                </div>
              ))}
            </section>
            <dl
              aria-label="Facts"
              className="min-w-0 space-y-1.5 border-t border-border-hairline pt-2 text-xs"
            >
              <div className="flex items-baseline justify-between gap-2">
                <dt className="text-muted-foreground">Panel open</dt>
                <dd className="font-medium tabular-nums">130 ms (-48%)</dd>
              </div>
              <div className="flex items-baseline justify-between gap-2">
                <dt className="text-muted-foreground">Panel close</dt>
                <dd className="font-medium tabular-nums">100 ms (-60%)</dd>
              </div>
              <div className="flex items-baseline justify-between gap-2">
                <dt className="text-muted-foreground">Keyboard checks</dt>
                <dd className="font-medium text-success-foreground tabular-nums">
                  Passing
                </dd>
              </div>
            </dl>
            <p className="flex min-w-0 items-baseline gap-1.5 border-t border-border-hairline pt-2 text-xs leading-snug text-muted-foreground">
              <span className="shrink-0 font-medium">Next</span>
              <span className="min-w-0">
                Try Motion presets in the inspector to compare 130 ms vs 250 ms.
              </span>
            </p>
          </div>
        </div>
      )}
    </ComposerPanel>
  );
}

export function SceneComposer({
  sample,
  compactLayout,
  mobile,
  onArchive,
  onNotReady,
  chat,
  activity,
  editor,
  onDraft,
  onSend,
  onQueuedSend,
  onResolve,
  children,
}: {
  sample: ComposerSample;
  compactLayout: boolean;
  mobile: boolean;
  onArchive: (archived: boolean) => void;
  onNotReady: () => void;
  chat: ComposerChat;
  activity: boolean;
  editor: RefObject<HTMLTextAreaElement | null>;
  onDraft: (draft: string) => void;
  onSend: () => void;
  onQueuedSend: (text: string) => void;
  onResolve: (text: string | null) => void;
  children: ReactNode;
}) {
  const show =
    sample === "chat" ? activity && Boolean(chat.reply) : sample !== "empty";

  const { queued, question, labels } = scenario(sample);
  const example = glanceExample(sample);
  const pending = question && chat.tone === "warning";
  const working = sample === "working" || sample === "sidebar" || queued;

  const tone = pending
    ? "warning"
    : sample === "chat" || example
      ? chat.tone
      : working
        ? "active"
        : "success";

  const comparing = show && sample !== "chat";

  const ready = Boolean(
    example && !chat.archived && !chat.archiveDismissed && tone === "success",
  );

  const actions = ready ? (
    <ArchiveActions
      compact={compactLayout}
      mobile={mobile}
      onNotReady={onNotReady}
      onArchive={() => onArchive(true)}
    />
  ) : null;

  const trailing = example ? (
    chat.archived ? (
      <Button size="sm" variant="ghost" onClick={() => onArchive(false)}>
        Undo archive
      </Button>
    ) : compactLayout ? (
      actions
    ) : null
  ) : comparing && mobile && !chat.archived ? (
    <MobileTwoTapArchiveButton onArchive={() => onArchive(true)} />
  ) : null;

  return (
    <ComposerChromeProvider>
      <ComposerPanelsProvider>
        {show && (
          <>
            <SceneGlance
              chat={{ ...chat, tone: chat.archived ? "success" : tone }}
              panelKey={sample === "review" ? "Glance-review" : "Glance"}
              summary={comparing || tone === "active"}
              detailed={labels}
              example={
                example && chat.sent.length
                  ? {
                      headline: "Checking your follow-up",
                      outcome: chat.sent.at(-1)!,
                      evidence: "Waiting for the next route check.",
                    }
                  : example
              }
              ready={ready}
              compact={compactLayout}
            />
            {comparing && !example && (
              <ComposerPanel
                panelKey="goal"
                title="Goal"
                icon={<Icon name="Target" className="size-3.5 shrink-0" />}
                status={
                  <span className="flex items-center gap-1.5">
                    <LiveMark tone={tone} />
                    <span data-panel-status-text="">
                      {pending ? "Needs you" : working ? "Active" : "Done"}
                    </span>
                  </span>
                }
                summary={chat.prompt}
              >
                <p className="px-3.5 py-3 text-sm wrap-anywhere">
                  {chat.prompt}
                </p>
              </ComposerPanel>
            )}
            {pending && <SampleQuestion onResolve={onResolve} />}
            {working && <SampleActivity />}
            {sample === "recovery" && <SampleRecovery />}
          </>
        )}
        <ComposerAboveDock
          scrollToBottom={
            <ThreadTimelineScrollToBottomButton active={tone === "active"} />
          }
          isPrimaryComposer
          showsPrompt
          hasDockSurface
          hasMobileActionRow={false}
          upperChrome={<ComposerErrorCard resetKey={sample} />}
          crown={
            <>
              <ComposerUnifiedStrip
                showPanelsSlot
                resetKey={sample}
                trailingAction={trailing}
              />
              {!compactLayout && example && ready && (
                <div
                  data-preview-archive-row=""
                  className="flex min-h-9 min-w-0 flex-wrap items-center gap-x-2 gap-y-1 px-3 py-1 text-xs"
                >
                  <p className="line-clamp-2 min-w-0 flex-[1_1_10rem] leading-snug">
                    {example.outcome}{" "}
                    <span className="text-muted-foreground">
                      · {example.evidence}
                    </span>
                  </p>
                  {actions}
                </div>
              )}
              {show && queued && (
                <SampleQueue
                  long={question}
                  compact={compactLayout}
                  onSend={onQueuedSend}
                />
              )}
            </>
          }
          anchorContent={
            <>
              <div
                data-follow-up-composer=""
                data-preview-layout={compactLayout ? "compact" : "original"}
                className="relative z-20"
              >
                <div
                  data-promptbox=""
                  className={promptBoxFrameClass(DOCKED_PROMPT_SURFACE)}
                >
                  <textarea
                    ref={editor}
                    data-promptbox-editor-scroll=""
                    aria-label="Message"
                    value={chat.draft}
                    placeholder={
                      chat.prompt || chat.sent.length
                        ? "Ask a follow-up"
                        : "Ask anything"
                    }
                    rows={1}
                    className="block max-h-[20dvh] w-full resize-none field-sizing-content overflow-y-auto bg-transparent px-4 py-2.5 text-base leading-relaxed outline-none placeholder:text-muted-foreground"
                    onChange={(event) => onDraft(event.target.value)}
                    onKeyDown={(event) => {
                      if (
                        event.key === "Enter" &&
                        !event.shiftKey &&
                        !event.nativeEvent.isComposing
                      ) {
                        event.preventDefault();
                        onSend();
                      }
                    }}
                  />
                  <div
                    data-promptbox-action-row=""
                    className="relative flex min-h-11.5 min-w-0 items-center gap-1 pt-1.5 pr-3.25 pb-2 pl-3.5 select-none max-md:min-h-9"
                  >
                    <div
                      data-promptbox-standard-actions=""
                      className="flex min-w-0 flex-1 items-center gap-1"
                    >
                      {children}
                    </div>
                    <div
                      data-promptbox-submit-group=""
                      className="flex shrink-0"
                    >
                      <Button
                        data-promptbox-submit-action=""
                        className={COMPOSER_SEND_BUTTON_CLASS}
                        aria-label="Send message"
                        size="sm"
                        disabled={!chat.draft.trim()}
                        onClick={onSend}
                      >
                        <Icon name="ArrowRight" className="size-4" />
                      </Button>
                    </div>
                  </div>
                </div>
              </div>
              {show && tone === "active" && (
                <span
                  aria-hidden="true"
                  data-composer-working=""
                  className="omnyo-swell-colors"
                />
              )}
            </>
          }
        />
      </ComposerPanelsProvider>
    </ComposerChromeProvider>
  );
}
