import { botTarget } from "../contract-shared";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useRealtime, useRpc } from "@omnyo/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import type {
  botContract,
  BotGrant,
  BotView,
  BotEntry,
  BotFact,
  BotReview,
} from "../bot-contract";
import type { MessageSummary, TeamProfile } from "../contract-shared";

type Screen =
  | { kind: "list" }
  | { kind: "grant" }
  | { kind: "conversation"; id: string }
  | { kind: "withdraw"; id: string; reason: "declined" | "revoked" }
  | { kind: "review"; id: string };

const field =
  "w-full min-w-0 rounded-md border border-border bg-background px-2 py-1 text-sm focus-visible:outline-2 focus-visible:outline-foreground";

const actions = "flex flex-wrap gap-2";

const controls =
  "min-w-0 space-y-2 text-sm text-foreground [overflow-wrap:anywhere] [&_button]:h-auto [&_button]:min-h-7 [&_button]:whitespace-normal [&_label]:block [&_select]:min-h-7 pointer-coarse:[&_button]:min-h-11 pointer-coarse:[&_label]:min-h-11 pointer-coarse:[&_input]:min-h-11 pointer-coarse:[&_select]:min-h-11";

function key(g: BotGrant) {
  return { channelId: g.channelId, grantId: g.grantId, revision: g.revision };
}

export function botName(g: BotGrant, room: string) {
  return `@${g.profile.handle} · ${g.profile.project} · ${g.scope === "room" ? "Room · #" + room : "Personal"}`;
}

export function useRoomBots(channelId: string, userId: string | undefined) {
  const rpc = useRpc<typeof botContract>();

  const [snapshot, setSnapshot] = useState<{
    channelId: string;
    userId: string;
    data: BotView | null;
  }>();

  const [screen, setScreen] = useState<Screen | null>(null);
  const serial = useRef(0);

  const reload = useCallback(() => {
    if (!userId) return;
    const run = ++serial.current;
    void rpc.call("bots.list", { channelId }).then(
      (data) => {
        if (serial.current === run) setSnapshot({ channelId, userId, data });
      },
      () => {
        if (serial.current === run)
          setSnapshot({ channelId, userId, data: null });
      },
    );
  }, [channelId, rpc, userId]);

  useEffect(() => {
    reload();
  }, [reload]);
  useRealtime("bot-access", () => {
    if (userId) {
      setSnapshot(undefined);
      reload();
    }
  });

  const view =
    snapshot?.channelId === channelId && snapshot.userId === userId
      ? snapshot.data
      : undefined;

  useEffect(() => {
    if (!view?.available) return;

    const first = Math.min(
      view.reviewExpiresAt ?? Infinity,
      ...view.grants
        .filter((g) => g.state === "active")
        .map((g) => g.expiresAt),
      ...view.reviews.map((r) => r.expiresAt),
    );

    window.addEventListener("focus", reload);

    if (!Number.isFinite(first))
      return () => window.removeEventListener("focus", reload);

    const timeout = setTimeout(
      () => {
        setSnapshot(undefined);
        reload();
      },
      Math.min(2147483647, Math.max(0, first - Date.now())),
    );

    return () => {
      clearTimeout(timeout);
      window.removeEventListener("focus", reload);
    };
  }, [view, reload]);

  const mine =
    view?.grants.filter((g) => g.state === "active" && g.memberId === userId) ??
    [];

  return { view, mine, screen, setScreen, reload, userId, channelId };
}

type Bots = ReturnType<typeof useRoomBots>;

type Run = (effect: () => Promise<unknown>, done?: () => void) => void;

