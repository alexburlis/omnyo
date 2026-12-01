import { useEffect } from "react";
import { experimental_useSidebarThreads } from "@omnyo/plugin-sdk/app";
import type { PluginContentScriptContext, PluginSidebarThread } from "@omnyo/plugin-sdk/app";
import type { CardIndexEntry } from "../contract";
import { useIndex } from "./data";
import { useInboxStates, type ServerView } from "./inbox-views";
import { cardPresentation } from "./presentation";

interface ThreadSubtitle {
  text: string;
}

type SubtitleSetter = (threadId: string, subtitle: ThreadSubtitle | null) => void;

interface SubtitleContext extends PluginContentScriptContext {
  readonly experimental_setThreadRowSubtitle?: SubtitleSetter;
}

let setter: SubtitleSetter | null = null;

let desired = new Map<string, string>();

let applied = new Map<string, string>();

function sync() {
  if (setter === null) return;

  for (const threadId of applied.keys()) {
    if (!desired.has(threadId)) setter(threadId, null);
  }

  for (const [threadId, text] of desired) {
    if (applied.get(threadId) !== text) setter(threadId, { text });
  }

  applied = new Map(desired);
}

export function mountSubtitles(context: SubtitleContext) {
  if (context.experimental_setThreadRowSubtitle === undefined) return;
  setter = context.experimental_setThreadRowSubtitle;
  applied = new Map();
  sync();

  return () => {
    setter = null;
    applied = new Map();
  };
}

/** Only Finished chats get a sidebar subtitle; Ready to archive and every other state stay one line. */
export function finishedSubtitles(
  cards: readonly CardIndexEntry[],
  threads: readonly PluginSidebarThread[],
  views: ReadonlyMap<string, ServerView>,
): Map<string, string> {
  const threadsById = new Map(threads.map((thread) => [thread.id, thread]));
  const subtitles = new Map<string, string>();

  for (const card of cards) {
    const view = views.get(card.threadId);

    if (view === undefined || view.state !== "finished" || view.archiveReady) continue;
    const { headline } = cardPresentation(card, threadsById.get(card.threadId), undefined, view);
    const text = `Finished: ${headline}`;
    subtitles.set(card.threadId, text.length > 140 ? `${text.slice(0, 139)}…` : text);
  }

  return subtitles;
}

export function SubtitleSync() {
  const { cards } = useIndex();
  const { threads } = experimental_useSidebarThreads();
  const serverViews = useInboxStates();

  useEffect(() => {
    desired = finishedSubtitles(cards ?? [], threads, serverViews);
    sync();
  }, [cards, threads, serverViews]);

  useEffect(
    () => () => {
      desired = new Map();
      sync();
    },
    [],
  );

  return null;
}
