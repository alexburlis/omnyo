import { useMemo, useRef, useState } from "react";
import {
  experimental_useScope,
  experimental_useSidebarThreads,
  type ExperimentalPluginNavPanelSidebarProps,
} from "@omnyo/plugin-sdk/app";
import { Icon } from "@omnyo/shared-ui/icon";
import {
  DECISION_SECTIONS,
  decisionCardContent,
  decisionGroups,
  deckEntries,
  type DecisionSection,
} from "../lib/decision-inbox.ts";
import { selectDecisionThread, useDecisionSelection } from "../lib/decision-selection.ts";
import { useGlanceCards } from "../lib/glance.ts";
import { archiveRequest, bulkArchive, waitingWhisper, type InboxEntry } from "../lib/inbox.ts";
import { useInbox } from "../lib/use-inbox.ts";
import { useOrderFreeze, usePinnedSectionedOrder } from "../lib/use-order-freeze.ts";

const SIDEBAR_SECTION_LABEL: Readonly<Record<DecisionSection, string>> = {
  need: "Needs you",
  failed: "Failed",
  finished: "Unread",
  ready: "Ready to archive",
};

interface SidebarQueueRow {
  readonly entry: InboxEntry;
  readonly section: DecisionSection;
}

const sidebarRowId = (row: SidebarQueueRow) => row.entry.threadId;

const sidebarRowSection = (row: SidebarQueueRow) => row.section;

