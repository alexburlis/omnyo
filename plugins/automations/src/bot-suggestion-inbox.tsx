import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  experimental_useScope,
  experimental_useAppNavigate,
  experimental_useSidebarThreads,
  useSdk,
  useRpc,
  useRealtime,
  useRealtimeConnectionState,
} from "@omnyo/plugin-sdk/app";
import { SuggestionReview, control } from "./bot-suggestion-review.js";
import { Discovery } from "./discovery/panel.js";
import { Upkeep } from "./bot-upkeep-view.js";
import { Button } from "@/components/ui/button";
import type {
  Card,
  Handoff,
  Inbox,
  Choice,
  Selection,
  SuggestionRequest,
  WorkProof,
  suggestionContract,
} from "./bot-suggestion-contract.js";

export function parseWorkProof(value: unknown): WorkProof {
  if (
    !value ||
    typeof value !== "object" ||
    !("reference" in value) ||
    !("expiresAt" in value) ||
    typeof value.reference !== "string" ||
    !/^[a-f0-9]{64}$/u.test(value.reference) ||
    typeof value.expiresAt !== "number" ||
    !Number.isSafeInteger(value.expiresAt) ||
    value.expiresAt <= Date.now()
  )
    throw new Error("Refresh Work evidence.");

  return { reference: value.reference, expiresAt: value.expiresAt };
}

export interface InboxClient {
  choices(projectId: string): Promise<Choice[]>;
  open(
    target: Selection,
  ): Promise<{ request: SuggestionRequest; inbox: Inbox }>;
  act(
    request: SuggestionRequest,
    card: Card,
    command: "dismiss" | "review" | "publish",
  ): Promise<void | Handoff>;
}

const reviewLabel = "Review private investigation";

const date = (time: number) => new Date(time).toLocaleString();

function EvidenceRow({
  card,
  select,
}: {
  card: Omit<Card, "pin">;
  select?: (command: "dismiss" | "review" | "publish") => void;
}) {
  const name = card.title + " · " + card.change;

  return (
    <li className="flex flex-wrap items-start justify-between gap-2 border-b border-border py-3">
      <div className="min-w-0 flex-1 basis-64">
        <a
          className={
            control +
            " inline-flex items-center font-medium underline underline-offset-2"
          }
          href={card.link}
        >
          {card.title}
        </a>
        <p>{card.change}</p>
        <p className="text-xs">Observed {date(card.observedAt)}</p>
        <p className="text-xs">
          Usage {card.usage ?? "unknown"} · Quota {card.quota ?? "unknown"} ·
          Cost {card.cost ?? "unknown"}
        </p>
        {card.resetAt !== undefined && <p>Resets {date(card.resetAt)}</p>}
        {card.hold && <p>On hold · {card.hold}</p>}
      </div>
      {select && (
        <div className="flex min-w-0 flex-wrap gap-1">
          {card.action !== "open" && (
            <Button
              variant="outline"
              className={control}
              disabled={!!card.hold}
              aria-label={reviewLabel + " · " + name}
              onClick={() => select("review")}
            >
              {reviewLabel}
            </Button>
          )}
          {card.shareable && (
            <Button
              variant="outline"
              className={control}
              disabled={!!card.hold}
              aria-label={"Review sharing to Work · " + name}
              onClick={() => select("publish")}
            >
              Review sharing to Work
            </Button>
          )}
          <Button
            className={control}
            variant="ghost"
            aria-label={"Dismiss this change · " + name}
            onClick={() => select("dismiss")}
          >
            Dismiss this change
          </Button>
        </div>
      )}
    </li>
  );
}

type ReadState =
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "ready"; request: SuggestionRequest; inbox: Inbox };

