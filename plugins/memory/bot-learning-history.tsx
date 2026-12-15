import { useEffect, useRef, useState, type ReactNode } from "react";
import { useRpc } from "@omnyo/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type {
  botMemoryContract,
  Confirmation,
  Destination,
  Fact,
  Intent,
  MemoryDraft,
  Learning,
  MemoryPage,
  Preview,
  Query,
  Receipt,
  Revision,
} from "./bot-memory-contract.js";

type Client = ReturnType<typeof useRpc<typeof botMemoryContract>>;

type Availability =
  | "ready"
  | "missing"
  | "disabled"
  | "unsupported"
  | "unavailable";

const holds = {
  missing: "Memory is not installed. Review setup to start saving.",
  disabled: "Memory is disabled. Re-enable it to review knowledge.",
  unsupported:
    "This version of Memory cannot show private knowledge. Check for an update.",
  unavailable:
    "The Memory store is unavailable. Check access and reopen the assignment.",
};

const control =
  "h-auto min-h-7 min-w-0 max-w-full whitespace-normal max-sm:min-h-11 pointer-coarse:min-h-11";

const tabs = ["Knowledge", "History"] as const;

type Tab = (typeof tabs)[number];

type Decision =
  | { kind: "idle" }
  | { kind: "preview"; review: Preview; intent: Intent; resolve: string[] }
  | { kind: "submitting" | "unknown"; request: Confirmation };

