import { atom, useAtomValue, useSetAtom } from "jotai";
import { createContext, useContext, useLayoutEffect } from "react";

const shownChatListsAtom = atom(0);

/** Whether the sidebar currently shows its chat list instead of being closed or showing another page. */
export const ChatListVisibleContext = createContext(false);

/**
 * Mount beside Omnyo's own chat list, inside its plugin slot, so a crash or a
 * load takes the mark away together with the list.
 */
export function ChatListShownMark() {
  const isVisible = useContext(ChatListVisibleContext);
  const setShownChatLists = useSetAtom(shownChatListsAtom);

  useLayoutEffect(() => {
    if (!isVisible) return;

    setShownChatLists((count) => count + 1);

    return () => setShownChatLists((count) => count - 1);
  }, [isVisible, setShownChatLists]);

  return null;
}

/** Whether a person can see Omnyo's own chat list, which heads its waiting chats with their number. */
export function useIsChatListShown(): boolean {
  return useAtomValue(shownChatListsAtom) > 0;
}
