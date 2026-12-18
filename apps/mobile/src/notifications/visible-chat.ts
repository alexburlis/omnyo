import type { PushNotificationTarget } from "@/data/notifications";

let visible: { serverUrl: string; threadId: string } | undefined;

export function registerVisibleChat(serverUrl: string, path: string) {
  const threadId =
    /^\/(?:projects\/[^/]+\/)?threads\/([^/?#]+)\/?(?:[?#]|$)/u.exec(path)?.[1];

  if (!threadId) return;
  const chat = { serverUrl: serverUrl.replace(/\/+$/u, ""), threadId };
  visible = chat;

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