export function BotPanel({
  bots,
  profiles,
  messages,
  close,
}: {
  bots: Bots;
  profiles: readonly TeamProfile[];
  messages: readonly MessageSummary[];
  close: () => void;
}) {
  const { screen, view, setScreen, userId, reload } = bots;
  const rpc = useRpc<typeof botContract>();
  const heading = useRef<HTMLHeadingElement>(null);
  const [status, setStatus] = useState<"ready" | "busy" | "unknown">("ready");
  useLayoutEffect(() => {
    heading.current?.focus();
  }, [screen]);

  if (!screen) return null;

  const back = () => {
    setStatus("ready");

    if (screen.kind === "list") close();
    else setScreen({ kind: "list" });
  };

  const run: Run = (effect, done = back) => {
    if (status !== "ready") return;
    setStatus("busy");
    void effect().then(
      () => {
        setStatus("ready");
        done();
        reload();
      },
      () => {
        setStatus("unknown");
        reload();
      },
    );
  };

  const display = (id: string) =>
    profiles.find((p) => p.userId === id)?.displayName ?? id;

  const selected = view?.grants.find(
    (g) => g.grantId === ("id" in screen ? screen.id : ""),
  );

  const review =
    screen.kind === "review"
      ? view?.reviews.find((r) => r.reviewId === screen.id)
      : null;

  const title =
    screen.kind === "list"
      ? "Bot access"
      : screen.kind === "grant"
        ? "Grant bot access"
        : screen.kind === "review"
          ? "Review room reply"
          : screen.kind === "withdraw"
            ? screen.reason === "revoked"
              ? "Revoke access?"
              : "Decline access?"
            : "Private conversation";

  function content(data: BotView) {
    switch (screen!.kind) {
      case "list":
        return (
          <>
            {data.admin ? (
              <Button onClick={() => setScreen({ kind: "grant" })}>
                New grant
              </Button>
            ) : null}
            {data.handoffs?.map(({ id, phase }) => (
              <a
                key={id}
                href={
                  "/plugins/automations/automations/handoff/" +
                  encodeURIComponent(id)
                }
                className="block min-h-7 underline"
              >
                {phase === "review" && data.admin
                  ? "Review bot handoff"
                  : "Open bot handoff · " + phase}
              </a>
            ))}
            {data.reviews.map((r) => (
              <Button
                variant="outline"
                key={r.reviewId}
                onClick={() => setScreen({ kind: "review", id: r.reviewId })}
              >
                Review @{r.handle} reply for {display(r.memberId)} · #
                {r.roomName}
              </Button>
            ))}
            {data.grants.map((g) => {
              const name = botName(g, data.roomName);
              const mine = g.memberId === userId;
              const label = display(g.memberId) + " · " + name;

              return (
                <div
                  key={g.grantId}
                  className="space-y-1 border-t border-border pt-2"
                >
                  <strong>{label}</strong>
                  <p>
                    {g.operations.join(", ")} ·{" "}
                    {g.context === "selected"
                      ? "Selected excerpts"
                      : "Question only"}
                  </p>
                  <p>
                    Granted by {display(g.issuedBy)} · Expires{" "}
                    {new Date(g.expiresAt).toLocaleString()} · Last used{" "}
                    {g.lastUsedAt
                      ? new Date(g.lastUsedAt).toLocaleString()
                      : "Never"}
                  </p>
                  {g.state === "active" &&
                    g.slots?.map((slot) => (
                      <section
                        key={slot.requestId}
                        aria-label="Scheduled room question"
                        className="space-y-2 border-t border-border py-2"
                      >
                        <p>
                          {new Date(slot.runAt).toLocaleString()} ·{" "}
                          {slot.status}
                        </p>
                        <p className="whitespace-pre-wrap">{slot.question}</p>
                        {data.admin && slot.status === "pending" ? (
                          <>
                            <p>
                              One included turn for {display(g.memberId)}. Only
                              the question goes to the bot. The answer stays
                              private. Missed by over a minute? This question
                              will be skipped.
                            </p>
                            <div className={actions}>
                              <Button
                                disabled={slot.runAt <= Date.now()}
                                onClick={() =>
                                  run(() =>
                                    rpc.call("bots.reviewSlot", {
                                      ...key(g),
                                      slot,
                                      approve: true,
                                    }),
                                  )
                                }
                              >
                                Approve once
                              </Button>
                              <Button
                                variant="outline"
                                onClick={() =>
                                  run(() =>
                                    rpc.call("bots.reviewSlot", {
                                      ...key(g),
                                      slot,
                                      approve: false,
                                    }),
                                  )
                                }
                              >
                                Decline schedule
                              </Button>
                            </div>
                          </>
                        ) : null}
                      </section>
                    ))}
                  {g.state !== "active" ? (
                    <p>
                      {g.state === "unknown"
                        ? "Stop unconfirmed. Check the original host."
                        : g.state === "held"
                          ? "Access held. Check the assignment and host."
                          : g.state === "stopping"
                            ? "Stopping work"
                            : "Access ended"}
                    </p>
                  ) : null}
                  <div className={actions}>
                    {mine && g.state === "active" ? (
                      <>
                        <Button
                          variant="outline"
                          aria-label={"Open " + name}
                          onClick={() =>
                            setScreen({ kind: "conversation", id: g.grantId })
                          }
                        >
                          Open conversation
                        </Button>
                        <Button
                          variant="ghost"
                          aria-label={"Decline " + name}
                          onClick={() =>
                            setScreen({
                              kind: "withdraw",
                              id: g.grantId,
                              reason: "declined",
                            })
                          }
                        >
                          Decline
                        </Button>
                      </>
                    ) : null}
                    {data.admin &&
                    (g.state === "active" || g.state === "held") ? (
                      <Button
                        variant="ghost"
                        aria-label={"Revoke " + label}
                        onClick={() =>
                          setScreen({
                            kind: "withdraw",
                            id: g.grantId,
                            reason: "revoked",
                          })
                        }
                      >
                        Revoke
                      </Button>
                    ) : null}
                  </div>
                </div>
              );
            })}
            {!data.grants.length && !data.reviews.length ? (
              <p>No active bot grants.</p>
            ) : null}
          </>
        );
      case "grant":
        if (data.admin)
          return (
            <GrantForm
              view={data}
              channelId={bots.channelId}
              display={display}
              run={run}
            />
          );
        break;
      case "conversation":
        if (selected?.state === "active" && selected.memberId === userId)
          return (
            <Conversation
              key={selected.grantId}
              grant={selected}
              peers={data.grants.filter(
                (g) =>
                  g.memberId === selected.memberId &&
                  g.channelId === selected.channelId &&
                  g.scope === "room" &&
                  g.state === "active" &&
                  g.profile.profileId !== selected.profile.profileId &&
                  g.profile.project === selected.profile.project &&
                  g.operations.includes("handoff"),
              )}
              room={data.roomName}
              messages={messages}
              run={run}
            />
          );
        break;
      case "withdraw": {
        if (!selected || screen?.kind !== "withdraw") break;
        const reason = screen.reason;

        return (
          <>
            <strong>
              {display(selected.memberId)} · {botName(selected, data.roomName)}
            </strong>
            <p>
              New work and pending replies will be blocked. Running work will be
              asked to stop.
            </p>
            <Button
              onClick={() =>
                run(() =>
                  rpc.call("bots.withdraw", { ...key(selected), reason }),
                )
              }
            >
              {reason === "revoked" ? "Revoke access" : "Decline access"}
            </Button>
          </>
        );
      }

      case "review":
        if (review) return <RoomDecision review={review} run={run} />;
        break;
    }

    return <p>Your access or this review changed. Return to bot access.</p>;
  }

  return (
    <section
      className={controls + " max-h-[60dvh] overflow-y-auto p-3"}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();

          if (
            e.target instanceof HTMLTextAreaElement ||
            e.target instanceof HTMLInputElement ||
            e.target instanceof HTMLSelectElement
          ) {
            e.target.blur();

            return;
          }

          if (status !== "busy") back();
        }
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <h3 ref={heading} tabIndex={-1} className="font-semibold">
          {title}
        </h3>
        <Button variant="ghost" disabled={status === "busy"} onClick={back}>
          {screen.kind === "list" ? "Close" : "Back"}
        </Button>
      </div>
      <div role="status">
        {status === "busy"
          ? "Checking access…"
          : status === "unknown"
            ? "Outcome unconfirmed. Check bot access before trying again."
            : null}
      </div>
      <fieldset className="min-w-0 space-y-2" disabled={status !== "ready"}>
        {view?.available ? (
          content(view)
        ) : (
          <p>
            {view === undefined
              ? "Checking permissions…"
              : "Bot access unavailable."}
          </p>
        )}
      </fieldset>
    </section>
  );
}

