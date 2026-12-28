import { useEffect, useRef } from "react";
import { experimental_useSidebarThreads } from "@omnyo/plugin-sdk/app";
import type { PluginContentScriptContext, PluginSidebarThread } from "@omnyo/plugin-sdk/app";
import type { CardIndexEntry } from "../contract";
import { useIndex } from "./data";
import { useInboxStates, type ServerView } from "./inbox-views";
import { serverStatus } from "./presentation";
import { hasOpenWork } from "./readiness";
import { readyLabel, statusLabels } from "./shared";
import { cleanOverviewText } from "./overview";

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

function subtitlesEqual(
  left: ReadonlyMap<string, string>,
  right: ReadonlyMap<string, string>,
): boolean {
  if (left.size !== right.size) return false;

  for (const [threadId, text] of left) {
    if (right.get(threadId) !== text) return false;
  }

  return true;
}

function sync() {
  if (setter === null) return;
  let changed = false;

  for (const threadId of applied.keys()) {
    if (!desired.has(threadId)) {
      setter(threadId, null);
      changed = true;
    }
  }

  for (const [threadId, text] of desired) {
    if (applied.get(threadId) !== text) {
      setter(threadId, { text });
      changed = true;
    }
  }

  if (changed) applied = new Map(desired);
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

export function finishedSubtitles(
  cards: readonly CardIndexEntry[],
  threads: readonly PluginSidebarThread[],
  views: ReadonlyMap<string, ServerView>,
): Map<string, string> {
  if (cards.length === 0) return new Map();
  const threadsById = new Map(threads.map((thread) => [thread.id, thread]));
  const subtitles = new Map<string, string>();

  for (const card of cards) {
    const view = views.get(card.threadId);

    if (view?.state !== "finished" && view?.state !== "member") continue;
    const thread = threadsById.get(card.threadId);

    if (hasOpenWork(thread) || thread?.isArchived) continue;

    const work = thread?.experimental_work;
    const status = serverStatus(view, work);

    if (status !== "finished" && status !== "open" && status !== "unassessed") continue;

    if (status === "finished" && work && work.primary.label !== "ready-to-archive") continue;
    const label = status === "finished" ? readyLabel : statusLabels[status];

    const reason = view.stale
      ? "Status stale"
      : cleanOverviewText(view.state === "member" ? work?.primary.reason.text : view.reason.text);

    const text = reason ? `${label} · ${reason}` : label;
    subtitles.set(card.threadId, text.length > 140 ? `${text.slice(0, 139)}…` : text);
  }

  return subtitles;
}

export function SubtitleSync() {
  const { cards } = useIndex();
  const { threads } = experimental_useSidebarThreads();
  const serverViews = useInboxStates();
  const lastPublishedRef = useRef<Map<string, string>>(new Map());

  useEffect(() => {
    const next = finishedSubtitles(cards ?? [], threads, serverViews);

    if (subtitlesEqual(lastPublishedRef.current, next)) return;
    lastPublishedRef.current = next;
    desired = next;
    sync();
  }, [cards, threads, serverViews]);

  useEffect(
    () => () => {
      lastPublishedRef.current = new Map();
      desired = new Map();
      sync();
    },
    [],
  );

  return null;
}