export function InboxSidebar({ onNavigate }: ExperimentalPluginNavPanelSidebarProps) {
  const inbox = useInbox();
  const { load } = inbox;
  const { status: threadsStatus, projects, threads } = experimental_useSidebarThreads();
  const { projectId } = experimental_useScope();
  const glance = useGlanceCards();
  const selection = useDecisionSelection();
  const [archiving, setArchiving] = useState(false);
  const archiveBusy = useRef(false);
  const [navEl, setNavEl] = useState<HTMLElement | null>(null);
  const orderFreeze = useOrderFreeze(navEl);

  const snapshot = load.status === "ready" ? load.snapshot : null;
  const stale = load.status === "ready" && load.failed;

  const projectNames = useMemo(
    () => new Map(projects.map((project) => [project.id, project.name])),
    [projects],
  );

  const unreadByThread = useMemo(
    () => new Map(threads.map((thread) => [thread.id, thread.isUnread])),
    [threads],
  );

  const filter = useMemo(() => ({ unreadByThread, projectId }), [unreadByThread, projectId]);

  const groups = useMemo(
    () => (snapshot ? decisionGroups(snapshot, filter) : null),
    [snapshot, filter],
  );

  const liveQueueRows = useMemo<SidebarQueueRow[]>(() => {
    if (!groups) return [];
    const seen = new Set<string>();
    const result: SidebarQueueRow[] = [];

    for (const section of DECISION_SECTIONS) {
      for (const entry of groups[section]) {
        if (seen.has(entry.threadId)) continue;
        seen.add(entry.threadId);
        result.push({ entry, section });
      }
    }

    return result;
  }, [groups]);

  const pinnedQueueRows = usePinnedSectionedOrder(
    orderFreeze,
    liveQueueRows,
    sidebarRowId,
    sidebarRowSection,
  );

  const groupedEntries = useMemo(() => {
    const map: Record<DecisionSection, InboxEntry[]> = {
      need: [],
      failed: [],
      finished: [],
      ready: [],
    };

    for (const { item, section } of pinnedQueueRows) {
      map[section].push(item.entry);
    }

    return map;
  }, [pinnedQueueRows]);

  const rows = useMemo(() => (snapshot ? deckEntries(snapshot, filter) : []), [snapshot, filter]);

  const waitingEntries = useMemo(() => {
    if (!snapshot) return [];

    return projectId
      ? snapshot.waiting.filter((entry) => entry.projectId === projectId)
      : snapshot.waiting;
  }, [snapshot, projectId]);

  const activeId =
    selection.selectedId && rows.some((row) => row.entry.threadId === selection.selectedId)
      ? selection.selectedId
      : (rows[0]?.entry.threadId ?? null);

  async function archiveReady() {
    if (!groups || archiveBusy.current) return;
    const targets = bulkArchive(groupedEntries.ready, new Set());

    if (!targets.length) return;
    orderFreeze.flushForUserAction();
    archiveBusy.current = true;
    setArchiving(true);

    try {
      for (const entry of targets) {
        await inbox.act(archiveRequest(entry, true, false));
      }
    } finally {
      archiveBusy.current = false;
      setArchiving(false);
      inbox.refresh();
    }
  }

  if (load.status === "loading" || threadsStatus === "loading") {
    return (
      <div className="ct-inbox-sidebar">
        <p className="ct-inbox-sidebar-state" role="status">
          Loading Inbox…
        </p>
      </div>
    );
  }

  if (load.status === "error" || stale || !groups) {
    return (
      <div className="ct-inbox-sidebar">
        <p className="ct-inbox-sidebar-state" role="alert">
          {stale ? "Inbox is out of date." : "Couldn’t load Inbox."}
        </p>
        <button type="button" className="ct-inbox-sidebar-refresh" onClick={inbox.refresh}>
          Refresh
        </button>
      </div>
    );
  }

  const whisper =
    waitingEntries.length > 0 ? waitingWhisper(waitingEntries, Date.now()).text : null;

  const archivableReadyCount = bulkArchive(groupedEntries.ready, new Set()).length;

  return (
    <nav ref={setNavEl} className="ct-inbox-sidebar" aria-label="Inbox queue">
      {pinnedQueueRows.length === 0 ? (
        <div className="ct-inbox-sidebar-empty">
          <span className="ct-decision-empty-icon" aria-hidden>
            <Icon name="Check" />
          </span>
          <strong>No chats to review</strong>
        </div>
      ) : (
        <div className="ct-inbox-sidebar-sections">
          {DECISION_SECTIONS.map((section) => {
            const entries = groupedEntries[section];

            if (!entries.length) return null;

            return (
              <section key={section} className="ct-inbox-sidebar-group">
                <div className="ct-inbox-sidebar-heading">
                  <span>{SIDEBAR_SECTION_LABEL[section]}</span>
                  {section === "ready" && archivableReadyCount > 0 ? (
                    <button
                      type="button"
                      className="ct-inbox-sidebar-action"
                      disabled={archiving}
                      onClick={() => void archiveReady()}
                    >
                      {archiving ? "Archiving…" : "Archive all"}
                    </button>
                  ) : (
                    <span className="ct-inbox-sidebar-count">{entries.length}</span>
                  )}
                </div>
                <div className="ct-inbox-sidebar-list">
                  {entries.map((entry) => {
                    const content = decisionCardContent(
                      { section, entry },
                      glance.cards.get(entry.threadId) ?? null,
                    );

                    const projectName = projectId
                      ? null
                      : (projectNames.get(entry.projectId) ?? null);

                    const subtitle =
                      section === "ready"
                        ? null
                        : [content.sidebarSubtitle, projectName].filter(Boolean).join(" · ");

                    return (
                      <button
                        key={entry.threadId}
                        type="button"
                        className="ct-inbox-sidebar-row"
                        data-inbox-sidebar-thread={entry.threadId}
                        aria-current={entry.threadId === activeId ? "true" : undefined}
                        onClick={() => {
                          orderFreeze.noteClick(entry.threadId);
                          selectDecisionThread(entry.threadId);
                          onNavigate();
                        }}
                      >
                        <span
                          className="ct-inbox-sidebar-dot"
                          data-tone={content.badgeTone}
                          aria-hidden
                        />
                        <span className="ct-inbox-sidebar-copy">
                          <span className="ct-inbox-sidebar-title">{entry.title}</span>
                          {subtitle && <span className="ct-inbox-sidebar-sub">{subtitle}</span>}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
      )}
      {waitingEntries.length > 0 && (
        <div className="ct-inbox-sidebar-footer">
          <span>Waiting · {waitingEntries.length}</span>
          {whisper && <span>{whisper}</span>}
        </div>
      )}
    </nav>
  );
}
