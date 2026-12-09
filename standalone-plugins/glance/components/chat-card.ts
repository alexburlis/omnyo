import { useEffect, useRef, useState } from "react";
import {
  experimental_useSidebarThreads,
  experimental_useThreadWork,
  useRpc,
  type PluginSidebarThread,
} from "@omnyo/plugin-sdk/app";
import { useMinuteNow } from "@omnyo/shared-ui/hooks/use-minute-now";
import type { CardView, GlanceRpcContract } from "../contract";
import { useCard } from "./data";
import { cardPresentation, currentWorkPresentation, type CardPresentation } from "./presentation";
import { useInboxStates, type ServerView } from "./inbox-views";
import { useReadiness, type Readiness } from "./readiness";
import { formatAge } from "./summary";

export type WorkSummary = NonNullable<PluginSidebarThread["experimental_work"]>;

export function waitsForServerUpdate(work: WorkSummary | null): boolean {
  if (work?.primary.reason.code !== "external-wait") return false;
  const actor = work.waits[0]?.actor;

  return actor?.kind === "external" && actor.label === "Server update";
}

export type CardSource = ReturnType<typeof useCard>;

export interface LoadedCard {
  kind: "card";
  view: CardView;
  work: WorkSummary | null;
  thread: PluginSidebarThread | undefined;
  readiness: Readiness;
  presentation: CardPresentation;
  archive: PluginSidebarThread | null;
  changed: boolean;
  line: string;
  updating: boolean;
  age: string;
  freshness: string;
  stale: boolean;
}

export interface WorkCard {
  kind: "work";
  work: WorkSummary;
  thread: PluginSidebarThread | undefined;
  ready: boolean;
  presentation: CardPresentation;
  line: string;
  stale: boolean;
  updating: boolean;
}

export type ChatCard =
  | { kind: "hidden" }
  | WorkCard
  | { kind: "failed"; error: string }
  | LoadedCard;

const hidden: ChatCard = { kind: "hidden" };

function chatCard(
  source: CardSource,
  thread: PluginSidebarThread | undefined,
  work: WorkSummary | null,
  readiness: Readiness,
  now: number,
  serverView: ServerView | null,
): ChatCard {
  const { view, diff } = source;

  if (view === null) {
    if (source.loading) return hidden;

    if (source.error !== null) return { kind: "failed", error: source.error };

    if (work === null) return hidden;
    const presentation = currentWorkPresentation(work, serverView);

    return {
      kind: "work",
      work,
      thread,
      ready: readiness === "ready" && (serverView === null || serverView.archiveReady),
      presentation,
      line: presentation.headline,
      stale: serverView?.stale ?? false,
      updating: waitsForServerUpdate(work) && presentation.headline === work.primary.reason.text,
    };
  }

  if (thread === undefined && view.card.status === "needs-you" && view.staleSince !== null)
    return hidden;

  const presentation = cardPresentation(
    { ...view.card, stale: view.staleSince !== null },
    thread,
    work,
    serverView,
  );

  const age = formatAge(view.updatedAt, now);

  const complete =
    (serverView === null ? presentation.status === "done" : serverView.archiveReady) &&
    readiness === "ready" &&
    view.staleSince === null &&
    thread !== undefined &&
    !thread.isArchived;

  return {
    kind: "card",
    view,
    work,
    thread,
    readiness,
    presentation,
    archive: complete ? thread : null,
    changed:
      diff !== null &&
      diff.seenRevision !== null &&
      (diff.seenRevision < view.revision || diff.newReplies > 0 || diff.moreActivity),
    line:
      presentation.status === "done" && view.card.sidebarSummary !== undefined
        ? view.card.sidebarSummary
        : presentation.headline,
    updating: waitsForServerUpdate(work) && presentation.headline === work?.primary.reason.text,
    age,
    stale: serverView?.stale ?? false,
    freshness:
      view.staleSince === null
        ? `Card updated ${age}.`
        : `The chat continued after this card was updated ${age}.`,
  };
}

export function useChatCard(threadId: string) {
  const source = useCard(threadId);
  const { threads } = experimental_useSidebarThreads();
  const thread = threads.find((entry) => entry.id === threadId);
  const work = experimental_useThreadWork(threadId);
  const readiness = useReadiness(threadId);
  const now = useMinuteNow();
  const serverView = useInboxStates().get(threadId) ?? null;

  return { source, card: chatCard(source, thread, work, readiness, now, serverView) };
}

type MarkSeenState =
  | { kind: "idle"; threadId: string }
  | { kind: "waiting-visible"; threadId: string; revision: number; conversationSeq: number }
  | { kind: "scheduled"; threadId: string; revision: number; conversationSeq: number }
  | { kind: "sending"; threadId: string; revision: number; conversationSeq: number }
  | { kind: "failed"; threadId: string; revision: number; conversationSeq: number };

function isSameMarkSeenState(a: MarkSeenState, b: MarkSeenState): boolean {
  if (a.kind !== b.kind || a.threadId !== b.threadId) return false;

  if (a.kind === "idle" || b.kind === "idle") return true;

  return a.revision === b.revision && a.conversationSeq === b.conversationSeq;
}

export function useMarkSeen(threadId: string, source: CardSource, visible: boolean) {
  const rpc = useRpc<GlanceRpcContract>();
  const seen = useRef({ threadId, revision: 0, conversationSeq: 0 });
  const [state, setState] = useState<MarkSeenState>(() => ({ kind: "idle", threadId }));
  const { view, conversationSeq, current } = source;
  const viewRevision = view?.revision ?? null;

  if (seen.current.threadId !== threadId)
    seen.current = { threadId, revision: 0, conversationSeq: 0 };

  useEffect(() => {
    const setNext = (next: MarkSeenState) =>
      setState((previous) => (isSameMarkSeenState(previous, next) ? previous : next));

    setState((previous) =>
      previous.threadId === threadId ? previous : { kind: "idle", threadId },
    );

    if (
      !visible ||
      !current ||
      conversationSeq === null ||
      viewRevision === null ||
      (seen.current.revision >= viewRevision && seen.current.conversationSeq >= conversationSeq)
    )
      return;

    const revision = viewRevision;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let active = true;

    const schedule = () => {
      clearTimeout(timer);

      if (document.visibilityState !== "visible") {
        setNext({ kind: "waiting-visible", threadId, revision, conversationSeq });

        return;
      }

      setNext({ kind: "scheduled", threadId, revision, conversationSeq });

      timer = setTimeout(() => {
        if (!active) return;
        setNext({ kind: "sending", threadId, revision, conversationSeq });

        rpc.call("card.markSeen", { threadId, revision, conversationSeq }).then(
          () => {
            if (!active) return;
            seen.current = {
              threadId,
              revision: Math.max(seen.current.revision, revision),
              conversationSeq: Math.max(seen.current.conversationSeq, conversationSeq),
            };
            setNext({ kind: "idle", threadId });
          },
          () => {
            if (active) setNext({ kind: "failed", threadId, revision, conversationSeq });
          },
        );
      }, 2000);
    };

    schedule();
    document.addEventListener("visibilitychange", schedule);

    return () => {
      active = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", schedule);
    };
  }, [conversationSeq, current, rpc, threadId, viewRevision, visible]);

  return state.threadId === threadId && state.kind === "failed";
}