function GrantForm({
  view,
  channelId,
  display,
  run,
}: {
  view: BotView;
  channelId: string;
  display: (id: string) => string;
  run: Run;
}) {
  const rpc = useRpc<typeof botContract>();
  const [assignment, setAssignment] = useState(view.profiles[0]?.assignmentId);
  const [member, setMember] = useState("");
  const [room, setRoom] = useState(false);
  const [share, setShare] = useState(false);
  const [handoff, setHandoff] = useState(false);
  const [schedule, setSchedule] = useState(false);
  const [memory, setMemory] = useState(false);
  const [selected, setSelected] = useState(false);
  const [ask, setAsk] = useState(true);
  const [expiry, setExpiry] = useState("");
  const picked = view.profiles.find((p) => p.assignmentId === assignment);
  const recipient = view.members.find((m) => m.id === member);
  const expiresAt = new Date(expiry).getTime();
  const valid = expiresAt > Date.now();
  const operations: BotGrant["operations"] = ["read"];

  if (ask) operations.push("ask");

  if (room && share) operations.push("share");

  if (room && schedule && ask) operations.push("schedule");

  if (memory) operations.push("memory");

  if (room && selected && ask && handoff) operations.push("handoff");

  if (!picked) return <p>No assignments available. Check the bot in Bots.</p>;

  return (
    <>
      <label>
        Bot and project
        <select
          className={field}
          value={assignment}
          onChange={(e) => setAssignment(e.target.value)}
        >
          {view.profiles.map((p) => (
            <option key={p.assignmentId} value={p.assignmentId}>
              @{p.handle} · {p.project}
            </option>
          ))}
        </select>
      </label>
      <label>
        Workspace member
        <select
          className={field}
          value={member}
          onChange={(e) => setMember(e.target.value)}
        >
          <option value="">Select a member</option>
          {view.members.map((m) => (
            <option key={m.id} value={m.id}>
              {display(m.id)} · {m.id}
            </option>
          ))}
        </select>
      </label>
      <label>
        Scope
        <select
          className={field}
          value={room ? "room" : "personal"}
          onChange={(e) => setRoom(e.target.value === "room")}
        >
          <option value="personal">Personal</option>
          <option value="room">Room · #{view.roomName}</option>
        </select>
      </label>
      <label>
        <input
          type="checkbox"
          checked={ask}
          onChange={(e) => setAsk(e.target.checked)}
        />{" "}
        Ask questions
      </label>
      <label>
        <input
          type="checkbox"
          checked={memory}
          onChange={(e) => setMemory(e.target.checked)}
        />{" "}
        Save private facts for this conversation. The member selects each fact
        before use.
      </label>
      {room ? (
        <>
          <label>
            <input
              type="checkbox"
              checked={selected}
              onChange={(e) => setSelected(e.target.checked)}
            />{" "}
            Include selected room excerpts
          </label>
          {selected && ask ? (
            <label>
              <input
                type="checkbox"
                checked={handoff}
                onChange={(e) => setHandoff(e.target.checked)}
              />{" "}
              Allow peer handoffs for selected text. The owner must approve each
              request.
            </label>
          ) : null}
          <label>
            <input
              type="checkbox"
              checked={share}
              onChange={(e) => setShare(e.target.checked)}
            />{" "}
            Share an excerpt for owner review
          </label>
          <label>
            <input
              type="checkbox"
              checked={schedule && ask}
              disabled={!ask}
              onChange={(e) => setSchedule(e.target.checked)}
            />{" "}
            Allow a separately reviewed room schedule
          </label>
        </>
      ) : null}
      <label>
        Expires (local time)
        <input
          className={field}
          type="datetime-local"
          value={expiry}
          onChange={(e) => setExpiry(e.target.value)}
        />
      </label>
      {expiry && !valid ? <p role="alert">Choose a future time.</p> : null}
      {recipient && room && !recipient.epoch ? (
        <p>Choose a current member of #{view.roomName}.</p>
      ) : null}
      <p>
        {recipient ? display(recipient.id) : "The member"} can read only their
        own results.{" "}
        {room
          ? "Questions are visible to the room."
          : "Questions stay private."}
      </p>
      <p>
        {picked.routeLabel} · {picked.usage}
      </p>
      <Button
        disabled={!recipient || !valid || (room && !recipient.epoch)}
        onClick={() => {
          if (!recipient || (room && (!recipient.epoch || !view.generation)))
            return;
          run(() =>
            rpc.call("bots.grant", {
              channelId,
              reviewId: crypto.randomUUID(),
              target: botTarget(picked),
              memberId: recipient.id,
              membershipGeneration: recipient.generation,
              room: room
                ? { epoch: recipient.epoch!, generation: view.generation! }
                : null,
              operations,
              context: room && selected ? "selected" : "question",
              expiresAt,
            }),
          );
        }}
      >
        Grant {room ? "room" : "personal"} access
      </Button>
    </>
  );
}

