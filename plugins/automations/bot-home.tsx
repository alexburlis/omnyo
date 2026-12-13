import { useEffect, useRef, useState } from "react";
import { useRpc, experimental_useAppNavigate } from "@omnyo/plugin-sdk/app";
import { BotKnowledgeLink } from "./src/bot-knowledge-link.js";
import { Button } from "@/components/ui/button";
import type {
  botHomeContract,
  HomeDraft,
  HomeInspection,
  HomeSelection,
  HomeTarget,
} from "./src/bot-home-contract.js";

import { CREATE_AUTOMATION_PROMPT } from "./composer.js";
import { AskAboutReply } from "./src/private-selection.js";
import { BotEventRules } from "./src/bot-event-rule.js";
import { BotSchedulePanel } from "./src/bot-schedule-panel.js";

const tabs = ["Ask", "Activity", "Knowledge", "Files", "Access"] as const;

const action =
  "h-auto min-h-7 min-w-0 whitespace-normal max-sm:min-h-11 pointer-coarse:min-h-11";

const text = "whitespace-pre-wrap [overflow-wrap:anywhere]";

type Props = {
  target: HomeTarget;
  selection?: HomeSelection;
  sourceThreadId?: string;
};

export function BotHome(props: Props) {
  return (
    <PrivateHome
      key={JSON.stringify([
        props.target,
        props.selection,
        props.sourceThreadId,
      ])}
      {...props}
    />
  );
}

function AccessLink({
  profileId,
  target,
}: {
  profileId: string;
  target: HomeTarget;
}) {
  const nav = experimental_useAppNavigate();

  return (
    <Button
      className={action}
      variant="outline"
      onClick={() =>
        nav.toPluginPanel("automations", {
          subPath: [
            "profile",
            profileId,
            target.projectId,
            target.assignmentId,
            "access",
          ].join("/"),
        })
      }
    >
      Review assignment access
    </Button>
  );
}

function EvidenceLink({ threadId }: { threadId: string }) {
  const nav = experimental_useAppNavigate();

  return (
    <Button
      className={action}
      variant="link"
      onClick={() =>
        nav.toThread(threadId, { experimental_userInitiated: true })
      }
    >
      Open the original chat
    </Button>
  );
}

