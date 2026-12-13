import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useMemo,
  useState,
} from "react";
import {
  type PluginNavPanelProps,
  experimental_useScope,
  experimental_useSidebarThreads,
  useRpc,
  useRealtime,
  useRealtimeConnectionState,
} from "@omnyo/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { lunaCards, sourceKey } from "./luna-cards.js";
import { LunaRoutingPanel } from "./luna-routing-panel.js";
import type {
  lunaContract,
  LunaPolicy,
  LunaBrief,
  LunaSettings,
  LunaSource,
  LunaEvidence,
  LunaReview,
} from "./luna-contract.js";

const sourceNames = {
  jobs: "Job status",
  questions: "Open questions",
  work: "Work dependencies",
  github: "GitHub checks",
  room: "Team room links",
  canvas: "Canvas section links",
  excerpt: "Private message excerpt",
};

const target =
  "min-h-7 max-sm:min-h-11 pointer-coarse:min-h-11 whitespace-normal";

const field =
  "rounded-md border border-border bg-background px-2 focus-visible:outline-2 focus-visible:outline-foreground min-w-0 max-w-full " +
  target;

type ReviewSlot = Pick<PluginNavPanelProps, "experimental_LunaReviews">;

type Project = { id: string; name: string };

type ProjectList = readonly Project[];

type Update = Pick<LunaSettings, "policy" | "revision">;

export interface LunaClient {
  open: (projectId: string | null) => Promise<LunaBrief>;
  review: (update: Update) => Promise<LunaReview>;
  confirm: (update: Update & { review: LunaReview }) => Promise<LunaSettings>;
}

function label(source: LunaSource) {
  return [
    sourceNames[source.kind],
    "id" in source && source.id,
    source.kind === "excerpt" &&
      "message " + String(source.sequence) + " (first 320 characters)",
  ]
    .filter(Boolean)
    .join(" · ");
}

function selections(policy: LunaPolicy, projects: ProjectList) {
  return policy.projects.flatMap((project) =>
    project.sources.map((source) => ({
      key: JSON.stringify([project.projectId, sourceKey(source)]),
      text:
        (projects.find((p) => p.id === project.projectId)?.name ??
          project.projectId) +
        " · " +
        label(source),
    })),
  );
}