function RoomDecision({ review, run }: { review: BotReview; run: Run }) {
  const rpc = useRpc<typeof botContract>();

  return (
    <div className="grid gap-3 @lg:grid-cols-[1fr_auto]">
      <div className="min-w-0">
        <strong>
          Room · #{review.roomName} · @{review.handle} · {review.project}
        </strong>
        <p>The bot will post exactly this excerpt.</p>
        <p className="whitespace-pre-wrap">{review.excerpt}</p>
      </div>
      <div className={actions}>
        <Button
          onClick={() =>
            run(() => rpc.call("bots.decide", { ...review, decision: "post" }))
          }
        >
          Post to #{review.roomName}
        </Button>
        <Button
          variant="outline"
          onClick={() =>
            run(() =>
              rpc.call("bots.decide", { ...review, decision: "decline" }),
            )
          }
        >
          Decline reply
        </Button>
      </div>
    </div>
  );
}

type Draft =
  | { kind: "compose"; returnTo?: string }
  | {
      kind: "ask";
      runAt?: number;
      fact?: BotFact;
      handoff?: { targets: string[]; purpose: string; names: string[] };
      reviewId: string;
      body: string;
      excerpt: { messageId: string; text: string } | null;
    }
  | {
      kind: "share";
      requestId: string;
      answerRevision: string;
      excerpt: string;
    };

