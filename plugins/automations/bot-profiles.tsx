import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  useRpc,
  experimental_useScope,
  experimental_useAppNavigate,
} from "@omnyo/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { assignmentRef } from "./src/bot-profile-values.js";
import { usePendingRead } from "./use-pending-read.js";
import {
  type profileContract,
  type BotAssignment,
  type ProfileCommand,
  type ProfileList,
  type ProfileJob,
} from "./src/bot-profile-contract.js";
import { AssignmentAccessEditor } from "./src/bot-access-review.js";
import { StarterExample, starterSeed } from "./src/recipe-chooser.js";
import { useBotProfiles, useProfileChange } from "./use-bot-profiles.js";
import {
  BotEditor,
  ChangeStatus,
  panelClass,
  starters,
  type EditorMode,
} from "./bot-editor.js";

export function chatReturnKey(owner: string, assignment: string) {
  return JSON.stringify(["bot-return", owner, assignment]);
}

export function profilePath(
  id: string,
  projectId: string | null,
  assignmentId?: string,
) {
  return [
    "profile",
    id,
    ...(projectId && assignmentId ? [projectId, assignmentId] : []),
  ]
    .map(encodeURIComponent)
    .join("/");
}

const owners = {
  automation: "Automations",
  "state-machine": "State Machines",
  sentry: "Sentry",
};

function Job({ job, children }: { job: ProfileJob; children?: ReactNode }) {
  const navigate = experimental_useAppNavigate();

  return (
    <div className="space-y-1 border-t border-border py-3">
      <p className="font-medium">
        {job.name} · {owners[job.source]}
      </p>
      <p>
        {job.trigger} · {job.status} {job.detail}
      </p>
      <p className="text-xs">
        Last observation {job.last ?? "unreported"} · Next{" "}
        {job.next ??
          (job.source === "automation" ? "not scheduled" : "on event")}{" "}
        · Result {job.result ?? "unreported"}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          aria-label={"Open " + job.name + " in " + owners[job.source]}
          onClick={() =>
            navigate.experimental_navigateToPath?.(
              job.openPath + (job.source === "automation" ? "/edit" : ""),
            )
          }
        >
          {job.source === "automation"
            ? "Edit in Automations"
            : job.source === "state-machine"
              ? "Open machine"
              : "Open route"}
        </Button>
        {children}
      </div>
    </div>
  );
}

function matches(
  job: ProfileJob,
  a: BotAssignment,
  b: BotAssignment["bindings"][number],
) {
  return (
    a.projectId === job.projectId &&
    job.source === b.source &&
    job.sourceId === b.sourceId
  );
}

export function ProfileUnavailable({
  error,
  retry,
}: {
  error: string | null;
  retry: () => void;
}) {
  const navigate = experimental_useAppNavigate();

  return error ? (
    <div className={panelClass}>
      <p>{error}</p>
      <Button
        variant="outline"
        onClick={() =>
          navigate.experimental_navigateToPath?.("/settings/bot-access")
        }
      >
        Bot access
      </Button>{" "}
      <Button onClick={retry}>Retry</Button>
    </div>
  ) : (
    <p role="status">Loading profiles…</p>
  );
}

export function BotProfiles({ path = "" }: { path?: string }) {
  const { projectId: scope } = experimental_useScope();
  const [route, id, project, assignmentId] = path.split("/");

  const projectId =
    route === "profile"
      ? (project ?? null)
      : route === "new-bot" && project
        ? project
        : scope;

  const { data, error, load } = useBotProfiles(projectId);

  if (!data) return <ProfileUnavailable error={error} retry={load} />;
  const start = route === "new-bot" ? (id ?? "") : null;

  const seed = start
    ? (starters.find((item) => item.id === start) ?? starterSeed(start))
    : null;

  if (start && !seed)
    return (
      <p role="alert">
        This starter is unavailable. Choose a current starter in Bots.
      </p>
    );

  return (
    <Directory
      key={JSON.stringify([data.ownerKey, path, projectId])}
      data={data}
      projectId={projectId}
      reload={load}
      profileId={route === "profile" ? id : undefined}
      assignmentId={assignmentId}
      returnToAccess={path.endsWith("/access")}
      start={start}
      seed={seed}
    />
  );
}

type Review = {
  kind: "review";
  command: ProfileCommand;
  label: string;
  detail: string;
  registration: string;
  requestId: string;
};

