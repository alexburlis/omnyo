import type { ReactNode, RefObject } from "react";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@omnyo/shared-ui/collapsible";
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

  return (
    <Collapsible data-composer-panels="">
      <CollapsibleContent data-panel-body="" role="region" aria-label="Glance">
        <div className="flex items-center gap-2 px-3.5 py-1.5 text-xs">
          <StatusDot tone={chat.tone} />
          <span className="font-medium">{status}</span>
          <span className="truncate text-muted-foreground">· {chat.title}</span>
        </div>
        <div
          data-omnyo-glance-scroll=""
          className="px-3.5 pb-3 text-sm leading-snug font-medium text-pretty"
        >
          {chat.reply.split("\n")[0]}
        </div>
      </CollapsibleContent>
      <CollapsibleTrigger data-panel-toggle="Glance" className="group">
        <Icon name="ListTodo" className="size-4 shrink-0" />
        <span className="truncate font-medium tracking-tight">Glance</span>
        <Icon
          name="ChevronUp"
          className="ml-auto size-3.5 shrink-0 text-muted-foreground group-data-[state=open]:rotate-180"
        />
      </CollapsibleTrigger>
    </Collapsible>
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