function Action({
  children,
  onClick,
  label,
  disabled = false,
  primary = false,
}: {
  children: ReactNode;
  onClick: () => void;
  label?: string;
  disabled?: boolean;
  primary?: boolean;
}) {
  return (
    <Button
      className={control}
      variant={primary ? "default" : "outline"}
      type="button"
      disabled={disabled}
      aria-label={label}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

export type LearningProps = {
  destination: Destination;
  client: Client;
  availability: Availability;
  initialFact?: string;
  canRemember?: boolean;
  initialReceipt?: Receipt;
  setup?: () => void;
  openSource?: (issuer: string, object: string, revision: string) => void;
  openRun?: (requestId: string) => void;
};

export function BotLearningHistory(props: LearningProps) {
  return (
    <Assignment key={JSON.stringify(props.destination.target)} {...props} />
  );
}

function content(f: Fact | null) {
  return f ? (
    <div className="space-y-1 whitespace-pre-wrap">
      <strong>
        {f.subject} · {f.property} {f.qualifier}
      </strong>
      <p>{f.value}</p>
      {f.conditions && <p>Applies when {f.conditions}</p>}
      {f.exception && <p>Except {f.exception}</p>}
      {f.details && <p>{f.details}</p>}
      {f.tags.length > 0 && <p>Tags · {f.tags.join(", ")}</p>}
      {f.links.map((link, index) => (
        <p key={index}>
          {link.relation} · {link.id} v{link.version}
        </p>
      ))}
    </div>
  ) : (
    <span>No active value</span>
  );
}

function editor(row?: Revision): MemoryDraft {
  const fact = row?.fact;

  return {
    subject: fact?.subject ?? "",
    property: fact?.property ?? "",
    kind: fact?.kind ?? "fact",
    summary: fact?.summary ?? "",
    value: fact?.value ?? "",
    conditions: fact?.conditions ?? "",
    exception: fact?.exception ?? "",
    reason: "",
    expected: row
      ? {
          id: row.id,
          version: row.version,
          deletionGeneration: row.deletionGeneration,
        }
      : null,
  };
}

function resumeDraft(learning: Learning): MemoryDraft {
  const { fact, expected } = learning.outputs[0]!;

  const { subject, property, kind, summary, value, conditions, exception } =
    fact;

  return {
    subject,
    property,
    kind,
    summary,
    value,
    conditions,
    exception,
    expected,
    reason: learning.reason,
  };
}

function canRestore(action: string) {
  return action === "forget" || action === "revert" || action === "reject";
}

function label(intent: Intent) {
  switch (intent.kind) {
    case "learn":
      return intent.outputs[0]?.expected ? "Save correction" : "Remember";
    case "forget":
      return "Forget";
    case "reject":
      return "Reject learning";
    case "restore":
      return "Restore";
    case "revert":
      return "Revert change";
    case "decide":
      return intent.accept ? "Accept proposal" : "Reject proposal";
  }
}

function Proposal({
  proposal: p,
  canEdit,
  busy,
  preview,
}: {
  proposal: MemoryPage["pending"][number];
  canEdit: boolean;
  busy: boolean;
  preview: (intent: Intent) => void;
}) {
  const { outputs } = p.learning;
  const [values, setValues] = useState(() => outputs.map((o) => o.fact.value));
  const [editing, setEditing] = useState(false);
  const fields = useRef<(HTMLTextAreaElement | null)[]>([]);
  const opener = useRef<HTMLElement | null>(null);
  const [error, setError] = useState("");
  const name = outputs[0]!.fact.subject;
  const intent = { kind: "decide", candidateId: p.id } as const;
  const edit = canEdit && p.mode === "reflection";
  useEffect(() => {
    if (editing) fields.current[0]?.focus();
    else opener.current?.focus();
  }, [editing]);

  function review() {
    const bad = values.findIndex((v) => !v.trim() || v.trim().length > 400);

    if (bad >= 0) {
      setError("Enter 1 to 400 characters.");
      fields.current[bad]?.focus();

      return;
    }

    preview({ ...intent, accept: true, edited: values.map((v) => v.trim()) });
  }

  return (
    <article
      className="space-y-2"
      onKeyDown={(event) => {
        if (event.key === "Escape" && editing && !busy) {
          event.stopPropagation();
          setEditing(false);
        }
      }}
    >
      <p>
        {p.mode} · {p.learning.operation} · {p.learning.reason}
      </p>
      {outputs.map(({ fact }, i) => (
        <div key={i}>
          {content(fact)}
          {fact.evidence.map((s, j) => (
            <p key={j}>
              Source · {s.issuer} · {s.object} · {s.revision}
            </p>
          ))}
          {editing && edit && (
            <label>
              Proposed value {i + 1}
              <Textarea
                ref={(el) => {
                  fields.current[i] = el;
                }}
                value={values[i]}
                disabled={busy}
                onChange={(event) => {
                  setValues(
                    values.map((old, j) =>
                      j === i ? event.target.value : old,
                    ),
                  );
                  setError("");
                }}
              />
            </label>
          )}
        </div>
      ))}
      {editing && edit ? (
        <>
          {error && <p role="alert">{error}</p>}
          <Action disabled={busy} onClick={review}>
            Review edits
          </Action>
          <Action disabled={busy} onClick={() => setEditing(false)}>
            Cancel edit
          </Action>
        </>
      ) : (
        <>
          <Action
            disabled={busy}
            label={"Review " + name}
            onClick={() => preview({ ...intent, accept: true })}
          >
            Review
          </Action>
          {edit && (
            <Action
              disabled={busy}
              label={"Edit proposal for " + name}
              onClick={() => {
                opener.current = document.activeElement as HTMLElement;
                setEditing(true);
              }}
            >
              Edit
            </Action>
          )}
          <Action
            disabled={busy}
            label={"Reject " + name}
            onClick={() => preview({ ...intent, accept: false })}
          >
            Reject
          </Action>
        </>
      )}
    </article>
  );
}

function Assignment({
  destination,
  client,
  availability,
  initialReceipt,
  initialFact,
  canRemember = true,
  setup,
  openRun,
  openSource,
}: LearningProps) {
  const { target } = destination;
  const [tab, setTab] = useState<Tab>("Knowledge");
  const [query, setQuery] = useState<Query>({});
  const [page, setPage] = useState<MemoryPage>();
  const [detail, selectDetail] = useState<string | undefined>(initialFact);
  const [detailOffset, setDetailOffset] = useState(0);

  function setDetail(id?: string) {
    setDetailOffset(0);
    selectDetail(id);
  }

  const [draft, setDraft] = useState<MemoryDraft>();
  const [reviewId, setReviewId] = useState<string | null>(null);
  const [decision, setDecision] = useState<Decision>({ kind: "idle" });

  const [message, setMessage] = useState(() =>
    initialReceipt ? receiptMessage(initialReceipt) : "",
  );

  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const [receipt, setReceipt] = useState<Receipt | undefined>(initialReceipt);
  const heading = useRef<HTMLHeadingElement>(null);

  const opener = useRef<HTMLElement | null>(null);
  const lastEntry = useRef<string | null>(null);
  const sequence = useRef(0);

  useEffect(() => {
    const token = ++sequence.current;
    let live = true;
    setPage(undefined);
    setBusy(false);

    if (availability !== "ready") {
      setDecision((d) => (d.kind === "preview" ? { kind: "idle" } : d));

      return;
    }

    if (initialReceipt) return;

    const request =
      detail || tab === "History"
        ? client.call("botMemoryHistory", {
            target,
            query: detail ? { offset: detailOffset } : query,
            ...(detail && { factId: detail }),
          })
        : client.call("botMemoryList", { target, query });

    void request.then(
      (p) => {
        if (live && sequence.current === token) setPage(p);
      },
      () => {
        if (live && sequence.current === token)
          setMessage("Knowledge unavailable. Check access and refresh.");
      },
    );

    return () => {
      live = false;
    };
  }, [
    client,
    target,
    availability,
    tab,
    query,
    detail,
    detailOffset,
    reload,
    initialReceipt,
  ]);

  useEffect(() => {
    if (page && !detail && lastEntry.current) {
      const previous = [
        ...Array.from(
          heading.current?.parentElement?.querySelectorAll("button") ?? [],
        ),
      ].find(
        (b) =>
          b.getAttribute("aria-label") === "History for " + lastEntry.current,
      );

      (previous ?? heading.current)?.focus();
      lastEntry.current = null;
    }
  }, [page, detail]);

  function back() {
    if (decision.kind === "preview") {
      setDecision({ kind: "idle" });
      requestAnimationFrame(() =>
        (opener.current?.isConnected
          ? opener.current
          : heading.current
        )?.focus(),
      );
    } else if (draft) {
      setDraft(undefined);
      setReviewId(null);
      setReload((n) => n + 1);
    } else if (detail) {
      setDetail(undefined);
      heading.current?.focus();
    }
  }

  async function preview(intent?: Intent) {
    if (busy || decision.kind !== "idle" || (!intent && !canRemember)) return;
    const token = sequence.current;
    opener.current = document.activeElement as HTMLElement;
    setBusy(true);
    setMessage("");

    try {
      const change =
        intent ??
        (await client.call("botMemoryDraft", {
          target,
          draft: draft!,
          replace: reviewId,
        }));

      if (!intent && change.kind === "learn")
        setReviewId(change.outputs[0]!.fact.evidence[0]!.digest);

      const review = await client.call("botMemoryPreview", {
        target,
        intent: change,
      });

      if (sequence.current === token)
        setDecision({ kind: "preview", review, intent: change, resolve: [] });
    } catch {
      if (sequence.current === token)
        setMessage(
          "Review unavailable. Check the source, access and latest version before trying again.",
        );
    } finally {
      if (sequence.current === token) setBusy(false);
    }
  }

  async function discard(id: string) {
    setBusy(true);

    try {
      await client.call("botMemoryDiscardDraft", { target, id });
      setMessage("Draft discarded.");
    } catch {
      setMessage("Draft changed. Review the current draft.");
    } finally {
      setBusy(false);
      setReload((n) => n + 1);
    }
  }

  async function adjust(bytes: number) {
    if (!page || busy) return;
    setBusy(true);

    try {
      await client.call("botMemoryAllowance", {
        target,
        bytes,
        expected: page.budget.limit,
      });
      setMessage("Allowance updated.");
    } catch {
      setMessage(
        "Check the current allowance and reserved space before retrying.",
      );
    } finally {
      setBusy(false);
      setReload((n) => n + 1);
    }
  }

  function receiptMessage(r: Receipt) {
    const status =
      r.action === "save"
        ? "Learned"
        : r.action === "decline"
          ? "Proposal rejected"
          : "Knowledge updated";

    return status + r.heads.map((h) => " · v" + h.version).join("");
  }

  function finish(r: Receipt) {
    setDraft(undefined);
    setReviewId(null);
    setDecision({ kind: "idle" });
    setReceipt(r);
    setMessage(receiptMessage(r));
    setReload((n) => n + 1);
    heading.current?.focus();
  }

  async function confirm() {
    if (decision.kind !== "preview") return;

    const request = {
      target,
      operationKey: crypto.randomUUID(),
      intent: decision.intent,
      digest: decision.review.digest,
      resolve: decision.resolve,
    };

    setDecision({ kind: "submitting", request });

    try {
      const result = await client.call("botMemoryConfirm", request);

      finish(result);
    } catch {
      setDecision({ kind: "unknown", request });
      setMessage(
        "Save unconfirmed. Check the receipt before doing anything else.",
      );
    }
  }

  async function reconcile() {
    if (decision.kind !== "unknown") return;
    const token = sequence.current;
    setBusy(true);

    try {
      const r = await client.call("botMemoryReceipt", {
        target,
        operationKey: decision.request.operationKey,
      });

      if (sequence.current !== token) return;

      if (r) finish(r);
      else {
        setDecision({ kind: "idle" });
        setMessage(
          "No receipt found. Review the current versions and available space.",
        );
        setReload((n) => n + 1);
      }
    } catch {
      setMessage("Receipt unavailable. Check access and try again.");
    } finally {
      setBusy(false);
    }
  }

  const filter = (patch: Partial<Query>) =>
    setQuery((q) =>
      Object.fromEntries(
        Object.entries({ ...q, offset: 0, ...patch }).filter(
          ([, value]) => value !== undefined,
        ),
      ),
    );

  const offset = detail ? detailOffset : (query.offset ?? 0);

  const paginate = (offset: number) =>
    detail ? setDetailOffset(offset) : filter({ offset });

  const budget = page?.budget;
  const held = availability !== "ready";
  const blocked = busy || decision.kind !== "idle";

  return (
    <section
      aria-label="Private knowledge"
      className="@container space-y-3 text-sm [overflow-wrap:anywhere]"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();

        if (blocked && decision.kind !== "preview") return;

        if (
          decision.kind !== "preview" &&
          (event.target instanceof HTMLInputElement ||
            event.target instanceof HTMLTextAreaElement)
        )
          return;
        back();
      }}
    >
      <h3 ref={heading} tabIndex={-1} className="font-semibold">
        {destination.name} · {destination.project} · Private to you
      </h3>
      {held ? (
        <>
          <p role="status">
            {holds[availability]} No missed turns will be saved.
          </p>
          {setup && <Action onClick={setup}>Review Memory setup</Action>}
        </>
      ) : (
        <>
          <p role="status">
            {busy
              ? "Checking…"
              : decision.kind === "submitting"
                ? "Saving…"
                : message}
          </p>
          {decision.kind === "unknown" && (
            <Action onClick={reconcile} disabled={busy}>
              Check receipt
            </Action>
          )}
          {decision.kind === "preview" && (
            <ChangeReview
              decision={decision}
              setDecision={setDecision}
              back={back}
              confirm={confirm}
            />
          )}
          <div hidden={decision.kind !== "idle"}>
            {receipt && receipt.heads.length > 0 && (
              <Action
                onClick={() =>
                  preview({
                    kind: canRestore(receipt.action) ? "restore" : "revert",
                    changeId: receipt.changeId,
                  })
                }
              >
                {canRestore(receipt.action) ? "Restore" : "Undo"}
              </Action>
            )}
            {initialReceipt ? null : draft ? (
              <DraftEditor
                draft={draft}
                setDraft={setDraft}
                busy={busy || !canRemember}
                back={back}
                preview={preview}
              />
            ) : (
              <div className="space-y-3">
                {detail ? (
                  <Action onClick={back}>Back to {tab}</Action>
                ) : (
                  <>
                    <KnowledgeFilters
                      query={query}
                      filter={filter}
                      tab={tab}
                      setTab={setTab}
                    />
                    {!canRemember ? (
                      <p>Remember is unavailable. Check learning settings.</p>
                    ) : page?.reviewDraft ? (
                      <div className="flex flex-wrap gap-2">
                        <Action
                          disabled={blocked}
                          onClick={() => {
                            setDraft(resumeDraft(page.reviewDraft!.learning));
                            setReviewId(page.reviewDraft!.id);
                          }}
                        >
                          Continue draft
                        </Action>
                        <Action
                          disabled={blocked}
                          onClick={() => discard(page.reviewDraft!.id)}
                        >
                          Discard draft
                        </Action>
                      </div>
                    ) : (
                      <Action
                        disabled={blocked || !page}
                        onClick={() => setDraft(editor())}
                      >
                        Remember a fact
                      </Action>
                    )}
                  </>
                )}
                {!page && (
                  <Action onClick={() => setReload((n) => n + 1)}>
                    Refresh knowledge
                  </Action>
                )}
                {budget && (
                  <p>
                    {budget.used + budget.reserved >= budget.limit * 0.8
                      ? "Near capacity. Review the allowance. "
                      : ""}
                    {budget.used} bytes used · {budget.reserved} reserved for
                    undo · {budget.limit} allowed · Database{" "}
                    {budget.databaseBytes} bytes
                  </p>
                )}
                {budget?.installationLimit && !detail && (
                  <details>
                    <summary className={control}>Adjust allowance</summary>
                    <form
                      className="space-y-2"
                      onSubmit={(event) => {
                        event.preventDefault();
                        void adjust(
                          Number(
                            new FormData(event.currentTarget).get("allowance"),
                          ),
                        );
                      }}
                    >
                      <label>
                        Assignment allowance in bytes
                        <Input
                          key={budget.limit}
                          name="allowance"
                          type="number"
                          min={Math.max(1, budget.used + budget.reserved)}
                          required
                          max={budget.installationLimit}
                          defaultValue={budget.limit}
                        />
                      </label>
                      <Button disabled={busy} className={control} type="submit">
                        Update allowance
                      </Button>
                    </form>
                  </details>
                )}
                {page && !detail && <p>{page.pending.length} pending review</p>}
                {!detail &&
                  tab === "History" &&
                  page?.rejected.map((p) => (
                    <article key={p.id}>
                      <p>Rejected · {p.learning.reason}</p>
                      {p.learning.outputs.map((o) => (
                        <div key={o.fact.subject}>{content(o.fact)}</div>
                      ))}
                      <Action
                        label={
                          "Restore proposal for " +
                          p.learning.outputs[0]?.fact.subject
                        }
                        onClick={() =>
                          preview({ kind: "restore", changeId: p.decision })
                        }
                      >
                        Restore to review
                      </Action>
                    </article>
                  ))}
                {!detail &&
                  page?.pending.map((p) => (
                    <Proposal
                      key={p.id}
                      proposal={p}
                      preview={preview}
                      canEdit={canRemember}
                      busy={busy}
                    />
                  ))}
                {page && page.total === 0 && (
                  <p>
                    No eligible facts. Missing or restricted sources stay
                    hidden.
                  </p>
                )}
                {page?.items.map((r, i) => (
                  <RevisionRow
                    key={r.id + ":" + r.version}
                    r={r}
                    first={i === 0 && offset === 0}
                    detail={!!detail}
                    canRemember={canRemember}
                    openRun={openRun}
                    openSource={openSource}
                    preview={preview}
                    setDraft={setDraft}
                    setDetail={setDetail}
                    openDetail={(id, name) => {
                      lastEntry.current = name;
                      setDetail(id);
                      heading.current?.focus();
                    }}
                  />
                ))}
                {page && page.total > 20 && (
                  <div className="flex gap-2">
                    <Action
                      disabled={!offset}
                      onClick={() => paginate(offset - 20)}
                    >
                      Previous
                    </Action>
                    <Action
                      disabled={offset + 20 >= page.total}
                      onClick={() => paginate(offset + 20)}
                    >
                      Next
                    </Action>
                  </div>
                )}
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}

function ChangeReview({
  decision,
  setDecision,
  back,
  confirm,
}: {
  decision: Extract<Decision, { kind: "preview" }>;
  setDecision: (d: Decision) => void;
  back: () => void;
  confirm: () => void;
}) {
  const reviewTitle = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    reviewTitle.current?.focus();
  }, []);

  return (
    <section
      aria-label="Change review"
      className="space-y-3 rounded-xl border border-border p-3"
    >
      <h4 tabIndex={-1} ref={reviewTitle} className="font-semibold">
        {label(decision.intent)}?
      </h4>
      <p>{decision.review.reason}</p>
      {decision.intent.kind === "forget" && (
        <p>
          This removes the fact from recall and blocks the same source.
          Restricted undo history remains. Earlier chats and completed actions
          stay unchanged.
        </p>
      )}
      {(decision.intent.kind === "reject" ||
        (decision.intent.kind === "decide" && !decision.intent.accept)) && (
        <p>The same observation cannot be suggested again.</p>
      )}
      {decision.review.effects.map((e) => (
        <div key={e.id} className="space-y-2">
          <p>
            v{e.version} · {e.status} · {(e.now ?? e.after)?.subject}
          </p>
          <div className="grid gap-3 @min-[36rem]:grid-cols-3">
            <div>
              <strong>Before</strong>
              {content(e.before)}
            </div>
            <div>
              <strong>Now</strong>
              {content(e.now)}
            </div>
            <div>
              <strong>After</strong>
              {content(e.after)}
            </div>
          </div>
          {e.conflict && (
            <label className="flex min-h-11 items-center gap-2">
              <input
                type="checkbox"
                checked={decision.resolve.includes(e.id)}
                onChange={(event) =>
                  setDecision({
                    ...decision,
                    resolve: event.target.checked
                      ? [...decision.resolve, e.id]
                      : decision.resolve.filter((id) => id !== e.id),
                  })
                }
              />
              Replace the newer edit to {e.now?.subject} with the proposed
              version
            </label>
          )}
        </div>
      ))}
      <p>
        Unchanged ·{" "}
        {decision.review.unaffected.join(", ") || "No other current facts"}
      </p>
      <div className="flex flex-wrap gap-2">
        <Action onClick={back}>Cancel</Action>
        <Action
          primary
          onClick={confirm}
          disabled={decision.review.effects.some(
            (e) => e.conflict && !decision.resolve.includes(e.id),
          )}
        >
          {label(decision.intent)}
        </Action>
      </div>
    </section>
  );
}

function DraftEditor({
  draft,
  setDraft,
  busy,
  back,
  preview,
}: {
  draft: MemoryDraft;
  setDraft: (d: MemoryDraft) => void;
  busy: boolean;
  back: () => void;
  preview: () => void;
}) {
  const limits = {
    subject: 256,
    property: 256,
    summary: 400,
    value: 16000,
    conditions: 2000,
    exception: 2000,
    reason: 500,
  };

  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        void preview();
      }}
    >
      {(
        [
          "subject",
          "property",
          "summary",
          "value",
          "conditions",
          "exception",
          "reason",
        ] as const
      ).map((field) => {
        const Field = field === "value" ? Textarea : Input;

        return (
          <label className="block" key={field}>
            {field[0]!.toUpperCase() + field.slice(1)}
            <Field
              aria-label={field[0]!.toUpperCase() + field.slice(1)}
              className={control}
              required={!["conditions", "exception"].includes(field)}
              value={draft[field]}
              maxLength={limits[field]}
              readOnly={
                !!draft.expected && ["subject", "property"].includes(field)
              }
              onChange={(e) => setDraft({ ...draft, [field]: e.target.value })}
            />
          </label>
        );
      })}
      <p>
        Review keeps a private draft for up to 14 days. Only confirmed facts
        enter knowledge.
      </p>
      <div className="flex flex-wrap gap-2">
        <Action onClick={back} disabled={busy}>
          Close editor
        </Action>
        <Button type="submit" className={control} disabled={busy}>
          Review change
        </Button>
      </div>
    </form>
  );
}