type View = Review | { kind: "editor"; mode: EditorMode } | { kind: "list" };

function Directory({
  data,
  projectId,
  reload,
  profileId,
  assignmentId,
  returnToAccess,
  start,
  seed,
}: {
  data: ProfileList;
  projectId: string | null;
  reload: () => void;
  profileId?: string;
  assignmentId?: string;
  returnToAccess: boolean;
  start: string | null;
  seed: ReturnType<typeof starterSeed>;
}) {
  const navigate = experimental_useAppNavigate();

  const [view, setView] = useState<View>(
    start !== null
      ? {
          kind: "editor",
          mode: {
            kind: "create",
            seed: seed ?? {},
          },
        }
      : { kind: "list" },
  );

  const rpc = useRpc<typeof profileContract>();
  const [draftError, setDraftError] = useState(false);
  const draftRead = usePendingRead();
  const [example, setExample] = useState("");
  const focus = useRef<HTMLHeadingElement>(null);
  const trigger = useRef<string | null>(null);
  const p = data.profiles.find((row) => row.profileId === profileId);
  const selected = p?.assignments.find((a) => a.assignmentId === assignmentId);

  const projectName = (id: string) =>
    data.projects.find((item) => item.id === id)?.name ?? id;

  function go(path: string) {
    draftRead.cancel();
    navigate.toPluginPanel("automations", { subPath: path });
  }

  function open(id: string, project: string | null, assignment?: string) {
    go(profilePath(id, project, assignment));
  }

  const change = useProfileChange(() => {
    reload();
    setView({ kind: "list" });

    if (
      view.kind === "review" &&
      (view.command.action === "archive" || view.command.action === "remove")
    )
      go("");
  });

  useEffect(() => {
    if (view.kind === "editor") return;
    const previous = trigger.current;

    const heading = focus.current;

    if (view.kind === "list" && previous && heading) {
      const section =
        heading.closest("section") ?? heading.parentElement?.parentElement;

      const button = Array.from(section?.querySelectorAll("button") ?? []).find(
        (b) => (b.getAttribute("aria-label") ?? b.textContent) === previous,
      );

      (button ?? heading).focus();
      trigger.current = null;
    } else if (view.kind === "review" || (profileId && !returnToAccess))
      heading?.focus();
  }, [view, profileId, returnToAccess]);

  function cancel() {
    if (change.blocked) return;
    change.reset();

    if (start !== null) go("");
    else setView({ kind: "list" });
  }

  function show(next: View) {
    draftRead.cancel();
    trigger.current =
      document.activeElement instanceof HTMLButtonElement
        ? (document.activeElement.getAttribute("aria-label") ??
          document.activeElement.textContent)
        : null;
    change.reset();
    setView(next);
  }

  function edit(mode: EditorMode) {
    show({ kind: "editor", mode });
  }

  function review(label: string, command: ProfileCommand, detail: string) {
    show({
      kind: "review",
      command,
      label,
      detail,
      registration: data.registration,
      requestId: crypto.randomUUID(),
    });
  }

  const free = data.jobs.filter(
    (job) =>
      !data.profiles.some((row) =>
        row.assignments.some((a) => a.bindings.some((b) => matches(job, a, b))),
      ),
  );

  const sources = data.sources
    .filter((s) => s.state === "disabled" || s.state === "error")
    .map((s) => (
      <p key={s.source}>
        {owners[s.source]} unavailable ·{" "}
        {s.state === "disabled" ? "disabled" : "check plugin status"}
      </p>
    ));

  if (view.kind === "editor")
    return (
      <BotEditor
        mode={view.mode}
        data={data}
        initialProject={projectId}
        onCancel={cancel}
        onOpen={(id, project, assignment) => {
          reload();
          setView({ kind: "list" });
          open(id, project, assignment);
        }}
      />
    );

  if (view.kind === "review") {
    const { label, detail, command, registration, requestId } = view;

    return (
      <div
        className={panelClass}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            cancel();
          }
        }}
      >
        <h2 className="font-semibold" ref={focus} tabIndex={-1}>
          {label}?
        </h2>
        <p>{detail}</p>
        <p>
          Independent jobs keep their schedules and history. No work starts.
        </p>
        <ChangeStatus change={change} />
        <div className="flex flex-wrap gap-2">
          <Button
            disabled={change.blocked || registration !== data.registration}
            onClick={() => void change.submit(registration, requestId, command)}
          >
            {label}
          </Button>
          <Button variant="outline" disabled={change.blocked} onClick={cancel}>
            Cancel
          </Button>
        </div>
        {registration !== data.registration && (
          <p>Automations changed. Cancel and review again.</p>
        )}
      </div>
    );
  }

  function jobs(a: BotAssignment) {
    return (
      a.bindings
        .map(
          (b) =>
            data.jobs.find((j) => matches(j, a, b))?.name ??
            owners[b.source] + " unavailable",
        )
        .join(", ") || "No jobs"
    );
  }

  const status = (
    <>
      <ChangeStatus change={change} />
      {change.state.kind === "saved" &&
        change.state.receipt.conflicts.map((id) => (
          <p key={id}>
            Skipped{" "}
            {data.profiles.find((row) =>
              row.assignments.some((a) => a.assignmentId === id),
            )?.name ?? id}
            . The assignment changed or is paused separately.
          </p>
        ))}
    </>
  );

  if (profileId) {
    const back = (
      <Button variant="ghost" onClick={() => go("")}>
        All bots
      </Button>
    );

    if (!p || (projectId !== null && !selected) || (assignmentId && !selected))
      return (
        <div>
          {back}
          <p>Assignment unavailable. Select a current assignment.</p>
        </div>
      );

    const chat =
      selected &&
      sessionStorage.getItem(
        chatReturnKey(data.ownerKey, selected.assignmentId),
      );

    const target = { profileId, revision: p.revision };

    const summary = p.assignments
      .map((a) => projectName(a.projectId) + " · " + jobs(a))
      .join(". ");

    const toggle =
      p.state === "active"
        ? "pause"
        : p.state === "paused"
          ? "resume"
          : "enable";

    const toggleLabel =
      toggle === "pause"
        ? "Pause everywhere"
        : toggle === "resume"
          ? "Resume everywhere"
          : "Enable";

    const name = selected ? projectName(selected.projectId) : "All projects";

    return (
      <section className={panelClass}>
        {back}
        {chat && (
          <Button
            variant="ghost"
            onClick={() =>
              navigate.toThread(chat, { experimental_userInitiated: true })
            }
          >
            Return to private chat
          </Button>
        )}
        <h2 ref={focus} tabIndex={-1} className="text-base font-semibold">
          {p.name} · @{p.handle}
        </h2>
        {p.starter && (
          <p>
            Created from starter {p.starter.recipeId} · Version{" "}
            {p.starter.version}
          </p>
        )}
        <p>{selected?.pinnedRole?.role ?? p.role}</p>
        <details>
          <summary>Role and playbook</summary>
          <p className="whitespace-pre-wrap">
            {(selected?.pinnedRole ?? p).playbook || "No shared playbook"}
          </p>
          <p>
            {(selected?.pinnedRole ?? p).skills.join(", ") ||
              "No approved skills"}
          </p>
        </details>
        <p>
          {p.state === "draft"
            ? "Inactive"
            : p.state === "paused"
              ? "Paused everywhere"
              : "Active"}{" "}
          · Private · {name}
        </p>
        {selected && (
          <Button
            className="min-h-11"
            onClick={() =>
              go(
                [
                  "home",
                  selected.projectId,
                  selected.assignmentId,
                  selected.generation,
                ].join("/"),
              )
            }
          >
            Open private home
          </Button>
        )}
        {status}
        {sources}
        {selected ? (
          <Button variant="outline" onClick={() => open(profileId, null)}>
            Manage all projects
          </Button>
        ) : (
          <>
            <div className="flex flex-wrap gap-2">
              {(data.admin || toggle !== "enable") &&
                p.assignments.length > 0 && (
                  <Button
                    onClick={() =>
                      review(
                        toggleLabel,
                        { action: toggle, ...target },
                        p.name +
                          " in all projects. " +
                          summary +
                          ". Individual pauses stay in place.",
                      )
                    }
                  >
                    {toggleLabel}
                  </Button>
                )}
              {data.admin && (
                <>
                  <Button
                    variant="outline"
                    onClick={() => edit({ kind: "update", profile: p })}
                  >
                    Edit shared role
                  </Button>
                  {p.assignments.length < data.projects.length && (
                    <Button
                      variant="outline"
                      onClick={() => edit({ kind: "assign", profile: p })}
                    >
                      Assign project
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    onClick={() =>
                      review(
                        "Archive bot",
                        { action: "archive", ...target },
                        "Retire @" +
                          p.handle +
                          " and release all links. " +
                          summary +
                          ". Private history stays protected.",
                      )
                    }
                  >
                    Archive bot
                  </Button>
                </>
              )}
            </div>
            <h3 className="font-medium">Project assignments</h3>
            {p.assignments.map((a) => (
              <div key={a.assignmentId}>
                <Button
                  variant="outline"
                  onClick={() => open(profileId, a.projectId, a.assignmentId)}
                >
                  {projectName(a.projectId)}
                </Button>{" "}
                · {a.state} · {jobs(a)}
              </div>
            ))}
          </>
        )}
        {selected && (
          <>
            <p>
              {selected.state === "paused"
                ? "Paused in " + name
                : "Assigned to " + name}{" "}
              · Role version {selected.roleRevision} · Generation{" "}
              {selected.generation}
            </p>
            <p className="whitespace-pre-wrap">
              {selected.local?.instructions || "No private instructions"}
            </p>
            <p>
              {[
                selected.local?.hostId,
                selected.local?.providerId,
                selected.local?.model,
                selected.local?.reasoning,
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                onClick={() =>
                  review(
                    (selected.state === "paused" ? "Resume in " : "Pause in ") +
                      name,
                    {
                      ...target,
                      action:
                        selected.state === "paused"
                          ? "resumeAssignment"
                          : "pauseAssignment",
                      assignment: assignmentRef(selected),
                    },
                    p.name +
                      " in " +
                      name +
                      " only. " +
                      jobs(selected) +
                      ". Workspace pauses still apply.",
                  )
                }
              >
                {selected.state === "paused" ? "Resume" : "Pause"} in {name}
              </Button>
              {data.admin && (
                <>
                  <Button
                    variant="outline"
                    onClick={() =>
                      edit({ kind: "edit", profile: p, assignment: selected })
                    }
                  >
                    Edit assignment
                  </Button>
                  <Button
                    variant="ghost"
                    onClick={() =>
                      review(
                        "Remove " + name,
                        {
                          ...target,
                          action: "remove",
                          assignment: assignmentRef(selected),
                        },
                        "Remove only " +
                          name +
                          " from " +
                          p.name +
                          ". " +
                          jobs(selected) +
                          ". Reassignment starts fresh without previous access or history.",
                      )
                    }
                  >
                    Remove {name}
                  </Button>
                </>
              )}
            </div>
            {data.admin && (
              <AssignmentAccessEditor
                key={selected.assignmentId + ":" + selected.revision}
                assignment={selected}
                profile={p}
                workspaceId={data.ownerKey}
                hosts={
                  data.projects.find((item) => item.id === selected.projectId)
                    ?.hosts ?? []
                }
                returning={returnToAccess}
              />
            )}
            <h3 className="font-medium">Linked jobs · Run independently</h3>
            {selected.bindings.map((b) => {
              const job = data.jobs.find((j) => matches(j, selected, b));

              const unbind = (
                <Button
                  variant="ghost"
                  aria-label={"Detach " + (job?.name ?? b.sourceId)}
                  onClick={() =>
                    review(
                      "Detach job",
                      {
                        ...target,
                        action: "unbind",
                        assignment: assignmentRef(selected),
                        job: { source: b.source, sourceId: b.sourceId },
                      },
                      (job?.name ?? b.sourceId) +
                        " from " +
                        p.name +
                        " in " +
                        name,
                    )
                  }
                >
                  Detach
                </Button>
              );

              return (
                <div key={b.source + ":" + b.sourceId}>
                  {job ? (
                    <Job job={job}>{data.admin && unbind}</Job>
                  ) : (
                    <>
                      {owners[b.source]} unavailable · {b.sourceId}{" "}
                      {data.admin && unbind}
                    </>
                  )}
                </div>
              );
            })}
            {data.admin && free.length > 0 && (
              <details>
                <summary>Attach an existing job</summary>
                {free.map((job) => (
                  <Job job={job} key={job.id}>
                    <Button
                      variant="outline"
                      aria-label={"Attach " + job.name}
                      onClick={() =>
                        review(
                          "Attach job",
                          {
                            ...target,
                            action: "bind",
                            assignment: assignmentRef(selected),
                            job: {
                              source: job.source,
                              sourceId: job.sourceId,
                              registration: job.registration,
                            },
                          },
                          job.name +
                            " to " +
                            p.name +
                            " in " +
                            name +
                            ". " +
                            owners[job.source] +
                            " keeps control.",
                        )
                      }
                    >
                      Attach
                    </Button>
                  </Job>
                ))}
              </details>
            )}
          </>
        )}
      </section>
    );
  }

  const active = data.profiles
    .filter((row) => row.state === "active")
    .flatMap((row) => row.assignments);

  const groups = [
    ...new Set(active.map((a) => a.pauseGroup).filter((g): g is string => !!g)),
  ];

  function bulk(group: string | null) {
    if (!projectId) return;

    const targets = active.filter((a) =>
      group ? a.pauseGroup === group : a.state === "active",
    );

    if (!targets.length) return;

    const label =
      (group ? "Resume group in " : "Pause active bots in ") +
      projectName(projectId);

    return (
      <Button
        key={group ?? "all"}
        variant="outline"
        onClick={() =>
          review(
            label,
            {
              action: group ? "resumeProject" : "pauseProject",
              group,
              projectId,
              assignments: targets.map(assignmentRef),
            },
            targets
              .map(
                (a) =>
                  data.profiles.find((row) => row.assignments.includes(a))
                    ?.name +
                  " · " +
                  jobs(a),
              )
              .join(". "),
          )
        }
      >
        {label} ({targets.length})
      </Button>
    );
  }

  return (
    <div className={panelClass}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 ref={focus} tabIndex={-1} className="font-semibold">
          My bots · {projectId ? projectName(projectId) : "All projects"}
        </h2>
        <Button onClick={() => go("new-bot")}>New bot</Button>
      </div>
      {status}
      {data.admin &&
        data.drafts.map((draft) => (
          <Button
            variant="outline"
            key={draft.draftId}
            disabled={draftRead.pending !== null}
            aria-busy={draftRead.pending === draft.draftId}
            onClick={() => {
              setDraftError(false);
              void draftRead.run(
                draft.draftId,
                () =>
                  rpc.call("bot_profile_open_draft", {
                    draftId: draft.draftId,
                  }),
                (handoff) => edit({ kind: "create", seed: { handoff } }),
                () => {
                  setDraftError(true);
                  reload();
                },
              );
            }}
          >
            {draftRead.pending === draft.draftId
              ? "Opening draft…"
              : "Review draft"}{" "}
            · {draft.name} · {projectName(draft.projectId)}
          </Button>
        ))}
      {draftError && (
        <p role="alert">Draft unavailable. Check access or refresh My bots.</p>
      )}
      {data.profiles.map((row) => (
        <div key={row.profileId}>
          <Button
            variant="ghost"
            onClick={() =>
              open(
                row.profileId,
                projectId,
                projectId ? row.assignments[0]?.assignmentId : undefined,
              )
            }
          >
            {row.name} · @{row.handle}
          </Button>{" "}
          · {row.state === "draft" ? "Inactive" : row.state} ·{" "}
          {row.assignments.length} assigned
        </div>
      ))}
      {projectId && (
        <div className="flex flex-wrap gap-2">
          {bulk(null)}
          {groups.map(bulk)}
        </div>
      )}
      <h3 className="font-medium">Starter examples</h3>
      <div className="grid gap-3 md:grid-cols-3">
        {starters.map((item) => (
          <div
            key={item.name}
            className="min-w-0 space-y-2 border-t border-border py-2"
          >
            <h4>{item.name}</h4>
            <p>{item.role}</p>
            <div className="flex flex-wrap gap-1">
              <Button
                variant="outline"
                aria-label={"Try example " + item.name}
                onClick={() => setExample(item.name)}
              >
                Try example
              </Button>
              <Button
                variant="ghost"
                aria-label={"Review " + item.name}
                onClick={() => go("new-bot/" + item.id)}
              >
                Review bot
              </Button>
            </div>
            {example === item.name && (
              <>
                <p role="status">Local sample</p>
                <StarterExample id={item.starter.recipeId} />
              </>
            )}
          </div>
        ))}
      </div>
      <h3 className="font-medium">Jobs without a bot</h3>
      {sources}
      {!free.length && <p>No unlinked jobs available.</p>}
      {free.map((job) => (
        <div key={job.projectId + ":" + job.id}>
          <p>{projectName(job.projectId)}</p>
          <Job job={job} />
        </div>
      ))}
    </div>
  );
}