function Conversation({
  grant: g,
  peers,
  room,
  messages,
  run,
}: {
  grant: BotGrant;
  peers: BotGrant[];
  room: string;
  messages: readonly MessageSummary[];
  run: Run;
}) {
  const rpc = useRpc<typeof botContract>();
  const [history, setHistory] = useState<BotEntry[] | null>();
  const [question, setQuestion] = useState("");
  const [when, setWhen] = useState("");
  const [facts, setFacts] = useState<BotFact[] | null>();
  const [selectedFact, setSelectedFact] = useState<BotFact>();
  const [literal, setLiteral] = useState("");

  const [memoryReview, setMemoryReview] = useState<
    | { kind: "save"; literal: string; reviewedAt: number; reviewId: string }
    | {
        kind: "forget";
        head: { id: string; version: number; deletionGeneration: number };
        reviewId: string;
      }
  >();

  const memoryAllowed = g.operations.includes("memory");
  const runAt = when ? new Date(when).getTime() : undefined;
  const [targets, setTargets] = useState<string[]>([]);
  const [purpose, setPurpose] = useState("");

  const recipients = targets.map((id) =>
    peers.find((g) => g.profile.assignmentId === id),
  );

  const incomplete =
    targets.length > 0 &&
    (!purpose.trim() ||
      recipients.some((p) => !p) ||
      !g.operations.includes("handoff"));

  const [source, setSource] = useState("");
  const [excerpt, setExcerpt] = useState("");
  const [draft, setDraft] = useState<Draft>({ kind: "compose" });
  const [selections, setSelections] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState("");
  const [version, setVersion] = useState(0);
  const reviewTitle = useRef<HTMLHeadingElement>(null);
  const reviewTrigger = useRef<HTMLButtonElement>(null);
  const name = botName(g, room);
  const { channelId, grantId, revision } = g;
  useEffect(() => {
    let live = true;

    if (memoryAllowed)
      void rpc.call("bots.facts", { channelId, grantId, revision }).then(
        (items) => {
          if (live) setFacts(items);
        },
        () => {
          if (live) setFacts(null);
        },
      );
    void rpc.call("bots.history", { channelId, grantId, revision }).then(
      (entries) => {
        if (live) setHistory(entries);
      },
      () => {
        if (live) setHistory(null);
      },
    );

    return () => {
      live = false;
    };
  }, [rpc, channelId, grantId, revision, version, memoryAllowed]);
  useLayoutEffect(() => {
    if (draft.kind !== "compose") reviewTitle.current?.focus();
    else reviewTrigger.current?.focus();
  }, [draft]);

  const selected = messages.find(
    (m) => m.id === source && !m.deletedAt && !m.editedAt,
  );

  const cancel = () => {
    setDraft(
      draft.kind === "share"
        ? { kind: "compose", returnTo: draft.requestId }
        : { kind: "compose" },
    );
  };

  const refresh = () => {
    setSelectedFact(undefined);
    setMemoryReview(undefined);
    setFacts(undefined);
    setSelections({});
    setDraft({ kind: "compose" });
    setHistory(undefined);
    setVersion((n) => n + 1);
  };

  if (!history)
    return (
      <p>
        {history === null
          ? "Access unavailable. Check your grant."
          : "Checking private results…"}
      </p>
    );

  return (
    <section
      aria-label={name}
      className="space-y-2"
      onKeyDown={(e) => {
        if (e.key === "Escape" && draft.kind !== "compose") {
          e.preventDefault();
          e.stopPropagation();
          cancel();
        }
      }}
    >
      <strong>{name}</strong>
      <p>
        {g.profile.routeLabel} · {g.profile.usage}
      </p>
      {draft.kind === "compose" ? (
        <>
          <Button variant="outline" onClick={refresh}>
            Refresh private results
          </Button>
          {history.map(({ requestId, result, reply }, i) => (
            <article key={requestId} className="space-y-1">
              <h4>Private answer {history.length - i}</h4>
              {result.state === "answered" ? (
                <>
                  <p className="whitespace-pre-wrap">{result.text}</p>
                  {reply ? (
                    <p>
                      {reply === "pending"
                        ? "Awaiting owner review"
                        : reply === "posted"
                          ? "Posted to #" + room
                          : "Room reply declined"}
                    </p>
                  ) : g.scope === "room" && g.operations.includes("share") ? (
                    <ReleasePicker
                      answer={result.text}
                      excerpt={selections[requestId] ?? ""}
                      setExcerpt={(value) =>
                        setSelections((previous) => ({
                          ...previous,
                          [requestId]: value,
                        }))
                      }
                      trigger={
                        draft.returnTo === requestId ? reviewTrigger : undefined
                      }
                      label={"Answer " + (history.length - i) + " · " + name}
                      keep={() => setNotice("Answer kept private.")}
                      select={(excerpt) => {
                        setDraft({
                          kind: "share",
                          requestId,
                          answerRevision: result.revision,
                          excerpt,
                        });
                      }}
                    />
                  ) : null}
                </>
              ) : (
                <p>
                  {result.state === "unknown"
                    ? "Submission unconfirmed. Refresh to check the original request."
                    : result.state === "failed"
                      ? "Request failed. Check bot access."
                      : result.state === "queued"
                        ? "Queued"
                        : "Running"}
                </p>
              )}
            </article>
          ))}
          <p role="status">{notice}</p>
          {memoryAllowed ? (
            <details>
              <summary>Private facts for {name}</summary>
              <p>
                Only you can see these facts. Saving one never sends it to the
                room or starts a turn.
              </p>
              {!facts ? (
                <p>
                  {facts === null
                    ? "Memory unavailable. Check the installed plugin and your grant."
                    : "Checking facts…"}
                </p>
              ) : memoryReview ? (
                <div role="group" aria-label="Review private fact">
                  <p>
                    {memoryReview.kind === "save"
                      ? "Save this fact for " + name + "?"
                      : "Forget this private fact?"}
                  </p>
                  <p className="whitespace-pre-wrap">
                    {memoryReview.kind === "save"
                      ? memoryReview.literal
                      : facts.find((x) => x.id === memoryReview.head.id)
                          ?.summary}
                  </p>
                  <Button
                    onClick={() =>
                      run(
                        () =>
                          rpc.call("bots.facts", {
                            ...key(g),
                            change: memoryReview,
                          }),
                        () => {
                          setLiteral("");
                          refresh();
                        },
                      )
                    }
                  >
                    {memoryReview.kind === "save" ? "Save fact" : "Forget fact"}
                  </Button>
                  <Button
                    variant="ghost"
                    onClick={() => setMemoryReview(undefined)}
                  >
                    Cancel
                  </Button>
                </div>
              ) : (
                <>
                  {facts.map(({ summary, ...head }) => (
                    <p key={head.id}>
                      {summary}{" "}
                      <Button
                        variant="ghost"
                        onClick={() =>
                          setMemoryReview({
                            kind: "forget",
                            head,
                            reviewId: crypto.randomUUID(),
                          })
                        }
                      >
                        Review removal
                      </Button>
                    </p>
                  ))}
                  {facts.length < 10 ? (
                    <>
                      <label>
                        New private fact
                        <textarea
                          maxLength={400}
                          className={field}
                          value={literal}
                          onChange={(e) => setLiteral(e.target.value)}
                        />
                      </label>
                      <Button
                        variant="outline"
                        disabled={!literal.trim()}
                        onClick={() =>
                          setMemoryReview({
                            kind: "save",
                            literal: literal.trim(),
                            reviewedAt: Date.now(),
                            reviewId: crypto.randomUUID(),
                          })
                        }
                      >
                        Review fact
                      </Button>
                    </>
                  ) : (
                    <p>Forget a fact to make space.</p>
                  )}
                </>
              )}
            </details>
          ) : null}
          {g.operations.includes("ask") ? (
            <div className="space-y-2">
              <label>
                Question for {name}
                <textarea
                  maxLength={11800}
                  className={field}
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                />
              </label>
              {facts?.length && !when ? (
                <label>
                  Send one reviewed fact
                  <select
                    className={field}
                    value={selectedFact?.id ?? ""}
                    onChange={(e) =>
                      setSelectedFact(
                        facts.find((f) => f.id === e.target.value),
                      )
                    }
                  >
                    <option value="">No fact</option>
                    {facts.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.summary}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              {g.scope === "room" &&
              g.operations.includes("schedule") &&
              !source &&
              !selectedFact ? (
                <label>
                  Request a one-time schedule (local time)
                  <input
                    type="datetime-local"
                    className={field}
                    value={when}
                    onChange={(e) => setWhen(e.target.value)}
                  />
                  {when &&
                  (!runAt || runAt <= Date.now() || runAt >= g.expiresAt) ? (
                    <span role="alert">
                      Choose a future time before access expires.
                    </span>
                  ) : null}
                </label>
              ) : null}
              {g.scope === "room" && g.context === "selected" && !when ? (
                <>
                  <label>
                    Room source
                    <select
                      className={field}
                      value={source}
                      onChange={(e) => {
                        setSource(e.target.value);
                        setTargets([]);
                        setPurpose("");
                        setExcerpt("");
                      }}
                    >
                      <option value="">Question only</option>
                      {messages
                        .filter((m) => !m.deletedAt && !m.editedAt && m.body)
                        .map((m) => (
                          <option key={m.id} value={m.id}>
                            #{m.seq} · {m.body.slice(0, 60)}
                          </option>
                        ))}
                    </select>
                  </label>
                  {source ? (
                    <label>
                      Exact excerpt from the selected message
                      <textarea
                        maxLength={4000}
                        className={field}
                        value={excerpt}
                        onChange={(e) => setExcerpt(e.target.value)}
                      />
                      {!selected?.body.includes(excerpt) ? (
                        <span role="alert">
                          Choose text from the current source.
                        </span>
                      ) : null}
                    </label>
                  ) : null}
                </>
              ) : null}
              {source && g.operations.includes("handoff") && peers.length ? (
                <fieldset className="space-y-1">
                  <legend>Also ask up to three peers after owner review</legend>
                  {peers.map((p) => {
                    const id = p.profile.assignmentId;
                    const checked = targets.includes(id);

                    return (
                      <label key={p.grantId}>
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={!checked && targets.length === 3}
                          onChange={(e) =>
                            setTargets(
                              e.target.checked
                                ? [...targets, id]
                                : targets.filter((t) => t !== id),
                            )
                          }
                        />{" "}
                        @{p.profile.handle} · {p.profile.routeLabel}
                      </label>
                    );
                  })}
                  {targets.length ? (
                    <label>
                      Purpose for the peers
                      <input
                        className={field}
                        value={purpose}
                        maxLength={512}
                        onChange={(e) => setPurpose(e.target.value)}
                      />
                    </label>
                  ) : null}
                </fieldset>
              ) : null}
              {/@bot:/iu.test(question) ? (
                <p>Ask one bot per request.</p>
              ) : null}
              <Button
                ref={draft.returnTo ? undefined : reviewTrigger}
                disabled={
                  incomplete ||
                  !question.trim() ||
                  /@bot:/iu.test(question) ||
                  !!memoryReview ||
                  (!!when &&
                    (!runAt || runAt <= Date.now() || runAt >= g.expiresAt)) ||
                  (!!source &&
                    (!excerpt.trim() || !selected?.body.includes(excerpt)))
                }
                onClick={() => {
                  setDraft({
                    kind: "ask",
                    ...(runAt && { runAt }),
                    ...(selectedFact && { fact: selectedFact }),
                    reviewId: crypto.randomUUID(),
                    body: "@bot:" + g.profile.handle + " " + question,
                    ...(targets.length && {
                      handoff: {
                        targets,
                        purpose: purpose.trim(),
                        names: recipients.map((p) => "@" + p!.profile.handle),
                      },
                    }),
                    excerpt: source
                      ? { messageId: source, text: excerpt }
                      : null,
                  });
                }}
              >
                Review question
              </Button>
            </div>
          ) : null}
        </>
      ) : (
        <>
          <h4 ref={reviewTitle} tabIndex={-1}>
            {draft.kind === "ask"
              ? "Ask @" + g.profile.handle + "?"
              : "Share this excerpt for review?"}
          </h4>
          {draft.kind === "ask" ? (
            <>
              {g.scope === "room" ? (
                <>
                  <p>
                    Your question is visible to the room. Only you receive the
                    answer.
                  </p>
                  <p className="whitespace-pre-wrap">{draft.body}</p>
                </>
              ) : (
                <p>Only you can see this conversation.</p>
              )}
              {draft.runAt ? (
                <p>
                  The question posts now. An owner must approve one included
                  turn at {new Date(draft.runAt).toLocaleString()}. It will be
                  skipped if more than a minute late.
                </p>
              ) : null}
              <p>Bot receives</p>
              {draft.fact ? (
                <p className="whitespace-pre-wrap">
                  Private fact · {draft.fact.summary}
                </p>
              ) : null}
              <p className="whitespace-pre-wrap">{question}</p>
              {draft.excerpt ? (
                <p className="whitespace-pre-wrap">{draft.excerpt.text}</p>
              ) : null}
              {draft.handoff ? (
                <p>
                  The owner will see the purpose and excerpt above and can send
                  them to {draft.handoff.names.join(", ")}. Each peer uses one
                  included turn. Only you receive their replies. Purpose ·{" "}
                  {draft.handoff.purpose}
                </p>
              ) : null}
              <Button
                onClick={() =>
                  run(
                    () =>
                      rpc.call("bots.ask", {
                        ...key(g),
                        target: botTarget(g.profile),
                        body: draft.body,
                        ...(draft.runAt && { runAt: draft.runAt }),
                        ...(draft.fact && { fact: draft.fact }),
                        reviewId: draft.reviewId,
                        excerpt: draft.excerpt,
                        ...(draft.handoff && {
                          handoff: {
                            targets: draft.handoff.targets,
                            purpose: draft.handoff.purpose,
                          },
                        }),
                      }),
                    () => {
                      setTargets([]);
                      setPurpose("");
                      setQuestion("");
                      setSource("");
                      setExcerpt("");
                      setWhen("");
                      setNotice(
                        draft.runAt
                          ? "Schedule sent for review."
                          : draft.handoff
                            ? "Question submitted. Open Bot access to follow the handoff."
                            : "Question submitted.",
                      );
                      refresh();
                    },
                  )
                }
              >
                {g.scope === "room"
                  ? draft.runAt
                    ? "Post and request approval"
                    : "Post question to #" + room
                  : "Ask privately"}
              </Button>
            </>
          ) : (
            <>
              <p>
                The owner can approve this text for #{room}. Your other messages
                stay private.
              </p>
              <p className="whitespace-pre-wrap">{draft.excerpt}</p>
              <Button
                onClick={() =>
                  run(
                    () =>
                      rpc.call("bots.release", {
                        ...key(g),
                        requestId: draft.requestId,
                        answerRevision: draft.answerRevision,
                        excerpt: draft.excerpt,
                      }),
                    refresh,
                  )
                }
              >
                Share with owner
              </Button>
            </>
          )}
          <Button variant="outline" onClick={cancel}>
            Cancel
          </Button>
        </>
      )}
    </section>
  );
}

function ReleasePicker({
  answer,
  trigger,
  excerpt,
  setExcerpt,
  label,
  keep,
  select,
}: {
  answer: string;
  trigger?: React.Ref<HTMLButtonElement>;
  excerpt: string;
  setExcerpt: (value: string) => void;
  label: string;
  keep: () => void;
  select: (excerpt: string) => void;
}) {
  return (
    <>
      <label>
        Excerpt to share · {label}
        <textarea
          className={field}
          maxLength={12000}
          value={excerpt}
          onChange={(e) => setExcerpt(e.target.value)}
        />
        {!answer.includes(excerpt) ? (
          <span role="alert">Use the exact text of this answer.</span>
        ) : null}
      </label>
      <div className={actions}>
        <Button
          variant="outline"
          aria-label={"Keep private · " + label}
          onClick={() => {
            setExcerpt("");
            keep();
          }}
        >
          Keep private
        </Button>
        <Button
          variant="outline"
          ref={trigger}
          aria-label={"Review excerpt · " + label}
          disabled={!excerpt.trim() || !answer.includes(excerpt)}
          onClick={() => select(excerpt)}
        >
          Review excerpt
        </Button>
      </div>
    </>
  );
}