function Coverage({
  draft,
  projects,
  onChange,
}: {
  draft: LunaPolicy;
  projects: ProjectList;
  onChange: (draft: LunaPolicy) => void;
}) {
  const [detail, setDetail] = useState<{
    projectId: string;
    kind: "room" | "canvas" | "excerpt";
    id: string;
    sequence: string;
  } | null>(null);

  function toggle(projectId: string, source: LunaSource) {
    const current =
      draft.projects.find((project) => project.projectId === projectId)
        ?.sources ?? [];

    const rest = current.filter(
      (item) => sourceKey(item) !== sourceKey(source),
    );

    const sources =
      rest.length === current.length ? [...current, source] : rest;

    const others = draft.projects.filter(
      (project) => project.projectId !== projectId,
    );

    onChange({
      ...draft,
      projects: sources.length ? [...others, { projectId, sources }] : others,
    });
  }

  return (
    <>
      <label className="flex flex-wrap items-center gap-2">
        Luna’s role
        <select
          className={field}
          value={draft.level}
          onChange={(event) =>
            onChange({
              ...draft,
              level: event.target.value === "observe" ? "observe" : "advise",
            })
          }
        >
          <option value="advise">Advise · suggest a next step</option>
          <option value="observe">Observe · status only</option>
        </select>
      </label>
      <p>
        Room and board links require a selection. Private text requires a
        separate message grant.
      </p>
      {projects.map((project) => {
        const selected =
          draft.projects.find((value) => value.projectId === project.id)
            ?.sources ?? [];

        return (
          <fieldset
            key={project.id}
            className="min-w-0 border-t border-border py-3"
          >
            <legend className="font-medium">{project.name}</legend>
            {(["jobs", "questions", "work", "github"] as const).map((kind) => (
              <label key={kind} className={"flex items-center gap-2 " + target}>
                <input
                  type="checkbox"
                  checked={selected.some((item) => item.kind === kind)}
                  onChange={() => toggle(project.id, { kind })}
                />
                {sourceNames[kind]}
              </label>
            ))}
            {selected.map((item) =>
              "id" in item ? (
                <div key={sourceKey(item)}>
                  {label(item)}{" "}
                  <Button
                    variant="ghost"
                    className={target}
                    aria-label={"Remove " + project.name + " " + label(item)}
                    onClick={() => toggle(project.id, item)}
                  >
                    Remove
                  </Button>
                </div>
              ) : null,
            )}
            {detail?.projectId === project.id ? (
              <form
                className="flex flex-col gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  const id = detail.id.trim();

                  const item: LunaSource =
                    detail.kind === "excerpt"
                      ? {
                          kind: "excerpt",
                          id,
                          sequence: Number(detail.sequence),
                        }
                      : { kind: detail.kind, id };

                  if (
                    !selected.some(
                      (current) => sourceKey(current) === sourceKey(item),
                    )
                  )
                    toggle(project.id, item);
                  setDetail(null);
                }}
              >
                <label>
                  Source{" "}
                  <select
                    className={field}
                    value={detail.kind}
                    onChange={(event) => {
                      const kind = event.target.value;

                      if (
                        kind === "room" ||
                        kind === "canvas" ||
                        kind === "excerpt"
                      )
                        setDetail({ ...detail, kind, id: "", sequence: "" });
                    }}
                  >
                    <option value="room">Team room links</option>
                    <option value="canvas">Canvas section links</option>
                    <option value="excerpt">Private message excerpt</option>
                  </select>
                </label>
                <label>
                  {detail.kind === "room"
                    ? "Room ID"
                    : detail.kind === "canvas"
                      ? "Section ID"
                      : "Chat ID"}{" "}
                  <input
                    className={field}
                    required
                    pattern=".*\S.*"
                    maxLength={200}
                    value={detail.id}
                    onChange={(event) =>
                      setDetail({ ...detail, id: event.target.value })
                    }
                  />
                </label>
                {detail.kind === "excerpt" && (
                  <label>
                    Message sequence{" "}
                    <input
                      type="number"
                      className={field}
                      min={0}
                      required
                      value={detail.sequence}
                      onChange={(event) =>
                        setDetail({ ...detail, sequence: event.target.value })
                      }
                    />
                  </label>
                )}
                <Button className={target} variant="outline" type="submit">
                  Add to selection
                </Button>
                <Button
                  className={target}
                  variant="ghost"
                  type="button"
                  onClick={() => setDetail(null)}
                >
                  Cancel selection
                </Button>
              </form>
            ) : (
              <Button
                className={target}
                variant="outline"
                aria-label={
                  "Select a room, board or message for " + project.name
                }
                onClick={() =>
                  setDetail({
                    projectId: project.id,
                    kind: "room",
                    id: "",
                    sequence: "",
                  })
                }
              >
                Select a room, board or message
              </Button>
            )}
          </fieldset>
        );
      })}
    </>
  );
}

