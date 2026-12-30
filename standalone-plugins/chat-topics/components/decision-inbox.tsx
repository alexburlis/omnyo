import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ThreadChat,
  experimental_useAppNavigate,
  experimental_useScope,
  experimental_useSidebarThreads,
} from "@omnyo/plugin-sdk/app";
import { Icon } from "@omnyo/shared-ui/icon";
import {
  canArchiveRow,
  canShelveRow,
  canSnoozeRow,
  chooseOption,
  decisionCardContent,
  decisionKey,
  decisionTarget,
  deckEntries,
  EMPTY_DRAFT,
  exactQuestions,
  inboxOperation,
  questionCommand,
  questionKey,
  type Draft,
  type InboxOperation,
} from "../lib/decision-inbox.ts";
import {
  selectDecisionThread,
  setDecisionPane,
  useDecisionSelection,
} from "../lib/decision-selection.ts";
import { useGlanceCards } from "../lib/glance.ts";
import {
  archiveRequest,
  dateInputValue,
  pickedDate,
  proposalOf,
  waitChoices,
  waitRequest,
} from "../lib/inbox.ts";
import { useDecisionQuestions, useDecisionReview } from "../lib/use-decision-review.ts";
import { useInbox } from "../lib/use-inbox.ts";
import { DecisionField, ProposalActions, ProposalChecks } from "./decision-field.tsx";