function KnowledgeFilters({
  query,
  filter,
  tab,
  setTab,
}: {
  query: Query;
  filter: (patch: Partial<Query>) => void;
  tab: Tab;
  setTab: (t: Tab) => void;
}) {
  return (
    <>
      <div
        role="tablist"
        aria-label="Learning"
        className="flex flex-wrap gap-1"
      >
        {tabs.map((t) => (
          <Button
            role="tab"
            className={control}
            variant="ghost"
            key={t}
            aria-selected={tab === t}
            tabIndex={tab === t ? 0 : -1}
            onClick={() => {
              setTab(t);
              filter({ status: undefined });
            }}
            onKeyDown={(e) => {
              if (["ArrowLeft", "ArrowRight"].includes(e.key)) {
                e.preventDefault();

                const sibling =
                  e.currentTarget.nextElementSibling ??
                  e.currentTarget.previousElementSibling;

                if (sibling instanceof HTMLButtonElement) {
                  sibling.click();
                  sibling.focus();
                }
              }
            }}
          >
            {t}
          </Button>
        ))}
      </div>
      <div className="grid gap-2 @min-[30rem]:grid-cols-2">
        <Input
          placeholder="Search knowledge"
          className={control}
          aria-label="Subject or keyword"
          value={query.search ?? ""}
          onChange={(e) => filter({ search: e.target.value })}
        />
        <Input
          placeholder="Source"
          className={control}
          aria-label="Source"
          value={query.source ?? ""}
          onChange={(e) => filter({ source: e.target.value || undefined })}
        />
        <Input
          type="date"
          className={control}
          aria-label="Since"
          value={
            query.since ? new Date(query.since).toISOString().slice(0, 10) : ""
          }
          onChange={(e) =>
            filter({ since: e.target.valueAsNumber || undefined })
          }
        />
        <select
          className={control + " rounded-md border border-border bg-background"}
          aria-label="Learning mode"
          value={query.mode ?? ""}
          onChange={(e) =>
            filter({
              mode: (e.target.value as Query["mode"]) || undefined,
            })
          }
        >
          <option value="">All modes</option>
          {["explicit", "review", "automatic", "reflection"].map((m) => (
            <option key={m}>{m}</option>
          ))}
        </select>
        {tab === "History" && (
          <select
            className={
              control + " rounded-md border border-border bg-background"
            }
            aria-label="Status"
            value={query.status ?? ""}
            onChange={(e) =>
              filter({
                status: (e.target.value as Query["status"]) || undefined,
              })
            }
          >
            <option value="">All statuses</option>
            {["active", "withdrawn", "consumed", "forgotten"].map((m) => (
              <option key={m}>{m}</option>
            ))}
          </select>
        )}
      </div>
    </>
  );
}

