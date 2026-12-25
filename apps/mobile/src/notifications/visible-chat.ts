import type { PushNotificationTarget } from "@/data/notifications";

let visible: { serverUrl: string; threadId: string } | undefined;

const listeners = new Set<
  (chat: { serverUrl: string; threadId: string }) => void
>();

export function subscribeVisibleChat(
  listener: (chat: { serverUrl: string; threadId: string }) => void,
): () => void {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

export function registerVisibleChat(serverUrl: string, path: string) {
  const threadId =
    /^\/(?:projects\/[^/]+\/)?threads\/([^/?#]+)\/?(?:[?#]|$)/u.exec(path)?.[1];

  if (!threadId) return;
  const chat = { serverUrl: serverUrl.replace(/\/+$/u, ""), threadId };
  visible = chat;

  for (const listener of listeners) listener(chat);

  return () => {
    if (visible === chat) visible = undefined;
  };
}

export function isVisibleChat(target: PushNotificationTarget) {
  return (
    visible?.threadId === target.threadId &&
    (target.serverUrl === null || visible.serverUrl === target.serverUrl)
  );
}
