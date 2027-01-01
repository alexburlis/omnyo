import { atom } from "jotai";
import { getPendingChatSnapshot } from "@/lib/pending-chat-creations";
import { getRootComposeRoutePath } from "@/lib/route-paths";
import { paneContentForPathname } from "@/views/thread-detail/splitThreadNavigation";

export const NEW_CHAT_LAUNCHER_WIDTH_CLASS = "max-w-[748px]";

export const NEW_CHAT_LAUNCHER_PANEL_CLASS =
  "new-chat-glass rounded-[1.375rem] border-0 bg-(--material-raised) shadow-(--material-shadow-raised)";

export interface NewChatLauncherState {
  open: boolean;
  focusRequest: number;
}

export const newChatLauncherAtom = atom<NewChatLauncherState>({
  open: false,
  focusRequest: 0,
});

export function openNewChatLauncher(
  state: NewChatLauncherState,
): NewChatLauncherState {
  return { open: true, focusRequest: state.focusRequest + 1 };
}

export function closeNewChatLauncher(
  state: NewChatLauncherState,
): NewChatLauncherState {
  return { ...state, open: false };
}

export function isPendingChatResolution(from: string, to: string): boolean {
  const pending = paneContentForPathname(from);
  const resolved = paneContentForPathname(to);

  return (
    pending?.kind === "thread" &&
    resolved?.kind === "thread" &&
    getPendingChatSnapshot(pending.threadId)?.realThreadId === resolved.threadId
  );
}

export type NewChatEntry =
  | { kind: "focus-launcher" }
  | { kind: "open-launcher" }
  | { kind: "show-page" }
  | { kind: "ignore" };

export function resolveNewChatEntry({
  launcher,
  otherModalOpen,
  compact,
  pathname,
}: {
  launcher: NewChatLauncherState;
  otherModalOpen: boolean;
  compact: boolean;
  pathname: string;
}): NewChatEntry {
  if (launcher.open) return { kind: "focus-launcher" };

  // INVARIANT: Mobile dispatches New chat while the sidebar drawer is closing.
  if (otherModalOpen && !compact) return { kind: "ignore" };

  return pathname === getRootComposeRoutePath()
    ? { kind: "show-page" }
    : { kind: "open-launcher" };
}