function RevisionRow({
  r,
  first,
  canRemember,
  detail,
  openRun,
  openSource,
  preview,
  setDraft,
  setDetail,
  openDetail,
}: Pick<LearningProps, "openRun" | "openSource"> & {
  r: Revision;
  first: boolean;
  canRemember: boolean;
  detail: boolean;
  preview: (intent: Intent) => void;
  setDraft: (draft: MemoryDraft) => void;
  setDetail: (id: string) => void;
  openDetail: (id: string, name: string) => void;
}) {
  const f = r.fact;

  const name = f.subject + " · " + f.property + " v" + r.version;

  const restore = ["forget", "reject", "revert"].includes(r.action);

  return (
    <article
      className="space-y-2 border-t border-border py-2"
      key={r.id + ":" + r.version}
    >
      {!detail ? (
        <Action
          label={"History for " + name}
          onClick={() => {
            openDetail(r.id, name);
          }}
        >
          {name}
        </Action>
      ) : (
        <strong>{name}</strong>
      )}
      <p>
        {f.summary} · {r.status} · {r.mode}
      </p>
      {detail && (
        <>
          {content(f)}
          <p>
            {r.reason} · {r.actor} · {new Date(r.at).toLocaleString()}
          </p>
          <p>Observed {new Date(f.observedAt).toLocaleDateString()}</p>
          {r.previous && (
            <details>
              <summary className={control}>Before v{r.version}</summary>
              {content(r.previous)}
            </details>
          )}
          {f.evidence.map((e) => (
            <p key={e.issuer + e.object + e.revision}>
              {e.proof} · {e.issuer} · {e.object} · {e.revision}
              {openSource && e.issuer === "chat" && (
                <Action
                  label={"Open " + e.object}
                  onClick={() => openSource(e.issuer, e.object, e.revision)}
                >
                  Open source
                </Action>
              )}
            </p>
          ))}
          {f.links.map((l) => (
            <Action key={l.id + l.relation} onClick={() => setDetail(l.id)}>
              {l.relation} · {l.id} v{l.version}
            </Action>
          ))}
          {r.uses === null && (
            <p>Run history is unavailable for manual lookup.</p>
          )}
          {r.uses?.map((u) => (
            <p key={u.requestId + u.at}>
              {u.outcome === "used" ? "Used by" : "Provided to"} {u.requestId} ·{" "}
              {new Date(u.at).toLocaleString()}
              {openRun && (
                <Action
                  label={"Open run " + u.requestId}
                  onClick={() => openRun(u.turnId ?? u.requestId)}
                >
                  Open run
                </Action>
              )}
            </p>
          ))}
          <div className="flex flex-wrap gap-2">
            {canRemember && first && r.status === "active" && (
              <Action onClick={() => setDraft(editor(r))}>Edit</Action>
            )}
            {first && ["active", "consumed"].includes(r.status) && (
              <Action
                onClick={() =>
                  preview({
                    kind: "forget",
                    head: {
                      id: r.id,
                      version: r.version,
                      deletionGeneration: r.deletionGeneration,
                    },
                  })
                }
              >
                Forget
              </Action>
            )}
            {r.reversible && r.mode === "automatic" && (
              <Action
                label={"Reject " + name}
                onClick={() =>
                  preview({
                    kind: "reject",
                    changeId: r.changeId,
                  })
                }
              >
                Reject
              </Action>
            )}
            {r.reversible && (
              <Action
                label={(restore ? "Restore " : "Revert change ") + name}
                onClick={() =>
                  preview({
                    kind: restore ? "restore" : "revert",
                    changeId: r.changeId,
                  })
                }
              >
                {restore ? "Restore" : "Revert change"} · v{r.version}
              </Action>
            )}
          </div>
        </>
      )}
    </article>
  );
}
