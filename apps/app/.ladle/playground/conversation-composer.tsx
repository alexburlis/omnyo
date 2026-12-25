import type { ReactNode, RefObject } from "react";
import { ComposerPanel } from "@/components/promptbox/ComposerPanels";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { StatusDot, type StatusTone } from "@omnyo/shared-ui/status-dot";
import {
  DOCKED_PROMPT_SURFACE,
  promptBoxFrameClass,
} from "@/components/promptbox/prompt-box-surface";
import { ComposerAboveDock } from "@/components/promptbox/chrome/ComposerCrownBand";
import { COMPOSER_SEND_BUTTON_CLASS } from "@/components/promptbox/composer-tool-button";
import { ThreadTimelineScrollToBottomButton } from "@/views/thread-detail/ThreadTimelineScrollToBottomButton";

type ComposerChat = {
  draft: string;
  prompt: string;
  reply: string;
  sent: string[];
  title: string;
  tone: StatusTone;
};

function SceneGlance({ chat }: { chat: ComposerChat }) {
  const status =
    chat.tone === "active"
      ? "Working"
      : chat.tone === "warning"
        ? "Needs you"
        : "Done";

  const headline = chat.reply.split("\n")[0];

  return (
    <ComposerPanel
      title="Glance"
      icon={<Icon name="ListTodo" className="size-4 shrink-0" />}
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <div className="flex shrink-0 items-center gap-2 py-1.5 pr-3.5 pl-3.5 text-xs">
          <span className="inline-flex shrink-0 items-center gap-1.5 font-medium">
            <StatusDot tone={chat.tone} />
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
            <div className="flex items-center gap-2 rounded-lg py-0.5 text-xs">
              <Icon
                name="FileCode"
                className="size-4 shrink-0 text-muted-foreground"
                aria-hidden
              />
              <span className="min-w-0 flex-1 truncate font-medium text-timeline-accent">
                StationSearch.tsx
              </span>
              <span className="shrink-0 text-caption text-muted-foreground">
                Shortcut overlay
              </span>
            </div>
            <div className="flex items-center gap-2 rounded-lg py-0.5 text-xs">
              <Icon
                name="FileCode"
                className="size-4 shrink-0 text-muted-foreground"
                aria-hidden
              />
              <span className="min-w-0 flex-1 truncate font-medium text-timeline-accent">
                MapView.tsx
              </span>
              <span className="shrink-0 text-caption text-muted-foreground">
                Focus restoration
              </span>
            </div>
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
    </ComposerPanel>
  );
}

export function SceneComposer({
  chat,
  activity,
  editor,
  onDraft,
  onSend,
  children,
}: {
  chat: ComposerChat;
  activity: boolean;
  editor: RefObject<HTMLTextAreaElement | null>;
  onDraft: (draft: string) => void;
  onSend: () => void;
  children: ReactNode;
}) {
  return (
    <ComposerAboveDock
      scrollToBottom={
        <ThreadTimelineScrollToBottomButton active={chat.tone === "active"} />
      }
      isPrimaryComposer
      showsPrompt
      hasDockSurface
      hasMobileActionRow={false}
      upperChrome={null}
      crown={activity && chat.reply ? <SceneGlance chat={chat} /> : null}
      anchorContent={
        <>
          <div data-follow-up-composer="" className="relative z-20">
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
                <div data-promptbox-submit-group="" className="flex shrink-0">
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
          {activity && chat.tone === "active" && (
            <span
              aria-hidden="true"
              data-composer-working=""
              className="omnyo-swell-colors"
            />
          )}
        </>
      }
    />
  );
}
