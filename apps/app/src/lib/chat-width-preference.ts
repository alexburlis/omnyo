import { useAtomValue } from "jotai";
import { atomWithStorage } from "jotai/utils";
import { useLayoutEffect } from "react";
import { createLocalStorageSyncStorage } from "./browser-storage";

/** A pixel cap for the conversation column, or "full" to fill the chat pane. */
export type ChatWidth = number | "full";

export const CHAT_WIDTH_MIN_PX = 600;

export const CHAT_WIDTH_MAX_PX = 1600;

export const CHAT_WIDTH_STEP_PX = 4;

/** 10% wider than the original 760 px column. */
export const DEFAULT_CHAT_WIDTH_PX = 836;

export const CHAT_WIDTH_OPTIONS = [
  {
    key: "standard",
    title: "Standard",
    description: `Up to ${formatChatWidth(DEFAULT_CHAT_WIDTH_PX)}`,
    width: DEFAULT_CHAT_WIDTH_PX,
  },
  {
    key: "wide",
    title: "Wide",
    description: `Up to ${formatChatWidth(1120)}`,
    width: 1120,
  },
  {
    key: "full",
    title: "Full width",
    description: "Fills the available chat pane",
    width: "full",
  },
] as const satisfies readonly {
  key: string;
  title: string;
  description: string;
  width: ChatWidth;
}[];

const CUSTOM_CHAT_WIDTH_OPTION = { key: "custom", title: "Custom" } as const;

const CHAT_WIDTH_CSS_VARIABLE = "--omnyo-chat-max-width";

const PIXEL_CHAT_WIDTH_CLASS_NAME = "max-w-[var(--omnyo-chat-max-width,836px)]";

export function clampChatWidth(px: number): number {
  const stepped =
    Math.round((px - CHAT_WIDTH_MIN_PX) / CHAT_WIDTH_STEP_PX) *
      CHAT_WIDTH_STEP_PX +
    CHAT_WIDTH_MIN_PX;

  return Math.min(CHAT_WIDTH_MAX_PX, Math.max(CHAT_WIDTH_MIN_PX, stepped));
}

function parseChatWidth(
  storedValue: string | null,
  initialValue: ChatWidth,
): ChatWidth {
  if (storedValue === null) return initialValue;

  const preset = CHAT_WIDTH_OPTIONS.find(({ key }) => key === storedValue);

  if (preset) return preset.width;

  const px = Number(storedValue);

  return Number.isFinite(px) ? clampChatWidth(px) : initialValue;
}

export const chatWidthPreferenceAtom = atomWithStorage<ChatWidth>(
  "omnyo.chat.width",
  DEFAULT_CHAT_WIDTH_PX,
  createLocalStorageSyncStorage<ChatWidth>({
    parse: parseChatWidth,
    serialize: String,
  }),
  { getOnInit: true },
);

export function formatChatWidth(width: ChatWidth): string {
  return width === "full"
    ? "Full width"
    : `${width.toLocaleString("en-US")} px`;
}

export function getChatWidthOption(width: ChatWidth) {
  return (
    CHAT_WIDTH_OPTIONS.find((option) => option.width === width) ??
    CUSTOM_CHAT_WIDTH_OPTION
  );
}

export function getChatWidthForOptionKey(key: string): ChatWidth {
  return (
    CHAT_WIDTH_OPTIONS.find((option) => option.key === key)?.width ??
    DEFAULT_CHAT_WIDTH_PX
  );
}

export function useChatWidthClassName() {
  const width = useAtomValue(chatWidthPreferenceAtom);

  useLayoutEffect(() => {
    if (width === "full") return;

    document.documentElement.style.setProperty(
      CHAT_WIDTH_CSS_VARIABLE,
      `${width}px`,
    );
  }, [width]);

  return width === "full" ? "max-w-none" : PIXEL_CHAT_WIDTH_CLASS_NAME;
}
