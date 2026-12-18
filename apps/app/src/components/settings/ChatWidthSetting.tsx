import { Slider } from "@omnyo/shared-ui/slider";
import { useAtom } from "jotai";
import {
  CHAT_WIDTH_MAX_PX,
  CHAT_WIDTH_MIN_PX,
  CHAT_WIDTH_OPTIONS,
  CHAT_WIDTH_STEP_PX,
  type ChatWidth,
  chatWidthPreferenceAtom,
  clampChatWidth,
  formatChatWidth,
  getChatWidthForOptionKey,
  getChatWidthOption,
} from "@/lib/chat-width-preference";
import { ChoiceDropdownSetting } from "./ChoiceDropdownSetting";

/** The mockup pane stands for a pane a little wider than the slider's maximum, so the widest setting and Full width still look different. */
const MOCKUP_PANE_PX = CHAT_WIDTH_MAX_PX * 1.1;

export function ChatWidthSetting() {
  const [width, setWidth] = useAtom(chatWidthPreferenceAtom);

  return (
    <div className="flex w-full min-w-0 flex-col gap-3">
      <ChoiceDropdownSetting
        label="Chat width"
        description="Set how wide conversations can be on this device."
        triggerAriaLabel="Chat width"
        options={CHAT_WIDTH_OPTIONS}
        selected={getChatWidthOption(width)}
        onSelect={(key) => setWidth(getChatWidthForOptionKey(key))}
      />
      <ChatWidthMockup width={width} />
      <div className="flex items-center gap-3">
        <span className="min-w-12 shrink-0 whitespace-nowrap text-xs tabular-nums text-subtle-foreground">
          {formatChatWidth(CHAT_WIDTH_MIN_PX)}
        </span>
        <Slider
          aria-label="Chat width in pixels"
          min={CHAT_WIDTH_MIN_PX}
          max={CHAT_WIDTH_MAX_PX}
          step={CHAT_WIDTH_STEP_PX}
          value={[width === "full" ? CHAT_WIDTH_MAX_PX : width]}
          onValueChange={([next]) => {
            if (next !== undefined) setWidth(clampChatWidth(next));
          }}
        />
        <span className="min-w-14 shrink-0 whitespace-nowrap text-right text-xs tabular-nums text-subtle-foreground">
          {formatChatWidth(CHAT_WIDTH_MAX_PX)}
        </span>
      </div>
    </div>
  );
}

function ChatWidthMockup({ width }: { width: ChatWidth }) {
  const columnPercent =
    width === "full" ? 100 : Math.min(100, (width / MOCKUP_PANE_PX) * 100);

  return (
    <div
      aria-hidden
      data-testid="chat-width-mockup"
      className="relative flex h-28 w-full flex-col justify-end overflow-hidden rounded-2xl border border-border bg-muted/30 px-2 pb-2 pt-3"
    >
      <span className="absolute right-2 top-1.5 text-[11px] font-medium tabular-nums text-subtle-foreground">
        {formatChatWidth(width)}
      </span>
      <div
        className="mx-auto flex w-full flex-col gap-1.5 transition-[max-width] duration-(--motion-duration-fast) ease-out"
        style={{ maxWidth: `${columnPercent}%` }}
      >
        <div className="ml-auto h-3 w-2/5 rounded-md bg-primary/25" />
        <div className="h-1.5 w-full rounded-full bg-foreground/15" />
        <div className="h-1.5 w-11/12 rounded-full bg-foreground/15" />
        <div className="h-1.5 w-3/5 rounded-full bg-foreground/15" />
        <div className="mt-1 h-5 w-full rounded-md border border-border bg-background" />
      </div>
    </div>
  );
}