function Cards({
  evidence,
  level,
  projects,
  experimental_LunaReviews: Reviews,
}: ReviewSlot & {
  evidence: LunaEvidence[];
  level: LunaPolicy["level"];
  projects: ProjectList;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const cards = lunaCards(evidence, level);

  if (!cards.length) return <p>No items to show from the available sources.</p>;

  const links = cards.flatMap((card) =>
    card.items.flatMap((item) => {
      const source = item.source.kind;

      if (!item.review || (source !== "work" && source !== "github")) return [];

      return [{ projectId: item.projectId, source, ...item.review } as const];
    }),
  );

  return (
    <>
      {Reviews && links.length > 0 && <Reviews links={links} />}
      {cards.map(
        ({
          key,
          first,
          items,
          conflict,
          target: step,
          action,
          possibleOverlap,
        }) => (
          <article key={key} className="space-y-2 border-t border-border py-3">
            <h3 className="font-medium">{first.title}</h3>
            <p>
              {projects.find((project) => project.id === first.projectId)
                ?.name ?? first.projectId}{" "}
              · {first.status} · {first.actor} ·{" "}
              {new Date(first.observedAt).toLocaleString()}
            </p>
            {conflict && (
              <p className="font-medium">Sources disagree about readiness.</p>
            )}
            {items.map(
              (item) =>
                item.uncertainty && <p key={item.id}>{item.uncertainty}</p>,
            )}
            <a
              className={"inline-flex items-center underline " + target}
              href={step.path}
              aria-label={[
                action,
                first.title,
                projects.find((project) => project.id === first.projectId)
                  ?.name ?? first.projectId,
                first.id,
              ].join(" · ")}
            >
              {action}
            </a>
            <details>
              <summary className={"cursor-pointer " + target}>
                {items.length > 1 ? "Why linked" : "Source"}
              </summary>
              <ul>
                {items.map((item) => (
                  <li
                    key={JSON.stringify([item.projectId, item.source, item.id])}
                  >
                    {projects.find((project) => project.id === item.projectId)
                      ?.name ?? item.projectId}{" "}
                    · {sourceNames[item.source.kind]} · {item.status} ·{" "}
                    {item.actor} · {item.link} ·{" "}
                    {new Date(item.observedAt).toLocaleString()}
                    {item.path !== step.path && (
                      <a
                        className={"flex items-center underline " + target}
                        href={item.path}
                      >
                        {item.title}
                      </a>
                    )}
                  </li>
                ))}
              </ul>
            </details>
            {step.routingReference &&
              items.every((item) => item.projectId === step.projectId) && (
                <div>
                  <Button
                    className={target}
                    variant="outline"
                    aria-expanded={selected === key}
                    onClick={() => setSelected(selected === key ? null : key)}
                  >
                    Review next step
                  </Button>
                  {selected === key && (
                    <LunaRoutingPanel
                      key={step.routingReference}
                      scope={{
                        projectId: step.projectId,
                        reference: step.routingReference,
                      }}
                    />
                  )}
                </div>
              )}
            {possibleOverlap.map((other) => (
              <a
                key={other.path}
                href={other.path}
                className={"flex items-center underline " + target}
              >
                Possible overlap · {other.title}
              </a>
            ))}
          </article>
        ),
      )}
    </>
  );
}

type Screen =
  | { kind: "brief" }
  | { kind: "sample" }
  | { kind: "edit"; draft: LunaPolicy }
  | { kind: "confirm"; draft: LunaPolicy; review: LunaReview };

type Load =
  | { kind: "loading" }
  | { kind: "failed" }
  | { kind: "ready"; data: LunaBrief };

const decision = {
  pause: "Pause Luna",
  resume: "Resume Luna",
  disable: "Disable Luna",
  enable: "Enable Luna",
  save: "Save coverage",
};

function effect(before: LunaPolicy, after: LunaPolicy) {
  if (before.state === "disabled") return decision.enable;

  if (after.state === "disabled") return decision.disable;

  if (before.state !== after.state)
    return after.state === "paused" ? decision.pause : decision.resume;

  return decision.save;
}

export function LunaView({
  client,
  projects,
  projectId,
  epoch,
  experimental_LunaReviews,
}: ReviewSlot & {
  client: LunaClient;
  projects: ProjectList;
  projectId: string | null;
  epoch: number;
}) {
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [screen, setScreen] = useState<Screen>({ kind: "brief" });
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");

  const heading = useRef<HTMLHeadingElement>(null);
  const restore = useRef<"sample" | "settings" | null>(null);
  const sampleButton = useRef<HTMLButtonElement>(null);
  const settingsButton = useRef<HTMLButtonElement>(null);
  const request = useRef(0);
  const invalidateRequest = useCallback(() => ++request.current, []);

  const refresh = useCallback(() => {
    const next = invalidateRequest();
    setLoad({ kind: "loading" });

    void client.open(projectId).then(
      (data) => {
        if (next !== request.current) return;
        setLoad(
          data.expiresAt > Date.now()
            ? { kind: "ready", data }
            : { kind: "failed" },
        );
      },
      () => {
        if (next === request.current) setLoad({ kind: "failed" });
      },
    );
  }, [client, projectId, invalidateRequest]);

  useLayoutEffect(() => {
    refresh();

    const hide = () => {
      invalidateRequest();
      setLoad({ kind: "loading" });
    };

    const visibility = () => (document.hidden ? hide() : refresh());
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", visibility);

    return () => {
      invalidateRequest();
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [refresh, epoch, invalidateRequest]);
  useEffect(() => {
    if (load.kind !== "ready") return;

    const timer = setTimeout(
      () => {
        invalidateRequest();
        setLoad({ kind: "failed" });
      },
      Math.max(0, load.data.expiresAt - Date.now()),
    );

    return () => clearTimeout(timer);
  }, [load, invalidateRequest]);
  useEffect(() => {
    if (screen.kind !== "brief") {
      heading.current?.focus();

      return;
    }

    if (load.kind === "loading" || !restore.current) return;

    const button =
      restore.current === "sample"
        ? sampleButton.current
        : settingsButton.current;

    (button ?? heading.current)?.focus();
    restore.current = null;
  }, [screen.kind, load.kind]);

  const data = load.kind === "ready" ? load.data : null;
  const settings = data?.settings;
  const policy = settings?.policy;
  const disabled = policy?.state === "disabled";

  function start(next: Screen) {
    restore.current = next.kind === "sample" ? "sample" : "settings";
    setMessage("");
    setScreen(next);
  }

  function cancel() {
    if (pending) return;
    setMessage("");
    setScreen(
      screen.kind === "confirm" &&
        policy &&
        (policy.state === screen.draft.state || policy.state === "disabled")
        ? { kind: "edit", draft: screen.draft }
        : { kind: "brief" },
    );
  }

  async function submit(draft: LunaPolicy, review?: LunaReview) {
    if (!settings || pending) return;
    const token = request.current;
    const update = { revision: settings.revision, policy: draft };

    setPending(true);
    setMessage("");

    try {
      if (!review) {
        const receipt = await client.review(update);

        if (request.current === token)
          setScreen({ kind: "confirm", draft, review: receipt });
      } else {
        const saved = await client.confirm({ ...update, review });
        setScreen({ kind: "brief" });
        setMessage(
          saved.policy.state === "disabled"
            ? "Luna disabled"
            : saved.policy.state === "paused"
              ? "Luna paused"
              : "Coverage saved",
        );
        refresh();
      }
    } catch {
      if (request.current === token) {
        setMessage(
          review
            ? "Save unconfirmed. Refresh and check your coverage."
            : "Check the selected sources and your access, then review again.",
        );

        if (review) {
          setScreen({ kind: "brief" });
          refresh();
        }
      }
    } finally {
      setPending(false);
    }
  }

  const old = policy ? selections(policy, projects) : [];

  const next =
    screen.kind === "confirm" ? selections(screen.draft, projects) : [];

  const added = next.filter(
    (item) => !old.some((prev) => prev.key === item.key),
  );

  return (
    <section
      className="mx-auto max-w-2xl space-y-3 text-sm text-foreground [overflow-wrap:anywhere]"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;

        const disclosure =
          event.target instanceof Element
            ? event.target.closest("details[open]")
            : null;

        if (disclosure instanceof HTMLDetailsElement) {
          event.stopPropagation();
          disclosure.open = false;
          disclosure.querySelector("summary")?.focus();

          return;
        }

        if (screen.kind === "brief") return;
        event.stopPropagation();

        if (
          !(
            event.target instanceof HTMLInputElement ||
            event.target instanceof HTMLSelectElement
          )
        )
          cancel();
      }}
    >
      <h2 className="text-base font-semibold" tabIndex={-1} ref={heading}>
        {screen.kind === "edit"
          ? "Choose what Luna can see"
          : screen.kind === "confirm"
            ? "Review these sources"
            : screen.kind === "sample"
              ? "Sample brief"
              : "Ask Luna"}
      </h2>
      <p>Only you · On demand · No model use or background work</p>
      <p role="status">
        {pending
          ? "Checking coverage…"
          : load.kind === "loading"
            ? "Checking access…"
            : message}
      </p>
      {screen.kind === "sample" ? (
        <>
          <p>Local example · No workspace access</p>
          <h3>Release notes need approval</h3>
          <p>Docs · Your decision · 10:15</p>
          <h3>Preview build failed</h3>
          <p>Release bot is investigating · 10:09</p>
          <Button className={target} variant="outline" onClick={cancel}>
            Close sample
          </Button>
        </>
      ) : !data || !policy || !settings ? (
        load.kind === "failed" && (
          <>
            <p>Brief unavailable. Verify your owner session and refresh.</p>
            <Button className={target} variant="outline" onClick={refresh}>
              Refresh
            </Button>
            <Button
              className={target}
              variant="ghost"
              ref={sampleButton}
              onClick={() => start({ kind: "sample" })}
            >
              Try sample
            </Button>
          </>
        )
      ) : screen.kind === "edit" ? (
        <>
          <Coverage
            projects={projects}
            draft={screen.draft}
            onChange={(draft) => setScreen({ kind: "edit", draft })}
          />
          {!screen.draft.projects.length && <p>Select at least one source.</p>}
          <Button
            className={target}
            disabled={pending || !screen.draft.projects.length}
            onClick={() => void submit(screen.draft)}
          >
            Review selection
          </Button>
          <Button
            className={target}
            variant="ghost"
            disabled={pending}
            onClick={cancel}
          >
            Cancel
          </Button>
        </>
      ) : screen.kind === "confirm" ? (
        <>
          <p>
            {effect(policy, screen.draft)} ·{" "}
            {screen.draft.level === "observe" ? "Observe" : "Advise"}
          </p>
          {added.length > 0 && <h3>New sources need permission</h3>}
          {next.map((item) => (
            <p key={item.key}>
              {added.includes(item) ? "Add" : "Keep"} · {item.text}
            </p>
          ))}
          {old
            .filter((item) => !next.some((current) => current.key === item.key))
            .map((item) => (
              <p key={item.key}>Remove · {item.text}</p>
            ))}
          <Button
            className={target}
            disabled={pending}
            onClick={() => void submit(screen.draft, screen.review)}
          >
            {effect(policy, screen.draft)}
          </Button>
          <Button
            className={target}
            disabled={pending}
            variant="outline"
            onClick={cancel}
          >
            Cancel
          </Button>
        </>
      ) : (
        <>
          {disabled ? (
            <>
              <p>
                Luna is off. Get a private summary of decisions and blockers.
              </p>
              <Button
                className={target}
                variant="outline"
                ref={sampleButton}
                onClick={() => start({ kind: "sample" })}
              >
                Try sample
              </Button>
            </>
          ) : (
            <>
              <p>
                {policy.level === "advise" ? "Advise" : "Observe"} ·{" "}
                {policy.state === "paused"
                  ? "Paused"
                  : (projects.find((p) => p.id === projectId)?.name ??
                    projectId ??
                    "All selected projects")}
              </p>
              {data.problems.length > 0 && (
                <div>
                  <h3>Part of your brief is unavailable</h3>
                  {data.problems.map((item) => (
                    <p key={JSON.stringify(item)}>
                      {projects.find((p) => p.id === item.projectId)?.name ??
                        item.projectId}{" "}
                      · {sourceNames[item.source.kind]} · {item.reason}
                    </p>
                  ))}
                  <p>Check access or reconnect the host, then refresh.</p>
                </div>
              )}
              {policy.state === "active" && (
                <Cards
                  experimental_LunaReviews={experimental_LunaReviews}
                  evidence={data.evidence}
                  level={policy.level}
                  projects={projects}
                />
              )}
              <details>
                <summary className={"cursor-pointer " + target}>
                  What Luna can see
                </summary>
                {old.map((item) => (
                  <p key={item.key}>{item.text}</p>
                ))}
                <p>Usage per brief · 0 tokens · 0 workers</p>
              </details>
              <Button className={target} variant="outline" onClick={refresh}>
                Refresh
              </Button>
            </>
          )}
          {settings.canEdit ? (
            <div className="flex flex-wrap gap-2">
              <Button
                className={target}
                disabled={pending}
                ref={settingsButton}
                onClick={() =>
                  start({
                    kind: "edit",
                    draft: disabled
                      ? {
                          state: "active",
                          level: "advise",
                          projects:
                            projectId &&
                            projects.some((p) => p.id === projectId)
                              ? [
                                  {
                                    projectId,
                                    sources: [
                                      { kind: "jobs" },
                                      { kind: "questions" },
                                    ],
                                  },
                                ]
                              : [],
                        }
                      : policy,
                  })
                }
              >
                {disabled ? "Set up Luna" : "Review coverage"}
              </Button>
              {!disabled && (
                <>
                  <Button
                    className={target}
                    variant="outline"
                    disabled={pending}
                    onClick={() =>
                      void submit({
                        ...policy,
                        state: policy.state === "paused" ? "active" : "paused",
                      })
                    }
                  >
                    {policy.state === "paused"
                      ? decision.resume
                      : decision.pause}
                  </Button>
                  <Button
                    className={target}
                    variant="ghost"
                    disabled={pending}
                    onClick={() =>
                      void submit({
                        ...policy,
                        state: "disabled",
                        projects: [],
                      })
                    }
                  >
                    {decision.disable}
                  </Button>
                </>
              )}
            </div>
          ) : (
            <p>Verify an owner admin session to change coverage.</p>
          )}
        </>
      )}
    </section>
  );
}

export function LunaPanel(slot: ReviewSlot) {
  const rpc = useRpc<typeof lunaContract>();
  const { projectId } = experimental_useScope();
  const { projects } = experimental_useSidebarThreads();
  const [epoch, setEpoch] = useState(0);
  const connection = useRealtimeConnectionState();
  const invalidate = useCallback(() => setEpoch((value) => value + 1), []);
  useRealtime("luna-changed", invalidate);
  useRealtime("automations", invalidate);

  const client = useMemo<LunaClient>(
    () => ({
      open: (scope) =>
        rpc.call("luna_open", { projectId: scope }, { pageLoad: true }),
      review: (update) => rpc.call("luna_review", update),
      confirm: (update) => rpc.call("luna_confirm", update),
    }),
    [rpc],
  );

  return connection === "connected" ? (
    <LunaView
      {...slot}
      key={projectId ?? ""}
      client={client}
      projectId={projectId}
      projects={projects}
      epoch={epoch}
    />
  ) : (
    <p role="status">Reconnect to check Luna’s sources.</p>
  );
}