export function SuggestionInbox({
  client,
  choice,
  epoch = 0,
}: {
  client: InboxClient;
  choice: Choice;
  epoch?: number;
}) {
  const [state, set] = useState<ReadState>({ kind: "loading" });

  const [review, showReview] = useState<{
    handoff: Handoff;
    card: Card;
    request: SuggestionRequest;
  } | null>(null);

  const reviewRef = useRef(review);
  const workIssued = useRef(false);
  const [checking, check] = useState(false);
  const [expanded, expand] = useState(false);
  const [status, announce] = useState("");
  const refreshButton = useRef<HTMLButtonElement>(null);
  const sequence = useRef(0);
  const { profileId, projectId, assignmentId, generation } = choice;

  const refresh = useCallback(
    (notice = "") => {
      const token = ++sequence.current;
      set({ kind: "loading" });
      announce("");
      void client.open({ profileId, projectId, assignmentId, generation }).then(
        ({ inbox, request }) => {
          if (token !== sequence.current) return;

          if (inbox.expiresAt <= Date.now()) {
            set({ kind: "error" });

            return;
          }

          set({ kind: "ready", inbox, request });
          announce(notice);
        },
        () => {
          if (token === sequence.current) set({ kind: "error" });
        },
      );
    },
    [client, profileId, projectId, assignmentId, generation],
  );

  const invalidate = useCallback(() => {
    sequence.current++;
  }, []);

  useLayoutEffect(() => {
    const current = reviewRef.current;

    if (current) {
      check(true);
      const token = ++sequence.current;

      const stale = () => {
        if (sequence.current !== token) return;
        check(false);
        reviewRef.current = null;
        showReview(null);
        refresh("The evidence changed. Review the current suggestions.");
      };

      void client
        .act(
          current.request,
          current.card,
          current.handoff.action === "publish" && !workIssued.current
            ? "publish"
            : "review",
        )
        .then((next) => {
          if (sequence.current !== token) return;

          if (!next || next.check.revision !== current.handoff.check.revision)
            stale();
          else check(false);
        }, stale);
    } else refresh();

    return invalidate;
  }, [client, refresh, invalidate, epoch]);

  useEffect(() => {
    if (state.kind !== "ready") return;

    const timeout = setTimeout(
      () => {
        sequence.current++;
        reviewRef.current = null;
        showReview(null);
        set({ kind: "error" });
      },
      Math.min(2147483647, Math.max(0, state.inbox.expiresAt - Date.now())),
    );

    return () => clearTimeout(timeout);
  }, [state]);

  async function act(card: Card, command: "review" | "dismiss" | "publish") {
    if (state.kind !== "ready") return;
    const token = ++sequence.current;
    refreshButton.current?.focus();
    set({ kind: "loading" });

    try {
      const openReview = await client.act(state.request, card, command);

      if (token !== sequence.current) return;

      if (openReview) {
        const next = { handoff: openReview, card, request: state.request };
        workIssued.current = false;
        reviewRef.current = next;
        showReview(next);
        set(state);

        return;
      }

      refresh(command === "dismiss" ? "Change dismissed for 30 days." : "");
    } catch {
      if (token === sequence.current) set({ kind: "error" });
    }
  }

  const inbox = state.kind === "ready" ? state.inbox : null;

  function close() {
    sequence.current++;

    reviewRef.current = null;
    showReview(null);
    check(false);
    refresh();
    requestAnimationFrame(() => refreshButton.current?.focus());
  }

  return (
    <section className="min-w-0 space-y-3 text-sm [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">
          {choice.name} · {choice.project} · Only you
        </h2>
        <Button
          variant="outline"
          className={control}
          hidden={!!review}
          ref={refreshButton}
          onClick={() => refresh()}
        >
          Refresh
        </Button>
      </div>
      {review && (
        <div hidden={checking}>
          <SuggestionReview
            {...review}
            close={close}
            onWorkIssued={() => {
              workIssued.current = true;
            }}
          />
        </div>
      )}
      {!review && (
        <p role="status">
          {state.kind === "error"
            ? "Evidence changed or expired. Refresh to check access."
            : status}
        </p>
      )}
      {state.kind === "loading" && <p>Checking sources…</p>}
      {inbox && !review && (
        <>
          {inbox.decisions.length > 0 && (
            <>
              <h3 className="font-medium">Your decisions</h3>
              <ul>
                {inbox.decisions.map((card) => (
                  <EvidenceRow key={card.key} card={card} />
                ))}
              </ul>
            </>
          )}
          <h3 className="font-medium">Private suggestions</h3>
          {inbox.suggestions.length === 0 ? (
            <p>No suggestions from the sources checked.</p>
          ) : (
            <ul>
              {inbox.suggestions.map((card) => (
                <EvidenceRow
                  key={card.pin.key}
                  card={card}
                  select={(command) => void act(card, command)}
                />
              ))}
            </ul>
          )}
          <details
            open={expanded}
            onToggle={(e) => expand(e.currentTarget.open)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && e.currentTarget.open) {
                e.stopPropagation();
                e.currentTarget.open = false;
                e.currentTarget.querySelector("summary")?.focus();
              }
            }}
          >
            <summary className={control + " cursor-pointer"}>
              How suggestions are ranked
            </summary>
            {inbox.ordering === "model" ? (
              <p>
                Weekly ranking ordered this list by urgency and impact.
                Decisions stay separate.
              </p>
            ) : (
              <p>
                Requests come first, then failed checks, unreviewed changes,
                stale Work and unconfirmed deployments. Newer changes come first
                within each group.
              </p>
            )}
            <p>
              Up to five shown · {inbox.omitted} more · {inbox.suppressed}{" "}
              dismissed, expired or accepted. Checking uses no model.
            </p>
          </details>
          {inbox.problems.length > 0 && (
            <aside>
              <h3 className="font-medium">Source coverage</h3>
              <p>
                Unavailable or incomplete · {inbox.problems.join(", ")}. Check
                access and refresh.
              </p>
            </aside>
          )}
        </>
      )}
    </section>
  );
}

