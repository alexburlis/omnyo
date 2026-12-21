import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ThreadChat,
  experimental_useAppNavigate,
  experimental_useSidebarThreads,
} from "@omnyo/plugin-sdk/app";
import { Icon } from "@omnyo/shared-ui/icon";
import {
  decisionKey,
  decisionTarget,
  deckEntries,
  EMPTY_DRAFT,
  exactQuestions,
  inboxOperation,
  questionCommand,
  questionKey,
  type Draft,
} from "../lib/decision-inbox.ts";
import { needsYouSubtitle, proposalOf } from "../lib/inbox.ts";
import { INBOX_SECTION_LABEL } from "../lib/inbox-order.ts";
import { useInbox } from "../lib/use-inbox.ts";
import { useDecisionQuestions, useDecisionReview } from "../lib/use-decision-review.ts";
import { DecisionField, ProposalActions, ProposalChecks } from "./decision-field.tsx";

type Pane = { kind: "card" } | { kind: "queue" } | { kind: "source"; target: string };

export function DecisionInbox() {
  const inbox = useInbox();
  const { load } = inbox;
  const { projects, threads } = experimental_useSidebarThreads();
  const navigate = experimental_useAppNavigate();
  const snapshot = load.status === "ready" ? load.snapshot : null;
  const stale = load.status === "ready" && load.failed;
  const rows = useMemo(() => (snapshot ? deckEntries(snapshot) : []), [snapshot]);
  const names = useMemo(() => new Map(projects.map(({ id, name }) => [id, name])), [projects]);
  const [selected, select] = useState<string>();
  const [pane, setPane] = useState<Pane>({ kind: "card" });
  const list = pane.kind === "queue";
  const [drafts, setDrafts] = useState<ReadonlyMap<string, Draft>>(new Map());
  const first = rows[0]?.entry.threadId;

  useEffect(() => {
    if (!selected && first) select(first);
  }, [selected, first]);

  const index = rows.findIndex((row) => row.entry.threadId === (selected ?? first));
  const row = rows[index];
  const entry = row?.entry;
  const card = entry?.card;
  const target = entry ? decisionTarget(entry) : "";
  const asking = card?.kind === "question";
  const prior = useRef<{ id: string; count: number; missing: boolean } | null>(null);
  const [update, setUpdate] = useState<string>();
  const attentionAt = asking ? threads.find((t) => t.id === target)?.latestAttentionAt : null;
  const token = asking ? JSON.stringify([target, card.questionIds, attentionAt]) : "";
  const questions = useDecisionQuestions(token);

  const items =
    entry && questions.data?.status === "ready"
      ? exactQuestions(entry, questions.data.questions)
      : [];

  const key =
    entry && !stale && questions.data?.status === "ready" ? decisionKey(entry, items) : null;

  const { step, setStep, confirm, receipt } = useDecisionReview(inbox, questions.refresh, key);
  const [editing, setEditing] = useState<ReadonlySet<string>>(new Set());
  const busy = step.kind === "sending" || editing.size > 0;
  const reviewing = step.kind === "review" && step.key === key;
  const outcome = step.kind === "outcome" ? step : receipt;
  const operation = row ? inboxOperation(row) : null;
  const deck = useRef<HTMLDivElement>(null);
  const start = useRef<{ x: number; y: number; id: number } | null>(null);
  const canMove = rows.length > (index === -1 ? 0 : 1);

  const open = (threadId: string) =>
    navigate.toThread(threadId, { experimental_userInitiated: true });

  useEffect(() => {
    if (!selected || !snapshot || stale) return;
    const previous = prior.current;
    const count = card?.questionIds.length ?? 0;

    if (previous?.id === selected && entry) {
      if (previous.missing) setUpdate("This chat is back in your Inbox.");
      else if (count > 0 && count < previous.count)
        setUpdate("Only the remaining questions are shown.");
    }

    prior.current = { id: selected, count, missing: !entry };
  }, [selected, snapshot, stale, entry, card]);

  function visit(threadId: string) {
    if (busy) return;

    setUpdate(undefined);
    select(threadId);
    setPane({ kind: "card" });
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

  function primary(text: string, click: () => void, disabled = false) {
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
    if (load.status === "loading") return <p role="status">Loading Inbox…</p>;

    if (load.status === "error" || stale)
      return (
        <>
          <p role="alert">{stale ? "This Inbox is out of date." : "Couldn’t load the Inbox."}</p>
          {primary("Refresh", inbox.refresh)}
        </>
      );

    if (list)
      return (
        <div className="ct-decision-queue">
          {!rows.length && <p>No pending decisions.</p>}
          {rows.map(({ entry: item, section }) => (
            <button
              type="button"
              key={item.threadId}
              aria-current={item.threadId === selected}
              onClick={() => visit(item.threadId)}
            >
              <span>
                {item.title}
                <small>{names.get(item.projectId) ?? item.projectId}</small>
              </span>
              <small>{INBOX_SECTION_LABEL[section]}</small>
            </button>
          ))}
        </div>
      );

    if (step.kind === "sending") return <p role="status">Confirming…</p>;

    if (outcome || !entry) {
      const changed = outcome && entry && key && outcome.key !== key;

      const message =
        outcome?.message ?? (selected ? "This chat left the Inbox." : "You’re all caught up.");

      return (
        <div className="ct-decision-result">
          <h2 role="status">{message}</h2>
          {outcome?.status === "unknown"
            ? primary("Check chat", () => open(outcome.target))
            : changed
              ? primary("Review update", () => visit(entry.threadId))
              : canMove
                ? primary("Next decision", () => move(1))
                : outcome
                  ? primary("Open chat", () => open(outcome.target))
                  : null}
        </div>
      );
    }

    const command = questionCommand(items, drafts);

    const reason =
      card?.failure?.reason ??
      entry.waiting?.reason ??
      needsYouSubtitle(entry) ??
      entry.reason.text;

    const title =
      card?.primary.kind === "resume"
        ? (card.primary.targetTitle ?? entry.title)
        : (card?.questionFrom ?? entry.title);

    const source = names.get(entry.projectId) ?? entry.projectId;

    const label = card?.textOnly
      ? "Reply"
      : card?.questionMode === "optional"
        ? "Optional input"
        : INBOX_SECTION_LABEL[row.section];

    const proposal = proposalOf(entry);

    function decide(choice: "approve" | "deny") {
      if (!key || !row || !proposal) return;
      void confirm({
        key,
        target,
        row,
        items,
        drafts,
        operation: { label: proposal.label, request: proposal[choice] },
      });
    }

    const handoff = !items.length && !operation;
    const ready = !!command || !!operation;

    function submit() {
      if (busy || !key || !ready || !row) return;

      if (!reviewing) {
        setUpdate(undefined);
        setStep({ kind: "review", key });
        deck.current?.scrollTo(0, 0);

        return;
      }

      void confirm({ key, target, row, items, drafts, operation });
    }

    return (
      <article
        className="ct-decision-card"
        data-section={row.section}
        data-stack={Math.min(rows.length, 3)}
      >
        <div className="ct-decision-meta">
          <span>{proposal ? "Approval" : reviewing ? "Review" : label}</span>
          <button
            type="button"
            title={title}
            aria-label={"View context for " + title}
            onClick={() => setPane({ kind: "source", target })}
          >
            {source}
            <Icon name="ArrowUpRight" aria-hidden />
          </button>
        </div>
        {step.kind === "edit" && (update || step.notice) && (
          <p role="status">{update ?? step.notice}</p>
        )}
        {asking && questions.data === null ? (
          <p role="status">Loading questions…</p>
        ) : (
          <>
            {proposal ? (
              <>
                <small>{title}</small>
                <h2>{proposal.label}</h2>
                <p>{proposal.explanation}</p>
                <ProposalChecks checks={proposal.checks} />
              </>
            ) : items.length > 0 ? (
              <>
                <small>{title}</small>
                {items.map((item) => {
                  if (reviewing && !command?.answers.some((answer) => answer.id === item.id))
                    return null;
                  const draftKey = questionKey(item);

                  return (
                    <DecisionField
                      key={draftKey}
                      item={item}
                      draft={drafts.get(draftKey) ?? EMPTY_DRAFT}
                      reviewing={reviewing}
                      busy={editing.has(draftKey)}
                      onSubmit={submit}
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
                <h2>{reviewing && operation ? operation.label + "?" : title}</h2>
                {reviewing && operation && <strong>{title}</strong>}
                {reason && reason !== title && <p>{reason}</p>}
                {asking && (
                  <p role="status">
                    {questions.data?.status === "error"
                      ? "Couldn’t load the questions."
                      : "Check the current request in the chat."}
                  </p>
                )}
                {card?.causes.map(
                  (cause) =>
                    cause.summary &&
                    cause.summary !== reason && <p key={cause.receiptId}>{cause.summary}</p>,
                )}
                {operation?.request.action === "resume" && (
                  <p>Continue the failed chat from its current state.</p>
                )}
              </>
            )}
            <div className="ct-decision-actions">
              {reviewing ? (
                <button type="button" onClick={() => setStep({ kind: "edit" })}>
                  {operation ? "Back" : "Edit"}
                </button>
              ) : canMove ? (
                <button type="button" onClick={() => move(1)}>
                  Later
                </button>
              ) : null}
              {proposal ? (
                <ProposalActions disabled={!key || busy} onDecide={decide} />
              ) : handoff ? (
                primary(row.section === "failed" ? "Review failure" : "Open chat", () =>
                  open(target),
                )
              ) : (
                primary(reviewing ? (operation?.label ?? "Send answer") : "Review", submit, !ready)
              )}
            </div>
          </>
        )}
      </article>
    );
  }

  if (pane.kind === "source") {
    const threadId = pane.target;

    return (
      <section className="ct-decision-source" aria-label="Decision context">
        <header>
          <button type="button" onClick={() => setPane({ kind: "card" })}>
            <Icon name="ChevronLeft" aria-hidden />
            Back to decision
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
      aria-label="Decision Inbox"
      onKeyDown={(event) => {
        if (event.altKey || event.metaKey || event.ctrlKey || event.repeat) return;

        if (event.key === "Escape" && list) {
          setPane({ kind: "card" });

          return;
        }

        if (
          list ||
          (event.target instanceof HTMLElement &&
            event.target.closest("textarea,input,select,[contenteditable]"))
        )
          return;

        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          event.preventDefault();
          move(event.key === "ArrowLeft" ? -1 : 1);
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
        )
          return;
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

        if (Math.abs(delta) > 70 && Math.abs(delta) > Math.abs(event.clientY - point.y) * 2)
          move(delta < 0 ? 1 : -1);
      }}
    >
      <header>
        <h1>Inbox</h1>
        {snapshot && !stale && <small>{rows.length} left</small>}
        <button
          type="button"
          aria-expanded={list}
          disabled={busy || !snapshot || stale}
          onClick={() => setPane(list ? { kind: "card" } : { kind: "queue" })}
        >
          {list ? "Back" : "Queue"}
        </button>
        {entry && !list && !stale && !outcome && canMove && (
          <>
            <button
              type="button"
              aria-label="Previous decision"
              disabled={busy}
              onClick={() => move(-1)}
            >
              <Icon name="ChevronLeft" aria-hidden />
            </button>
            <button
              type="button"
              aria-label="Next decision"
              disabled={busy}
              onClick={() => move(1)}
            >
              <Icon name="ChevronRight" aria-hidden />
            </button>
          </>
        )}
      </header>
      <div className="ct-decision-body">{content()}</div>
    </div>
  );
}