export function DecisionInbox() {
  const inbox = useInbox();
  const { load } = inbox;
  const { status: threadsStatus, projects, threads } = experimental_useSidebarThreads();
  const { projectId } = experimental_useScope();
  const glance = useGlanceCards();
  const navigate = experimental_useAppNavigate();
  const selection = useDecisionSelection();

  const snapshot = load.status === "ready" ? load.snapshot : null;
  const stale = load.status === "ready" && load.failed;

  const unreadByThread = useMemo(
    () => new Map(threads.map((thread) => [thread.id, thread.isUnread])),
    [threads],
  );

  const filter = useMemo(() => ({ unreadByThread, projectId }), [unreadByThread, projectId]);

  const rows = useMemo(() => (snapshot ? deckEntries(snapshot, filter) : []), [snapshot, filter]);

  const waitingCount = useMemo(() => {
    if (!snapshot) return 0;

    return projectId
      ? snapshot.waiting.filter((entry) => entry.projectId === projectId).length
      : snapshot.waiting.length;
  }, [snapshot, projectId]);

  const names = useMemo(() => new Map(projects.map(({ id, name }) => [id, name])), [projects]);

  const [drafts, setDrafts] = useState<ReadonlyMap<string, Draft>>(new Map());
  const [editing, setEditing] = useState<ReadonlySet<string>>(new Set());
  const [snoozing, setSnoozing] = useState(false);
  const [customDate, setCustomDate] = useState(() => dateInputValue(Date.now() + 86_400_000));
  const [update, setUpdate] = useState<string>();

  const selectedIndex = selection.selectedId
    ? rows.findIndex((row) => row.entry.threadId === selection.selectedId)
    : -1;

  const index = selectedIndex !== -1 ? selectedIndex : rows.length > 0 ? 0 : -1;
  const row = index >= 0 ? rows[index] : undefined;
  const entry = row?.entry;
  const card = entry?.card ?? null;
  const target = entry ? decisionTarget(entry) : "";
  const asking = card?.kind === "question";
  const isUnread = entry ? unreadByThread.get(entry.threadId) === true : false;

  const prior = useRef<{ id: string; count: number; missing: boolean } | null>(null);
  const attentionAt = asking ? threads.find((t) => t.id === target)?.latestAttentionAt : null;
  const token = asking ? JSON.stringify([target, card?.questionIds ?? [], attentionAt]) : "";
  const questions = useDecisionQuestions(token);

  const items =
    entry && questions.data?.status === "ready"
      ? exactQuestions(entry, questions.data.questions)
      : [];

  const key =
    entry && !stale && questions.data?.status === "ready" ? decisionKey(entry, items) : null;

  const { step, setStep, confirm, undo, toast, dismissToast, receipt } = useDecisionReview(
    inbox,
    questions.refresh,
    key,
  );

  const busy = step.kind === "sending" || editing.size > 0;
  const outcome = step.kind === "outcome" ? step : receipt;
  const operation = row ? inboxOperation(row, { isUnread }) : null;
  const list = selection.pane === "queue";
  const deck = useRef<HTMLDivElement>(null);
  const start = useRef<{ x: number; y: number; id: number } | null>(null);
  const canMove = rows.length > (index === -1 ? 0 : 1);

  const open = (threadId: string) =>
    navigate.toThread(threadId, { experimental_userInitiated: true });

  useEffect(() => {
    if (
      selectedIndex === -1 &&
      rows[0] &&
      selection.pane === "card" &&
      outcome?.status !== "unknown"
    ) {
      selectDecisionThread(rows[0].entry.threadId);
    }
  }, [selectedIndex, rows, selection.pane, outcome?.status]);

  useEffect(() => {
    setSnoozing(false);
  }, [entry?.threadId]);

  useEffect(() => {
    if (!selection.selectedId || !snapshot || stale) return;
    const previous = prior.current;
    const matching = rows.find((item) => item.entry.threadId === selection.selectedId)?.entry;
    const count = matching?.card?.questionIds.length ?? 0;

    if (previous?.id === selection.selectedId && matching) {
      if (previous.missing) setUpdate("This chat is back in your Inbox.");
      else if (count > 0 && count < previous.count)
        setUpdate("Only the remaining questions are shown.");
    }

    prior.current = { id: selection.selectedId, count, missing: !matching };
  }, [selection.selectedId, snapshot, stale, rows]);

  function visit(threadId: string) {
    if (busy) return;

    setUpdate(undefined);
    setSnoozing(false);
    selectDecisionThread(threadId);
    setStep({ kind: "edit" });
    deck.current?.scrollTo(0, 0);
    deck.current?.focus({ preventScroll: true });
  }

  function move(delta: number) {
    if (!canMove || busy) return;

    const cursor = index === -1 ? (delta === 1 ? -1 : 0) : index;
    const next = rows[(cursor + rows.length + delta) % rows.length];

    if (next) visit(next.entry.threadId);
  }

  function runOperation(nextOperation: InboxOperation) {
    if (busy || !key || !row) return;

    setUpdate(undefined);
    setSnoozing(false);
    void confirm({ key, target, row, items, drafts, operation: nextOperation });
  }

  function submitQuestions() {
    if (busy || !key || !row) return;
    const command = questionCommand(items, drafts);

    if (!command) return;

    setUpdate(undefined);
    void confirm({ key, target, row, items, drafts, operation: null });
  }

  function handleUndo() {
    if (!toast?.undo || busy) return;
    const restoredId = toast.threadId;

    void undo(toast.undo, restoredId).then((ok) => {
      if (ok) selectDecisionThread(restoredId);
    });
  }

  function primaryButton(text: string, click: () => void, disabled = false) {
    return (
      <button
        type="button"
        className="ct-decision-primary"
        disabled={disabled || busy}
        onClick={(event) => {
          if (event.detail <= 1) click();
        }}
        onKeyDown={(event) => {
          if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault();
        }}
      >
        {text}
      </button>
    );
  }

  function content(): ReactNode {
    if (load.status === "loading" || threadsStatus === "loading") {
      return (
        <p className="ct-decision-status" role="status">
          Loading Inbox…
        </p>
      );
    }

    if (load.status === "error" || stale) {
      return (
        <div className="ct-decision-result">
          <h2 role="alert">{stale ? "This Inbox is out of date." : "Couldn’t load the Inbox."}</h2>
          {primaryButton("Refresh", inbox.refresh)}
        </div>
      );
    }

    if (list) {
      return (
        <div className="ct-decision-queue">
          {!rows.length && <p className="ct-decision-status">No chats to review.</p>}
          {rows.map(({ entry: item, section }) => {
            const itemContent = decisionCardContent(
              { section, entry: item },
              glance.cards.get(item.threadId) ?? null,
            );

            return (
              <button
                type="button"
                key={item.threadId}
                aria-current={item.threadId === entry?.threadId}
                onClick={() => visit(item.threadId)}
              >
                <span className="ct-decision-queue-main">
                  <span
                    className="ct-inbox-sidebar-dot"
                    data-tone={itemContent.badgeTone}
                    aria-hidden
                  />
                  <span className="ct-decision-queue-copy">
                    <span>{item.title}</span>
                    {itemContent.sidebarSubtitle && <small>{itemContent.sidebarSubtitle}</small>}
                  </span>
                </span>
                <small>{names.get(item.projectId) ?? item.projectId}</small>
              </button>
            );
          })}
        </div>
      );
    }

    if (step.kind === "sending") {
      return (
        <p className="ct-decision-status" role="status">
          Working…
        </p>
      );
    }

    if (outcome?.status === "unknown") {
      return (
        <div className="ct-decision-result">
          <h2 role="status">{outcome.message}</h2>
          {primaryButton("Check chat", () => open(outcome.target))}
        </div>
      );
    }

    if (!entry || !row) {
      return (
        <div className="ct-decision-empty">
          <span className="ct-decision-empty-icon" aria-hidden>
            <Icon name="Check" />
          </span>
          <h2 role="status">All caught up on chats</h2>
          <p>Read chats stay in Open.</p>
          {waitingCount > 0 && (
            <small>
              {waitingCount} {waitingCount === 1 ? "chat is" : "chats are"} waiting in the
              background.
            </small>
          )}
        </div>
      );
    }

    const command = questionCommand(items, drafts);
    const cardContent = decisionCardContent(row, glance.cards.get(entry.threadId) ?? null);
    const source = names.get(entry.projectId) ?? entry.projectId;
    const proposal = proposalOf(entry);

    const archiveIsPrimary =
      operation?.kind === "act" &&
      (operation.request.action === "archive" || operation.request.action === "archive-runs");

    const showArchive = !archiveIsPrimary && !proposal && canArchiveRow(row);
    const showSnooze = !proposal && card !== null && canSnoozeRow(row);
    const showShelve = row.section === "ready" && !proposal && canShelveRow(row);
    const hasPrimaryAction = items.length > 0 || operation !== null;

    const snoozeOptions = card
      ? waitChoices(card, Date.now()).filter((c) => c.step === "date")
      : [];

    return (
      <article
        className="ct-decision-card"
        data-section={row.section}
        data-tone={cardContent.badgeTone}
        data-stack={Math.min(rows.length, 3)}
      >
        <div className="ct-decision-meta">
          <span className="ct-decision-badge" data-tone={cardContent.badgeTone}>
            {cardContent.badgeLabel}
          </span>
          <button
            type="button"
            title={entry.title}
            aria-label={`View context for ${entry.title}`}
            onClick={() => setDecisionPane({ kind: "source", target })}
          >
            {source}
            <Icon name="ArrowUpRight" aria-hidden />
          </button>
        </div>
        {step.kind === "edit" && (update || step.notice) && (
          <p className="ct-decision-notice" role="status">
            {update ?? step.notice}
          </p>
        )}
        {asking && questions.data === null ? (
          <p className="ct-decision-status" role="status">
            Loading questions…
          </p>
        ) : (
          <>
            {proposal ? (
              <>
                {cardContent.eyebrow && (
                  <div className="ct-decision-eyebrow">{cardContent.eyebrow}</div>
                )}
                <h2>{cardContent.headline}</h2>
                {cardContent.detail && <p>{cardContent.detail}</p>}
                <ProposalChecks checks={proposal.checks} />
              </>
            ) : items.length > 0 ? (
              <>
                {cardContent.eyebrow && (
                  <div className="ct-decision-eyebrow">{cardContent.eyebrow}</div>
                )}
                {items.map((item) => {
                  const draftKey = questionKey(item);

                  return (
                    <DecisionField
                      key={draftKey}
                      item={item}
                      draft={drafts.get(draftKey) ?? EMPTY_DRAFT}
                      showShortcuts={items.length === 1}
                      busy={editing.has(draftKey)}
                      onSubmit={submitQuestions}
                      onBusyChange={(active) =>
                        setEditing((current) => {
                          if (current.has(draftKey) === active) return current;
                          const next = new Set(current);

                          if (active) next.add(draftKey);
                          else next.delete(draftKey);

                          return next;
                        })
                      }
                      onChange={(draft) =>
                        setDrafts((current) => new Map(current).set(draftKey, draft))
                      }
                    />
                  );
                })}
              </>
            ) : (
              <>
                {cardContent.eyebrow && (
                  <div className="ct-decision-eyebrow">{cardContent.eyebrow}</div>
                )}
                <h2>{cardContent.headline}</h2>
                {cardContent.detail && <p>{cardContent.detail}</p>}
                {asking && (
                  <p className="ct-decision-notice" role="status">
                    {questions.data?.status === "error"
                      ? "Couldn’t load the questions."
                      : "Check the current request in the chat."}
                  </p>
                )}
                {cardContent.codeDetail && (
                  <div className="ct-decision-code">{cardContent.codeDetail}</div>
                )}
                {cardContent.facts.length > 0 && (
                  <div className="ct-decision-facts">
                    {cardContent.facts.map((fact) => (
                      <div key={fact.label} className="ct-decision-fact" data-tone={fact.tone}>
                        <span className="ct-decision-fact-label">{fact.label}</span>
                        <span className="ct-decision-fact-value">{fact.value}</span>
                      </div>
                    ))}
                  </div>
                )}
                {cardContent.extraCauses.map((line) => (
                  <p key={line} className="ct-decision-extra">
                    {line}
                  </p>
                ))}
              </>
            )}
            {snoozing && card && (
              <div className="ct-decision-snooze" role="group" aria-label="Snooze until">
                {snoozeOptions.map((choice) => (
                  <button
                    key={choice.digit}
                    type="button"
                    disabled={busy || !key}
                    onClick={() =>
                      runOperation({
                        kind: "act",
                        label: choice.label,
                        request: waitRequest(entry, card, true, choice.until),
                      })
                    }
                  >
                    {choice.label}
                  </button>
                ))}
                <span className="ct-decision-snooze-custom">
                  <input
                    type="date"
                    aria-label="Snooze date"
                    value={customDate}
                    onChange={(event) => setCustomDate(event.currentTarget.value)}
                  />
                  <button
                    type="button"
                    disabled={busy || !key || pickedDate(customDate) === null}
                    onClick={() => {
                      const until = pickedDate(customDate);

                      if (until === null) return;
                      runOperation({
                        kind: "act",
                        label: "Snooze",
                        request: waitRequest(entry, card, true, until),
                      });
                    }}
                  >
                    Set
                  </button>
                </span>
                <button type="button" onClick={() => setSnoozing(false)}>
                  Cancel
                </button>
              </div>
            )}
            <div className="ct-decision-actions">
              <div className="ct-decision-actions-left">
                {showArchive && (
                  <button
                    type="button"
                    disabled={busy || !key}
                    onClick={() =>
                      runOperation({
                        kind: "act",
                        label: "Archive",
                        request: archiveRequest(entry, true, false),
                      })
                    }
                  >
                    Archive
                  </button>
                )}
                {showSnooze && (
                  <button
                    type="button"
                    disabled={busy || !key}
                    aria-expanded={snoozing}
                    onClick={() => setSnoozing((current) => !current)}
                  >
                    Snooze
                  </button>
                )}
                {showShelve && (
                  <button
                    type="button"
                    disabled={busy || !key}
                    onClick={() =>
                      runOperation({
                        kind: "act",
                        label: "Shelve",
                        request: { action: "shelf", threadId: entry.threadId, shelved: true },
                      })
                    }
                  >
                    Shelve
                  </button>
                )}
                {hasPrimaryAction && (
                  <button type="button" onClick={() => open(target)}>
                    Open chat
                  </button>
                )}
              </div>
              {proposal ? (
                <div className="ct-decision-proposal-actions">
                  <ProposalActions
                    disabled={!key || busy}
                    onDecide={(choice) =>
                      runOperation({
                        kind: "act",
                        label: proposal.label,
                        request: proposal[choice],
                      })
                    }
                  />
                </div>
              ) : items.length > 0 ? (
                primaryButton("Send answer", submitQuestions, !command || !key)
              ) : operation ? (
                primaryButton(operation.label, () => runOperation(operation), !key)
              ) : (
                primaryButton(row.section === "failed" ? "Review failure" : "Open chat", () =>
                  open(target),
                )
              )}
            </div>
          </>
        )}
      </article>
    );
  }

  if (selection.pane === "source" && selection.sourceTarget) {
    const threadId = selection.sourceTarget;

    return (
      <section className="ct-decision-source" aria-label="Decision context">
        <header>
          <button type="button" onClick={() => setDecisionPane("card")}>
            <Icon name="ChevronLeft" aria-hidden />
            Back to inbox
          </button>
          <button type="button" onClick={() => open(threadId)}>
            Open chat <Icon name="ArrowUpRight" aria-hidden />
          </button>
        </header>
        <ThreadChat threadId={threadId} variant="timeline" />
      </section>
    );
  }

  return (
    <div
      className="ct-decisions"
      ref={deck}
      tabIndex={0}
      role="region"
      aria-label="Inbox"
      onKeyDown={(event) => {
        if (event.altKey || event.metaKey || event.ctrlKey || event.repeat) return;

        if (event.key === "Escape") {
          if (snoozing) {
            setSnoozing(false);

            return;
          }

          if (list) {
            setDecisionPane("card");

            return;
          }
        }

        if (
          list ||
          (event.target instanceof HTMLElement &&
            event.target.closest("textarea,input,select,[contenteditable]"))
        ) {
          return;
        }

        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          event.preventDefault();
          move(event.key === "ArrowLeft" ? -1 : 1);

          return;
        }

        if (event.key.toLowerCase() === "z" && toast?.undo) {
          event.preventDefault();
          handleUndo();

          return;
        }

        if (/^[1-9]$/.test(event.key) && items.length === 1 && !items[0]!.question.multiSelect) {
          const item = items[0]!;
          const option = item.question.options[Number(event.key) - 1];

          if (option) {
            event.preventDefault();
            const draftKey = questionKey(item);
            setDrafts((current) =>
              new Map(current).set(
                draftKey,
                chooseOption(item, current.get(draftKey) ?? EMPTY_DRAFT, option.value),
              ),
            );
          }
        }
      }}
      onPointerDown={(event) => {
        if (
          list ||
          !event.isPrimary ||
          event.button !== 0 ||
          !(event.target instanceof HTMLElement) ||
          event.target.closest(
            "a,button,input,textarea,select,summary,pre,video,audio,[contenteditable]",
          )
        ) {
          return;
        }

        start.current = { x: event.clientX, y: event.clientY, id: event.pointerId };
      }}
      onPointerCancel={() => {
        start.current = null;
      }}
      onPointerUp={(event) => {
        const point = start.current;
        start.current = null;

        if (!point || point.id !== event.pointerId) return;
        const delta = event.clientX - point.x;

        if (Math.abs(delta) > 70 && Math.abs(delta) > Math.abs(event.clientY - point.y) * 2) {
          move(delta < 0 ? 1 : -1);
        }
      }}
    >
      <header>
        <h1>Inbox</h1>
        {snapshot && !stale && (
          <small>{rows.length === 0 ? "0 chats" : `${index + 1} of ${rows.length}`}</small>
        )}
        <button
          type="button"
          aria-expanded={list}
          disabled={busy || !snapshot || stale}
          onClick={() => setDecisionPane(list ? "card" : "queue")}
        >
          {list ? "Back" : "Queue"}
        </button>
        {entry && !list && !stale && outcome?.status !== "unknown" && canMove && (
          <>
            <button
              type="button"
              aria-label="Previous item"
              disabled={busy}
              onClick={() => move(-1)}
            >
              <Icon name="ChevronLeft" aria-hidden />
            </button>
            <button type="button" aria-label="Next item" disabled={busy} onClick={() => move(1)}>
              <Icon name="ChevronRight" aria-hidden />
            </button>
          </>
        )}
      </header>
      <div className="ct-decision-body">
        {content()}
        {toast && (
          <div className="ct-decision-toast" role="status">
            <span>{toast.message}</span>
            <div className="ct-decision-toast-actions">
              {toast.undo && (
                <button type="button" onClick={handleUndo}>
                  Undo
                </button>
              )}
              <button type="button" aria-label="Dismiss" onClick={dismissToast}>
                <Icon name="X" aria-hidden />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