function PickBot({
  projectId,
  epoch,
  client,
}: {
  projectId: string;
  epoch: number;
  client: InboxClient;
}) {
  const [choices, setChoices] = useState<Choice[] | null>(null);
  const [selection, choose] = useState("");
  const [failed, fail] = useState(false);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let active = true;
    void client.choices(projectId).then(
      (list) => {
        if (active) setChoices(list);
      },
      () => {
        if (active) fail(true);
      },
    );

    return () => {
      active = false;
    };
  }, [projectId, client, attempt]);

  if (failed)
    return (
      <p role="status">
        Verify your owner session and check bot access.{" "}
        <Button
          className={control}
          variant="outline"
          onClick={() => {
            fail(false);
            retry((n) => n + 1);
          }}
        >
          Retry
        </Button>
      </p>
    );

  if (!choices) return <p>Checking assignments…</p>;

  const choice =
    choices.find((c) => c.assignmentId === selection) ?? choices[0];

  if (!choice) return <p>No active bot assignments for this project.</p>;

  return (
    <>
      {choices.length > 1 && (
        <label>
          Bot{" "}
          <select
            value={choice.assignmentId}
            className={
              control + " rounded-md border border-border bg-background"
            }
            onChange={(event) => choose(event.target.value)}
          >
            {choices.map((c) => (
              <option key={c.assignmentId} value={c.assignmentId}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <Discovery
        key={"discovery:" + choice.assignmentId + ":" + choice.generation}
        choice={choice}
      />
      <Upkeep
        key={choice.assignmentId + ":" + choice.generation}
        choice={choice}
      />
      <SuggestionInbox
        key={choice.assignmentId}
        epoch={epoch}
        client={client}
        choice={choice}
      />
    </>
  );
}

function ChooseProject({
  selected,
  client,
  epoch,
  profiles,
}: {
  client: InboxClient;
  epoch: number;
  profiles: number;
  selected?: string;
}) {
  const { projects, status } = experimental_useSidebarThreads();
  const navigate = experimental_useAppNavigate();

  if (status !== "ready")
    return (
      <p role="status">
        {status === "loading"
          ? "Checking projects…"
          : "Project list unavailable. Reconnect and reopen suggestions."}
      </p>
    );
  const project = projects.find((p) => p.id === selected);

  return (
    <>
      <label className="mb-3 block text-sm">
        Omnyo project
        <select
          className={
            control +
            " block w-full rounded-md border border-border bg-background"
          }
          value={project?.id ?? ""}
          onChange={(event) =>
            navigate.toPluginPanel("automations", {
              subPath: event.target.value
                ? "suggestions/" + encodeURIComponent(event.target.value)
                : "suggestions",
            })
          }
        >
          <option value="">Select a project</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      {project && (
        <PickBot
          key={project.id + ":" + String(profiles)}
          projectId={project.id}
          client={client}
          epoch={epoch}
        />
      )}
    </>
  );
}

export function SuggestionsPanel({
  selectedProject,
}: {
  selectedProject?: string;
}) {
  const { projectId } = experimental_useScope();
  const rpc = useRpc<typeof suggestionContract>();
  const sdk = useSdk();
  const [profiles, reload] = useState(0);
  const connection = useRealtimeConnectionState();
  const [epoch, invalidate] = useState(0);
  const [visible, show] = useState(!document.hidden);
  useEffect(() => {
    const update = () => show(!document.hidden);
    document.addEventListener("visibilitychange", update);

    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  useRealtime("automations", () => reload((value) => value + 1));
  useRealtime("bot-suggestions-changed", () =>
    invalidate((value) => value + 1),
  );

  const client = useMemo<InboxClient>(
    () => ({
      choices: (id) => rpc.call("botSuggestionTargets", { projectId: id }),
      async open(target) {
        const work = await sdk.plugins
          .callRpc({
            pluginId: "tasks",
            method: "botEvidenceSlice",
            input: target,
            outputSchema: { parse: parseWorkProof },
          })
          .catch(() => null);

        const request = { target, work };

        return { request, inbox: await rpc.call("botSuggestions", request) };
      },
      async act(request, card, command) {
        const result = await rpc.call("botSuggestionAction", {
          ...request,
          pin: card.pin,
          command,
        });

        if (result.state === "review") return result;
      },
    }),
    [rpc, sdk],
  );

  if (!visible || connection !== "connected")
    return <p role="status">Reconnect to check suggestions.</p>;

  if (!projectId)
    return (
      <ChooseProject
        selected={selectedProject}
        client={client}
        profiles={profiles}
        epoch={epoch}
      />
    );

  return (
    <PickBot
      key={projectId + ":" + String(profiles)}
      epoch={epoch}
      projectId={projectId}
      client={client}
    />
  );
}
