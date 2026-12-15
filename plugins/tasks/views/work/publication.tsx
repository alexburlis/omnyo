import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { experimental_useViewStateSlot, useRpc } from "@omnyo/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { projectsInAppScope } from "../../shell/project-scope";
import { listAllTasks, useTasksQuery } from "../../shell/data";
import type { WorkItemDetail, WorkSession } from "../../shared/work-contract";
import type {
  publicationContract,
  WorkIntent,
  WorkPreview,
  WorkResult,
} from "../../shared/publication";
import { workTextError } from "../../shared/publication";
import { errorMessage } from "../../shared/errors";

type Decision =
  | { phase: "draft"; error?: string }
  | { phase: "loading"; request?: string }
  | { phase: "review"; preview: WorkPreview }
  | { phase: "saving"; request: string }
  | { phase: "unknown"; request: string; reason: string }
  | { phase: "pending"; request: string; taskId: string; reason?: string }
  | { phase: "done"; result: WorkResult; request: string };

type Props = {
  findingKey?: string | undefined;
  session: WorkSession;
  scope: string | null;
  detail: WorkItemDetail | null;
  onSaved: () => void;
  onCloseAfterSettlement: (taskId: string) => Promise<void>;
  onView: (key: string) => void;
};

const control =
  "min-h-8 max-w-full rounded-md border border-border bg-background px-2 text-sm focus-visible:outline-2 pointer-coarse:min-h-11";

const empty = {
  taskId: "",
  commentId: "",
  watchId: "",
  selected: [] as string[],
  owner: "",
  proposal: "",
  milestone: "",
  include: false,
};

type Mode = WorkIntent["action"]["kind"];

