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
import { archiveRequest, bulkArchive, waitingWhisper } from "../lib/inbox.ts";
import { useInbox } from "../lib/use-inbox.ts";

const SIDEBAR_SECTION_LABEL: Readonly<Record<DecisionSection, string>> = {
  need: "Needs you",
  failed: "Failed",
  finished: "Unread",
  ready: "Ready to archive",
};

export function InboxSidebar({ onNavigate }: ExperimentalPluginNavPanelSidebarProps) {
  const inbox = useInbox();
  const { load } = inbox;
  const { status: threadsStatus, projects, threads } = experimental_useSidebarThreads();
  const { projectId } = experimental_useScope();
  const glance = useGlanceCards();
  const selection = useDecisionSelection();
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const [archiving, setArchiving] = useState(false);
  const archiveBusy = useRef(false);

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
    const targets = bulkArchive(groups.ready, new Set());

    if (!targets.length) return;
    archiveBusy.current = true;
    setArchiving(true);

    setArchiveError(null);
    let archived = 0;

    try {
      for (const entry of targets) {
        const outcome = await inbox.act(archiveRequest(entry, true, false));

        if (outcome.kind === "done") archived++;
      }

      if (archived !== targets.length)
        setArchiveError(`Archived ${archived} of ${targets.length}. Check the remaining chats.`);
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

  if (load.status === "error" || threadsStatus === "error" || stale || !groups) {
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

  const archivableReadyCount = bulkArchive(groups.ready, new Set()).length;

  return (
    <nav className="ct-inbox-sidebar" aria-label="Inbox queue">
      {archiveError && (
        <p className="ct-inbox-sidebar-state" role="alert">
          {archiveError}
        </p>
      )}
      {rows.length === 0 ? (
        <div className="ct-inbox-sidebar-empty">
          <span className="ct-decision-empty-icon" aria-hidden>
            <Icon name="Check" />
          </span>
          <strong>No chats to review</strong>
        </div>
      ) : (
        <div className="ct-inbox-sidebar-sections">
          {DECISION_SECTIONS.map((section) => {
            const entries = rows.filter((row) => row.section === section).map((row) => row.entry);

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

                    const subtitle = projectName
                      ? `${content.sidebarSubtitle} · ${projectName}`
                      : content.sidebarSubtitle;

                    return (
                      <button
                        key={entry.threadId}
                        type="button"
                        className="ct-inbox-sidebar-row"
                        aria-current={entry.threadId === activeId ? "true" : undefined}
                        onClick={() => {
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
                          <span className="ct-inbox-sidebar-sub">{subtitle}</span>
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