function PrivateHome({ target, selection, sourceThreadId }: Props) {
  const rpc = useRpc<typeof botHomeContract>();
  const navigate = experimental_useAppNavigate();
  const [data, setData] = useState<HomeInspection>();
  const [section, setSection] = useState<(typeof tabs)[number]>("Ask");
  const [question, setQuestion] = useState("");
  const [selected, setSelected] = useState(selection);
  const [excerpt, setExcerpt] = useState<string | null>(null);
  const [pending, setPending] = useState<HomeDraft>();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [transfer, setTransfer] = useState<string[]>([]);
  const editor = useRef<HTMLTextAreaElement>(null);
  const [invalid, setInvalid] = useState(false);
  const active = useRef(0);

  useEffect(() => {
    let alive = true;

    async function load() {
      const version = ++active.current;
      setBusy(true);

      try {
        const view = await rpc.call("bot_home_inspect", target);

        if (alive && version === active.current) {
          setData(view);
          setStatus("");
        }
      } catch {
        if (alive && version === active.current) {
          setData(undefined);
          setExcerpt(null);
          setStatus("Private conversation unavailable. Check your access.");
        }
      } finally {
        if (alive && version === active.current) setBusy(false);
      }
    }

    void load();

    function conceal() {
      ++active.current;
      setData(undefined);
      setExcerpt(null);
      setTransfer([]);
      setStatus("");
    }

    window.addEventListener("pagehide", conceal);
    window.addEventListener("pageshow", load);

    return () => {
      alive = false;
      window.removeEventListener("pagehide", conceal);
      window.removeEventListener("pageshow", load);
    };
  }, [rpc, target]);
  useEffect(() => {
    let alive = true;

    if (selected && data) {
      setExcerpt(null);
      void rpc.call("bot_home_preview", { target, selection: selected }).then(
        (result) => {
          if (alive) setExcerpt(result.excerpt);
        },
        () => {
          if (alive)
            setStatus(
              "Excerpt unavailable. Remove it to ask a fresh question.",
            );
        },
      );
    }

    return () => {
      alive = false;
    };
  }, [selected, rpc, target, data]);

  async function change(send: () => Promise<HomeInspection>, message: string) {
    if (busy) return;
    const version = ++active.current;
    setBusy(true);

    try {
      const next = await send();

      if (version !== active.current) return;
      setData(next);
      window.dispatchEvent(new Event("omnyo-private-ask"));
      setStatus(message);

      if (
        pending &&
        next.requests.some((r) => r.requestKey === pending.operationKey)
      ) {
        setPending(undefined);
        setQuestion("");
        setSelected(undefined);
        setExcerpt(null);
      }

      return next;
    } catch {
      if (version !== active.current) return;
      setExcerpt(null);
      setData(undefined);
      setStatus(
        "Could not confirm the change. Inspect the original request before continuing.",
      );
    } finally {
      if (version === active.current) setBusy(false);
    }
  }

  function refresh() {
    void change(() => rpc.call("bot_home_refresh", target), "Status updated.");
  }

  async function ask() {
    if (!data || busy) return;

    if (!question.trim()) {
      setInvalid(true);
      editor.current?.focus();

      return;
    }

    const draft = pending ?? {
      target,
      selection: selected ?? null,
      ...(sourceThreadId && { sourceThreadId }),
      roleRevision: data.roleRevision,
      question,
      operationKey: crypto.randomUUID(),
    };

    setPending(draft);

    const result = await change(
      () => rpc.call("bot_home_ask", draft),
      "Question recorded privately.",
    );

    if (result?.requests.some((r) => r.requestKey === draft.operationKey)) {
      setPending(undefined);
      setQuestion("");
      setExcerpt(null);
      setSelected(undefined);
    }

    editor.current?.focus();
  }

  const requests = data?.requests ?? [];
  const queued = requests.filter((r) => r.phase === "queued");

  const canClose =
    data?.homeId &&
    !data.obligations.length &&
    (!data.active || queued.length > 0) &&
    queued.every((r) => transfer.includes(r.id)) &&
    requests.every((r) =>
      [
        "completed",
        "failed",
        "cancelled",
        "stopped",
        "queued",
        "restricted",
      ].includes(r.phase),
    );

  return (
    <section
      className="flex min-w-0 flex-col gap-3 text-sm [overflow-wrap:anywhere]"
      aria-label="Private bot home"
    >
      <p role="status">{status}</p>
      {!data ? (
        busy ? (
          <p>Opening private conversation…</p>
        ) : (
          <Button onClick={refresh}>Inspect again</Button>
        )
      ) : (
        <>
          <header>
            <h2 className="text-base font-semibold">
              {data.name} · {data.project}
            </h2>
            <p>{data.role}</p>
            <p>
              Private to you · {data.route} · {data.usage}
            </p>
            <p>
              Each question starts a fresh session. Only your question and
              selected excerpt are sent from chat. You can ask to recall private
              knowledge.
            </p>
            {data.paused && <p>Paused. Review access before continuing.</p>}
            {data.hold && <p>{data.hold}</p>}
          </header>
          <div
            role="tablist"
            aria-label="Private conversation"
            className="flex flex-wrap gap-1"
          >
            {tabs.map((tab, i) => (
              <Button
                key={tab}
                role="tab"
                id={"home-" + tab}
                aria-selected={section === tab}
                aria-controls="home-section"
                tabIndex={section === tab ? 0 : -1}
                className={action}
                size="sm"
                variant={section === tab ? "secondary" : "ghost"}
                onClick={() => setSection(tab)}
                onKeyDown={(e) => {
                  if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
                  e.preventDefault();

                  const index =
                    (i + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) %
                    tabs.length;

                  setSection(tabs[index]);
                  e.currentTarget.parentElement
                    ?.querySelectorAll("button")
                    [index]?.focus();
                }}
              >
                {tab}
              </Button>
            ))}
          </div>
          <div
            role="tabpanel"
            className="grid min-w-0 gap-3"
            id="home-section"
            aria-labelledby={"home-" + section}
          >
            {section === "Ask" &&
              data.investigationCallbacks?.map((update, index) => (
                <article
                  key={update.head + update.check + index}
                  className="space-y-1 rounded-md border border-border p-3 text-xs [overflow-wrap:anywhere]"
                >
                  <h4>
                    {update.historical
                      ? "Historical result"
                      : "Private investigation"}{" "}
                    · {update.repo} #{update.prNumber}
                  </h4>
                  <a
                    className="underline"
                    href={update.url}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {update.check} · {update.head}
                  </a>
                  <p>{update.summary}</p>
                  <p>
                    Open the private checks for this pull request in Workspace
                    GitHub for details.
                  </p>
                </article>
              ))}
            {section === "Ask" && (
              <>
                {!requests.length && (
                  <p>Try asking which checks need attention.</p>
                )}
                {selected && (
                  <div>
                    <p>
                      Replies stay here. No answer is posted in the source chat.
                    </p>
                    {excerpt !== null && (
                      <blockquote className={text}>{excerpt}</blockquote>
                    )}
                    <Button
                      className={action}
                      variant="outline"
                      disabled={busy || !!pending}
                      onClick={() => {
                        setSelected(undefined);
                        setExcerpt(null);
                        setStatus("Excerpt removed.");
                        editor.current?.focus();
                      }}
                    >
                      Remove excerpt
                    </Button>
                  </div>
                )}
                <label className="grid gap-1">
                  Ask {data.name} privately
                  <textarea
                    ref={editor}
                    className="min-h-24 w-full rounded-md border bg-background p-2 text-foreground focus-visible:outline-2 focus-visible:outline-foreground"
                    maxLength={16384}
                    value={question}
                    readOnly={busy || !!pending}
                    aria-invalid={invalid}
                    aria-describedby={invalid ? "question-error" : undefined}
                    onChange={(e) => {
                      setQuestion(e.target.value);
                      setInvalid(false);
                    }}
                  />
                </label>
                {invalid && <p id="question-error">Enter a question.</p>}
                {pending && !busy && (
                  <p>Receipt missing. Retry uses the same request.</p>
                )}
                <Button
                  className={action}
                  disabled={
                    busy ||
                    !!data.hold ||
                    data.paused ||
                    (!!selected && excerpt === null)
                  }
                  onClick={ask}
                >
                  {pending ? "Retry original request" : "Ask privately"}
                </Button>
              </>
            )}
            {section === "Knowledge" && (
              <>
                <p>Role revision {data.roleRevision}</p>
                {data.skills?.length ? (
                  <p>Assigned skills · {data.skills.join(", ")}</p>
                ) : (
                  <p>No skills assigned.</p>
                )}
                <p>
                  Private Ask uses the role and selected text. Skill files and
                  memory stay out of this session.
                </p>
                <BotKnowledgeLink target={target} />
              </>
            )}
            {section === "Access" && (
              <>
                {data.profileId && (
                  <AccessLink profileId={data.profileId} target={target} />
                )}
                <p>{data.hold ?? "Access is checked for each request."}</p>
                <Button
                  variant="outline"
                  className={action}
                  disabled={busy || data.paused}
                  onClick={() =>
                    change(() => rpc.call("bot_home_pause", target), "Paused.")
                  }
                >
                  Pause assignment
                </Button>
              </>
            )}
            {section === "Files" && (
              <>
                {!requests.length && <p>No workspace allocated.</p>}
                {requests.map((r, i) => (
                  <details key={r.id}>
                    <summary className={action}>
                      Files for question {i + 1}
                    </summary>
                    <p>
                      {r.placement ?? r.reason ?? "No allocation confirmed."}
                    </p>
                    <p>{r.answer?.files}</p>
                    {r.checkpoint?.artifacts.map((file) => (
                      <p key={file.reference}>
                        {file.reference} · {file.owner} · {file.revision} ·{" "}
                        {file.length} bytes · {file.digest} · {file.retention}
                      </p>
                    ))}
                  </details>
                ))}
              </>
            )}
            {section === "Activity" && (
              <BotEventRules key={JSON.stringify(target)} target={target} />
            )}
            {(section === "Activity" || section === "Ask") && (
              <BotSchedulePanel
                scheduleOnly={() =>
                  navigate.toCompose({
                    initialPrompt: CREATE_AUTOMATION_PROMPT,
                    focusPrompt: true,
                  })
                }
                projectId={target.projectId}
                assignmentId={target.assignmentId}
                question={question}
                attachments={
                  selected
                    ? [
                        {
                          id: selected.threadId + "#msg=" + selected.messageId,
                          revision: selected.revision,
                          selection: {
                            start: selected.start,
                            end: selected.end,
                            digest: selected.digest,
                          },
                        },
                      ]
                    : []
                }
              />
            )}
            {(section === "Activity" || section === "Ask") &&
              data.scheduledReplies?.map((reply) => (
                <article key={reply.id} className="min-w-0 border-t pt-2">
                  <h3>
                    Scheduled reply ·{" "}
                    {new Date(reply.intended).toLocaleString()}
                  </h3>
                  <p className={text}>{reply.title}</p>
                  <p className={text}>{reply.result}</p>
                </article>
              ))}
            {(section === "Activity" || section === "Ask") &&
              requests.map((r, i) => (
                <article key={r.id} className="min-w-0 border-t pt-2">
                  <h3>
                    Question {i + 1} · {r.phase}
                    {r.position > 0 ? " · Queue position " + r.position : ""}
                  </h3>
                  <p className={text}>{r.question}</p>
                  {r.phase === "completed" && r.answer && (
                    <BotKnowledgeLink
                      target={target}
                      turnId={r.id}
                      question={i + 1}
                    />
                  )}
                  {r.checkpoint && (
                    <details>
                      <summary className={action}>
                        Last verified step for question {i + 1}
                      </summary>
                      <p>
                        {r.checkpoint.objective} · {r.checkpoint.revision}
                      </p>
                      <p>{r.checkpoint.result}</p>
                      <p>{r.checkpoint.openQuestion}</p>
                      <p>Next check · {r.checkpoint.nextCheck}</p>
                    </details>
                  )}
                  {r.excerpt && (
                    <blockquote className={text}>{r.excerpt}</blockquote>
                  )}
                  {r.evidenceThreadId && (
                    <EvidenceLink threadId={r.evidenceThreadId} />
                  )}
                  {r.reason && <p>{r.reason}</p>}
                  {r.answer && (
                    <div className={text}>
                      <p>{r.answer.outcome}</p>
                      {r.threadId && r.replySequence && (
                        <AskAboutReply
                          key={r.id}
                          sourceThreadId={r.threadId}
                          sourceSeqEnd={r.replySequence}
                          text={r.answer.outcome}
                        />
                      )}
                      <p>Uncertainty · {r.answer.uncertainty}</p>
                      {r.answer.evidence.map((link, index) => (
                        <p key={index}>
                          <a href={link.url} rel="noreferrer" target="_blank">
                            {link.label}
                          </a>
                        </p>
                      ))}
                      <p>Files · {r.answer.files}</p>
                      {r.answer.decision && (
                        <p>Next decision · {r.answer.decision}</p>
                      )}
                    </div>
                  )}
                  {r.phase === "queued" && (
                    <Button
                      className={action}
                      variant="outline"
                      disabled={busy}
                      onClick={() =>
                        change(
                          () =>
                            rpc.call("bot_home_cancel", {
                              target,
                              requestId: r.id,
                            }),
                          "Request cancelled.",
                        )
                      }
                    >
                      Cancel question {i + 1}
                    </Button>
                  )}
                  {r.phase === "failed" &&
                    r.question &&
                    !question &&
                    !pending && (
                      <Button
                        variant="outline"
                        className={action}
                        onClick={() => {
                          setQuestion(r.question ?? "");
                          setSection("Ask");
                          setSelected(undefined);
                          setExcerpt(null);
                          setStatus(
                            "Review your question without the previous excerpt.",
                          );
                        }}
                      >
                        Review question {i + 1} again
                      </Button>
                    )}
                </article>
              ))}
            {section === "Activity" && data.homeId && (
              <details>
                <summary className={action}>Close this conversation</summary>
                <p>
                  Resolve open replies and questions first. Only selected queued
                  requests can move. History stays private here.
                </p>
                {data.obligations.map((v, i) => (
                  <p key={i}>{v}</p>
                ))}
                {queued.map((r) => (
                  <label
                    key={r.id}
                    className="flex min-h-11 items-center gap-2"
                  >
                    <input
                      type="checkbox"
                      checked={transfer.includes(r.id)}
                      onChange={(e) =>
                        setTransfer(
                          e.target.checked
                            ? [...transfer, r.id]
                            : transfer.filter((id) => id !== r.id),
                        )
                      }
                    />
                    Move queued request {r.position}
                  </label>
                ))}
                <Button
                  className={action}
                  variant="outline"
                  disabled={busy || !canClose}
                  onClick={() =>
                    change(
                      () =>
                        rpc.call("bot_home_close", {
                          target,
                          homeId: data.homeId!,
                          transfer: queued.map((r) => r.id),
                        }),
                      "Conversation closed.",
                    )
                  }
                >
                  {queued.length
                    ? "Close and move selected requests"
                    : "Close private conversation"}
                </Button>
              </details>
            )}
          </div>
          <Button
            variant="ghost"
            className={action}
            disabled={busy}
            onClick={refresh}
          >
            Inspect current status
          </Button>
        </>
      )}
    </section>
  );
}
