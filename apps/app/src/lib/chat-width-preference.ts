import { useAtomValue } from "jotai";
import { atomWithStorage } from "jotai/utils";
import { createLocalStorageEnumStorage } from "./browser-storage";

export const CHAT_WIDTH_OPTIONS = [
  {
    key: "standard",
    title: "Standard",
    description: "Up to 760 px",
    className: "max-w-[760px]",
  },
  {
    key: "wide",
    title: "Wide",
    description: "Up to 1,120 px",
    className: "max-w-[1120px]",
  },
  {
    key: "full",
    title: "Full width",
    description: "Fills the available chat pane",
    className: "max-w-none",
  },
] as const;

type ChatWidth = (typeof CHAT_WIDTH_OPTIONS)[number]["key"];

export const chatWidthPreferenceAtom = atomWithStorage<ChatWidth>(
  "omnyo.chat.width",
  "standard",
  createLocalStorageEnumStorage((value): value is ChatWidth =>
    CHAT_WIDTH_OPTIONS.some(({ key }) => key === value),
  ),
  { getOnInit: true },
);

export function getChatWidthOption(width: string) {
  return (
    CHAT_WIDTH_OPTIONS.find(({ key }) => key === width) ?? CHAT_WIDTH_OPTIONS[0]
  );
}

export function useChatWidthClassName() {
  return getChatWidthOption(useAtomValue(chatWidthPreferenceAtom)).className;
}