export function WorkPublication({
  findingKey,
  session,
  scope,
  detail,
  onSaved,
  onCloseAfterSettlement,
  onView,
}: Props) {
  const rpc = useRpc<typeof publicationContract>();

  const slot = experimental_useViewStateSlot(
    "work-review",
    (value): value is string => typeof value === "string",
  );

  const [recover] = useState(() => slot.readEntry() || null);
  const [open, setOpen] = useState(!!recover || !!findingKey);
  const [app, setApp] = useState(scope ?? "");
  const [project, setProject] = useState("");
  const [mode, setMode] = useState<Mode>("create");
  const [choice, setChoice] = useState(empty);
  const [title, setTitle] = useState("");
  const [summary, setSummary] = useState("");
  const [reference, setReference] = useState("");

  const [invalid, setInvalid] = useState<{
    field: string;
    message: string;
  } | null>(null);

  const [decision, set] = useState<Decision>(() =>
    recover ? { phase: "loading", request: recover } : { phase: "draft" },
  );

  const ticket = useRef(0);
  const [heading, setHeading] = useState<HTMLHeadingElement | null>(null);
  const busy = decision.phase === "saving" || decision.phase === "loading";

  const projects = useTasksQuery(
    async (client) => {
      const [apps, work] = await Promise.all([
        client.call("listAppProjects"),
        client.call("listProjects", {}),
      ]);

      return { apps: apps.appProjects, work: work.projects };
    },
    ["projects:changed"],
    [],
    { enabled: open },
  );

  const linked = useMemo(
    () => (app ? projectsInAppScope(projects.data?.work ?? [], app) : []),
    [app, projects.data?.work],
  );

  useEffect(() => {
    if (findingKey && !recover && !project && linked.length === 1)
      setProject(linked[0].id);
  }, [project, linked, findingKey, recover]);
  const target = linked.find((p) => p.id === project);

  const options = useTasksQuery(
    async (client) => {
      const [tasks, milestones] = await Promise.all([
        listAllTasks(client, { projectId: project }),
        client.call("listMilestones", { projectId: project }),
      ]);

      return { tasks, milestones: milestones.milestones };
    },
    ["projects:changed", "tasks:changed"],
    [project],
    { enabled: open && !!target },
  );

  const items =
    options.data?.tasks.filter((t) => t.projectId === project) ?? [];

  const task = items.find((t) => t.id === choice.taskId);

  const sources = useTasksQuery(
    () => rpc.call("workChoices", { appProjectId: app, projectId: project }),
    ["projects:changed"],
    [app, project],
    { enabled: open && !!target },
  );

  const comments = useTasksQuery(
    async (client) =>
      (await client.call("listComments", { taskId: choice.taskId })).comments,
    ["comments:changed"],
    [choice.taskId],
    { enabled: open && !!task && mode === "followup" },
  );

  const finding = sources.data?.findings.find(
    (f) => f.watchId === choice.watchId,
  );

  const selectedFinding = useRef(false);
  useEffect(() => {
    if (!findingKey || recover || selectedFinding.current || !sources.data)
      return;
    const [sha, revision] = findingKey.split(".");

    const matches = sources.data.findings.filter(
      (f) => f.head === sha && f.checks.some((c) => c.revision === revision),
    );

    if (matches.length !== 1) return;
    selectedFinding.current = true;
    setChoice({ ...empty, watchId: matches[0].watchId, selected: [revision] });
  }, [findingKey, recover, sources.data]);

  const sourceError =
    projects.error ||
    options.error ||
    sources.error ||
    (mode === "followup" && comments.error);

  function resetSelection() {
    ++ticket.current;
    setInvalid(null);
    setChoice(empty);
    set({ phase: "draft" });
  }

  const requestId =
    decision.phase === "review"
      ? decision.preview.request
      : "request" in decision
        ? decision.request
        : null;

  useEffect(() => {
    slot.write(requestId ?? "");
  }, [requestId, slot]);

  const recoverReview = useEffectEvent(
    (request: string) => void reconcile(request, undefined, true),
  );

  useEffect(() => {
    if (recover) recoverReview(recover);
  }, [recover]);

  const previousScope = useRef(scope);
  useEffect(() => {
    if (previousScope.current === scope) return;
    previousScope.current = scope;
    setApp(scope ?? "");
    setProject("");

    if (
      decision.phase === "saving" ||
      decision.phase === "unknown" ||
      decision.phase === "pending"
    )
      setChoice(empty);
    else resetSelection();
  }, [scope, decision.phase]);
  useEffect(() => {
    if (open) heading?.focus();
  }, [decision.phase, open, heading]);
  useEffect(() => {
    if (
      !open ||
      busy ||
      decision.phase === "pending" ||
      decision.phase === "done" ||
      decision.phase === "unknown"
    )
      return;

    if (
      (project && projects.data && !target) ||
      (choice.taskId && options.data && !task)
    ) {
      resetSelection();
      setProject("");
      set({
        phase: "draft",
        error:
          "The destination changed. Choose it again. Your draft is private.",
      });
    }
  }, [
    open,
    busy,
    decision.phase,
    project,
    projects.data,
    target,
    choice.taskId,
    options.data,
    task,
  ]);

  function clearResult() {
    resetSelection();
    setReference("");
    setTitle("");
    setSummary("");
  }

  function validation(name: string) {
    return {
      name,
      "aria-invalid": invalid?.field === name || undefined,
      "aria-describedby":
        invalid?.field === name ? "work-field-error" : undefined,
      onInput: () => {
        if (invalid?.field === name) setInvalid(null);
      },
    };
  }

  function feedback(name: string) {
    return (
      invalid?.field === name && (
        <span id="work-field-error" className="text-destructive">
          {invalid.message}
        </span>
      )
    );
  }

  async function review(form: HTMLFormElement) {
    for (const element of form.elements) {
      if (
        !(
          element instanceof HTMLInputElement ||
          element instanceof HTMLTextAreaElement
        ) ||
        !element.name
      )
        continue;
      const message = workTextError(element.value);

      if (message) {
        setInvalid({ field: element.name, message });
        element.focus();

        return;
      }
    }

    setInvalid(null);

    if (choice.watchId && !finding) return;

    const source = finding
      ? {
          kind: "finding" as const,
          watchId: finding.watchId,
          head: finding.head,
          epoch: finding.epoch,
          selected: choice.selected,
        }
      : { kind: "manual" as const, reference };

    const action: WorkIntent["action"] =
      mode === "create"
        ? {
            kind: "create",
            source,
            title,
            summary: choice.include ? summary : null,
            owner: choice.owner || null,
            milestone: choice.milestone || null,
            proposal: choice.proposal || null,
          }
        : mode === "assign"
          ? {
              kind: "assign",
              taskId: choice.taskId,
              profileId: choice.proposal,
            }
          : mode === "takeover"
            ? { kind: "takeover", taskId: choice.taskId }
            : mode === "followup"
              ? {
                  kind: "followup",
                  taskId: choice.taskId,
                  commentId: choice.commentId,
                  source,
                }
              : { kind: "link", taskId: choice.taskId, source };

    await previewChange(app, project, action);
  }

  async function previewChange(
    appProjectId: string,
    projectId: string,
    action: WorkIntent["action"],
  ) {
    const serial = ++ticket.current;
    set({ phase: "loading" });

    try {
      const preview = await rpc.call("workReview", {
        appProjectId,
        projectId,
        action,
      });

      if (serial === ticket.current) set({ phase: "review", preview });
    } catch (e) {
      if (serial === ticket.current)
        set({ phase: "draft", error: errorMessage(e) });
    }
  }

  async function accept(request: string, resume?: string) {
    const serial = ++ticket.current;
    set({ phase: "saving", request });

    try {
      const result = resume
        ? await rpc.call("workResume", { taskId: resume, request })
        : await rpc.call("workAccept", { request });

      if (serial === ticket.current) set({ phase: "done", result, request });
      onSaved();
    } catch (e) {
      if (serial !== ticket.current) return;
      const reason = errorMessage(e);
      set({ phase: "unknown", request, reason });
      void reconcile(request, reason);
    }
  }

  function restoreFields(intent: WorkIntent) {
    const { action, appProjectId, projectId } = intent;
    const source = "source" in action ? action.source : null;
    setApp(appProjectId);
    setProject(projectId);
    setMode(action.kind);
    setTitle(action.kind === "create" ? action.title : "");
    setSummary(action.kind === "create" ? (action.summary ?? "") : "");
    setReference(source?.kind === "manual" ? source.reference : "");
    setChoice({
      ...empty,
      taskId: action.kind === "create" ? "" : action.taskId,
      commentId: action.kind === "followup" ? action.commentId : "",
      ...(action.kind === "create"
        ? {
            owner: action.owner ?? "",
            milestone: action.milestone ?? "",
            proposal: action.proposal ?? "",
            include: action.summary !== null,
          }
        : action.kind === "assign"
          ? { proposal: action.profileId }
          : {}),
      ...(source?.kind === "finding"
        ? { watchId: source.watchId, selected: source.selected }
        : {}),
    });
  }

  async function reconcile(request: string, reason?: string, restore = false) {
    const serial = ++ticket.current;

    if (!restore) set({ phase: "saving", request });

    try {
      const receipt = await rpc.call(
        "workReceipt",
        restore ? { request, restore: true } : { request },
      );

      if (serial !== ticket.current) return;

      if (receipt.state === "review") {
        if (scope !== null && receipt.intent.appProjectId !== scope) {
          resetSelection();

          return;
        }

        restoreFields(receipt.intent);
        set({ phase: "review", preview: receipt.preview });
      } else if (receipt.state === "complete") {
        set({ phase: "done", result: receipt.result, request });
        onSaved();
      } else if (receipt.state === "pending")
        set({ phase: "pending", request, taskId: receipt.taskId, reason });
      else
        set({
          phase: "draft",
          error: [
            reason,
            "No change recorded. Compare the current values before confirming.",
          ]
            .filter(Boolean)
            .join(" "),
        });
    } catch (e) {
      if (serial === ticket.current)
        set({ phase: "unknown", request, reason: errorMessage(e) });
    }
  }

  const preview = decision.phase === "review" ? decision.preview : null;

  const unavailable =
    !target ||
    !!sourceError ||
    (mode !== "create" && !task) ||
    (!!choice.watchId && (!finding || choice.selected.length === 0)) ||
    (mode === "assign" && !choice.proposal);

  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!value && decision.phase === "loading" && !decision.request)
          resetSelection();

        if (!value && decision.phase === "done") clearResult();

        setOpen(value);
      }}
    >
      <div className="flex flex-wrap gap-2 px-3">
        <DialogTrigger asChild>
          <Button variant="ghost" size="sm" className="pointer-coarse:min-h-11">
            {decision.phase === "review"
              ? "Resume review"
              : decision.phase === "done"
                ? "View result for " + decision.result.key
                : requestId
                  ? "Check pending change"
                  : "Review a summary"}
          </Button>
        </DialogTrigger>
        {detail?.outstandingReviews &&
          detail.status !== "done" &&
          detail.status !== "canceled" &&
          decision.phase === "draft" &&
          !open && (
            <ClosureDecision
              key={detail.id}
              detail={detail}
              close={onCloseAfterSettlement}
              takeOver={() => {
                if (!detail.appProjectId) return;
                resetSelection();
                setApp(detail.appProjectId);
                setProject(detail.projectId);
                setMode("takeover");
                setChoice({ ...empty, taskId: detail.id });
                setOpen(true);
                void previewChange(detail.appProjectId, detail.projectId, {
                  kind: "takeover",
                  taskId: detail.id,
                });
              }}
            />
          )}
        {detail?.responsibility?.resume && !requestId && (
          <Button
            disabled={busy}
            variant="outline"
            onClick={() => {
              setOpen(true);
              void accept(detail.responsibility!.resume!, detail.id);
            }}
          >
            Resume transfer for {detail.key}
          </Button>
        )}
      </div>
      <DialogContent
        className="max-h-[90dvh] max-w-lg overflow-auto break-words text-sm [overflow-wrap:anywhere] forced-colors:[&_:focus-visible]:outline-2 forced-colors:[&_:focus-visible]:outline-[Highlight] [&_button]:whitespace-normal [&_button]:h-auto [&_button]:min-h-8 pointer-coarse:[&_button]:min-h-11 pointer-coarse:[&_input:not([type=checkbox])]:min-h-11"
        onOpenAutoFocus={(e) => e.preventDefault()}
      >
        <DialogTitle ref={setHeading} tabIndex={-1}>
          {preview?.label ??
            (decision.phase === "done"
              ? "Work updated"
              : "Review a Work change")}
        </DialogTitle>
        <DialogDescription>
          {session.currentUser.displayName} · Only the reviewed fields go to the
          team. Chats and attachments stay private. No worker starts.
        </DialogDescription>
        {decision.phase === "draft" && (
          <form
            className="grid min-w-0 gap-3 [&_label]:grid [&_label]:min-w-0 [&_label]:gap-1"
            onSubmit={(e) => {
              e.preventDefault();

              if (!unavailable) void review(e.currentTarget);
            }}
          >
            <label>
              Omnyo project
              <select
                required
                className={control}
                disabled={scope !== null}
                value={app}
                onChange={(e) => {
                  setApp(e.target.value);
                  setProject("");
                  resetSelection();
                }}
              >
                <option value="">Select a project</option>
                {projects.data?.apps.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Work project
              <select
                required
                className={control}
                value={project}
                onChange={(e) => {
                  setProject(e.target.value);
                  resetSelection();
                }}
              >
                <option value="">Select a linked project</option>
                {linked.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.prefix})
                  </option>
                ))}
              </select>
            </label>
            {app && projects.data && !linked.length && (
              <p>No linked Work project. Link one before sharing.</p>
            )}
            <label>
              Change
              <select
                className={control}
                value={mode}
                onChange={(e) => {
                  setMode(e.target.value as Mode);
                  resetSelection();
                }}
              >
                <option value="create">New item</option>
                <option value="link">Link a reference</option>
                <option value="takeover">Take over</option>
                <option
                  value="assign"
                  disabled={!sources.data?.profiles.length}
                >
                  Reassign a bot
                </option>
                <option value="followup">Draft a follow-up</option>
              </select>
            </label>
            {sources.data?.unavailable.length ? (
              <p>
                Reconnect {sources.data.unavailable.join(" and ")} for bot
                profiles or check references. You can still add a manual
                reference.
              </p>
            ) : null}
            {mode === "create" ? (
              <>
                <label>
                  Title
                  <Input
                    required
                    maxLength={250}
                    {...validation("title")}
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                  />
                  {feedback("title")}
                </label>
                <label>
                  Assignee
                  <select
                    className={control}
                    value={choice.owner}
                    onChange={(e) =>
                      setChoice({ ...choice, owner: e.target.value })
                    }
                  >
                    <option value="">Unassigned</option>
                    {session.members.map((m) => (
                      <option key={m.userId} value={m.userId}>
                        {m.displayName}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Milestone
                  <select
                    className={control}
                    value={choice.milestone}
                    onChange={(e) =>
                      setChoice({ ...choice, milestone: e.target.value })
                    }
                  >
                    <option value="">None</option>
                    {options.data?.milestones
                      .filter((m) => m.projectId === project)
                      .map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name}
                        </option>
                      ))}
                  </select>
                </label>
                <label className="min-h-11 grid-cols-[auto_1fr] items-center">
                  <input
                    type="checkbox"
                    checked={choice.include}
                    onChange={(e) =>
                      setChoice({ ...choice, include: e.target.checked })
                    }
                  />
                  Include summary
                </label>
                {choice.include && (
                  <label>
                    Summary
                    <textarea
                      className={control}
                      required
                      value={summary}
                      maxLength={6000}
                      {...validation("summary")}
                      onChange={(e) => setSummary(e.target.value)}
                    />
                    {feedback("summary")}
                  </label>
                )}
              </>
            ) : (
              <label>
                Work item
                <select
                  required
                  className={control}
                  value={choice.taskId}
                  onChange={(e) =>
                    setChoice({ ...empty, taskId: e.target.value })
                  }
                >
                  <option value="">Select an item</option>
                  {items.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.key} · {t.title}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {mode === "followup" && (
              <label>
                Work comment
                <select
                  required
                  className={control}
                  value={choice.commentId}
                  onChange={(e) =>
                    setChoice({ ...choice, commentId: e.target.value })
                  }
                >
                  <option value="">Choose one comment</option>
                  {comments.data
                    ?.filter((c) => c.taskId === choice.taskId)
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.body}
                      </option>
                    ))}
                </select>
              </label>
            )}
            {(mode === "assign" || mode === "create") && (
              <label>
                {mode === "assign" ? "Responsible bot" : "Proposed bot"}
                <select
                  className={control}
                  required={mode === "assign"}
                  disabled={!sources.data?.profiles.length}
                  value={choice.proposal}
                  onChange={(e) =>
                    setChoice({ ...choice, proposal: e.target.value })
                  }
                >
                  <option value="">
                    {sources.data?.profiles.length
                      ? mode === "create"
                        ? "None"
                        : "Choose a bot"
                      : "No available bot profiles"}
                  </option>
                  {sources.data?.profiles.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {(mode === "create" || mode === "link" || mode === "followup") && (
              <>
                {!!sources.data?.findings.length && (
                  <label>
                    Source
                    <select
                      className={control}
                      value={choice.watchId}
                      onChange={(e) =>
                        setChoice({
                          ...choice,
                          watchId: e.target.value,
                          selected: [],
                        })
                      }
                    >
                      <option value="">Manual reference</option>
                      {sources.data.findings.map((f) => (
                        <option key={f.watchId} value={f.watchId}>
                          {f.checks.map((c) => c.label).join(", ")} · {f.head}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {finding ? (
                  <fieldset>
                    <legend>Select references the team can read</legend>
                    {finding.checks.map((c) => (
                      <label
                        key={c.revision}
                        className="min-h-11 grid-cols-[auto_1fr] items-center"
                      >
                        <input
                          type="checkbox"
                          checked={choice.selected.includes(c.revision)}
                          onChange={(e) =>
                            setChoice({
                              ...choice,
                              selected: e.target.checked
                                ? [...choice.selected, c.revision]
                                : choice.selected.filter(
                                    (r) => r !== c.revision,
                                  ),
                            })
                          }
                        />
                        {c.label}
                      </label>
                    ))}
                  </fieldset>
                ) : (
                  <label>
                    Reference for the team
                    <Input
                      required
                      maxLength={240}
                      {...validation("reference")}
                      value={reference}
                      onChange={(e) => setReference(e.target.value)}
                    />
                    {feedback("reference")}
                  </label>
                )}
              </>
            )}
            {finding && !choice.selected.length && (
              <p>Select at least one check to review.</p>
            )}
            {mode === "link" && (
              <p>
                Only the reference is added. Title, assignee and comments stay
                unchanged.
              </p>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setOpen(false)}
              >
                Keep private
              </Button>
              <Button disabled={unavailable} type="submit">
                Review changes
              </Button>
            </div>
          </form>
        )}
        {preview && (
          <>
            <p>
              {preview.project} · {preview.key}
            </p>
            <p>Visible to {preview.audience.join(", ")}</p>
            <p>
              {mode === "create" ? "Assignee" : "Current assignee"} ·{" "}
              {preview.assignee}
              <br />
              Responsible bot · {preview.bot ?? "None"}
            </p>
            <p>
              Running attempts · {preview.running} · Open questions ·{" "}
              {preview.questions}
            </p>
            <dl>
              {preview.fields.map((f) => (
                <div key={f.label} className="my-2 whitespace-pre-wrap">
                  <dt className="font-medium">{f.label}</dt>
                  {f.before !== null && <dd>Before · {f.before}</dd>}
                  <dd>After · {f.after}</dd>
                </div>
              ))}
            </dl>
            {preview.hold && <p>{preview.hold}</p>}
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                variant="outline"
                onClick={() => {
                  set({ phase: "draft" });
                  setOpen(false);
                }}
              >
                Cancel
              </Button>
              <Button variant="outline" onClick={() => set({ phase: "draft" })}>
                Edit
              </Button>
              <Button
                disabled={!!preview.hold || unavailable}
                onClick={() => void accept(preview.request)}
              >
                {preview.label}
              </Button>
            </div>
          </>
        )}
        <div role="status">
          {sourceError
            ? errorMessage(sourceError)
            : decision.phase === "draft"
              ? decision.error
              : busy
                ? "Checking Work…"
                : decision.phase === "done"
                  ? decision.result.key +
                    " · " +
                    ({
                      link: "Reference linked",
                      takeover: "You are responsible",
                      assign: "Responsibility changed",
                      create: "Item created",
                    }[decision.result.action] ?? "Saved")
                  : decision.phase === "unknown"
                    ? "Outcome unknown. " + decision.reason
                    : decision.phase === "pending"
                      ? (decision.reason ?? "Transfer pending.")
                      : ""}
        </div>
        {decision.phase === "done" && (
          <Button
            onClick={() => {
              setOpen(false);
              clearResult();
              onView(decision.result.key);
            }}
          >
            View {decision.result.key}
          </Button>
        )}
        {decision.phase === "unknown" && (
          <Button onClick={() => void reconcile(decision.request)}>
            Reconcile this request
          </Button>
        )}
        {decision.phase === "pending" && (
          <Button
            onClick={() => void accept(decision.request, decision.taskId)}
          >
            Resume approved transfer
          </Button>
        )}
      </DialogContent>
    </Dialog>
  );
}

function ClosureDecision({
  detail,
  takeOver,
  close,
}: {
  detail: WorkItemDetail;
  takeOver: () => void;
  close: Props["onCloseAfterSettlement"];
}) {
  const [state, set] = useState<
    { phase: "ready" | "saving" } | { phase: "failed"; message: string }
  >({ phase: "ready" });

  const [open, setOpen] = useState(false);
  const saving = state.phase === "saving";
  const outstanding = detail.outstandingReviews ?? [];
  const blocked = !!outstanding.length || !!detail.responsibility?.pending;

  const closeTask = async () => {
    if (saving || blocked) return;
    set({ phase: "saving" });

    try {
      await close(detail.id);
      setOpen(false);
      set({ phase: "ready" });
    } catch (error) {
      set({ phase: "failed", message: errorMessage(error) });
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (saving) return;
        set({ phase: "ready" });
        setOpen(value);
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" className="pointer-coarse:min-h-11">
          Review closure for {detail.key}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] max-w-lg overflow-auto text-sm [overflow-wrap:anywhere] [&_button]:h-auto [&_button]:min-h-8 [&_button]:whitespace-normal pointer-coarse:[&_button]:min-h-11">
        <DialogTitle>Close {detail.key}?</DialogTitle>
        <DialogDescription>
          Closing marks the Work item Done. Merge and deployment evidence stay
          separate.
        </DialogDescription>
        {blocked ? (
          <ul>
            {outstanding.map((item) => (
              <li key={item.id}>{item.label}</li>
            ))}
          </ul>
        ) : (
          <p>No outstanding decisions. Work will check again before closing.</p>
        )}
        {state.phase === "failed" && <p role="alert">{state.message}</p>}
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            disabled={saving}
            onClick={() => setOpen(false)}
          >
            Keep open
          </Button>
          {detail.appProjectId &&
            detail.responsibility?.bot &&
            !detail.responsibility.pending && (
              <Button variant="outline" disabled={saving} onClick={takeOver}>
                Take over
              </Button>
            )}
          <Button disabled={saving || blocked} onClick={closeTask}>
            {saving ? "Checking settlement…" : "Close after settlement"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
