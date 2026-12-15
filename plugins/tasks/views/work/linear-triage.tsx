import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  linearChoices,
  reviewLinearWork,
  type LinearSource,
  type LinearReview,
  type LinearWork,
  type Directory,
} from "./linear-review.js";

type Trigger = "created" | "entered" | "assigned" | "mentioned";

export interface LinearRule {
  workspace: string;
  teams: string[];
  project: string;
  account: string;
  assignee: string;
  status: string;
  enabled: Trigger[];
}

const control =
  "h-auto whitespace-normal min-h-7 min-w-0 max-w-full rounded-md text-sm pointer-coarse:min-h-11 focus-visible:outline-2 focus-visible:outline-foreground";

const select = control + " border border-border bg-background px-2";

const pane = "grid min-w-0 gap-3 text-sm [overflow-wrap:anywhere]";

function triggers(rule: LinearRule) {
  return {
    created: "Issue created",
    entered: "Enters " + rule.status,
    assigned: "Assigned to " + rule.assignee,
    mentioned: "Direct mention of " + rule.account,
  };
}

type Evidence = {
  identifier: string;
  previous: string | null;
  current: string;
  team: string;
  actor: string | null;
  evidenceAt: string;
  assignee: string;
  kind: Trigger;
  url: string;
};

export type Triage =
  | { state: "baseline" }
  | { state: "unavailable" | "frozen" }
  | { state: "history" | "actor"; evidence: Evidence }
  | {
      state: "draft";
      evidence: Evidence;
      body: string;
      source: LinearSource;
      directory: Directory;
    };

type Props = {
  rule: LinearRule;
  triage: Triage;
  refresh: () => Promise<void>;
  work: LinearWork | null;
};

type Phase =
  | { state: "private"; message?: string }
  | { state: "loading" }
  | {
      state: "review" | "saving" | "unknown" | "checking";
      review: LinearReview;
    }
  | { state: "complete"; key: string; kind: "link" | "create" };

function Publish({
  draft,
  work,
}: {
  draft: Extract<Triage, { state: "draft" }>;
  work: LinearWork;
}) {
  const { projects, tasks } = linearChoices(
    draft.directory,
    draft.source.appProjectId,
  );

  const [projectId, project] = useState(
    projects.length === 1 ? projects[0]!.id : "",
  );

  const [target, selectTarget] = useState("");
  const [phase, set] = useState<Phase>({ state: "private" });
  const heading = useRef<HTMLHeadingElement>(null);
  const origin = useRef<HTMLButtonElement>(null);
  const previous = useRef(phase.state);
  const options = tasks.filter((t) => t.projectId === projectId);
  const existing = options.find((t) => t.id === target);
  const match = options.find((t) => t.key === draft.source.identifier);
  const create = target === "new";

  const valid =
    projects.some((p) => p.id === projectId) && (create || !!existing);

  useEffect(() => {
    if (
      phase.state === "review" ||
      phase.state === "unknown" ||
      phase.state === "complete"
    )
      heading.current?.focus();

    if (phase.state === "private" && previous.current !== "private")
      origin.current?.focus();
    previous.current = phase.state;
  }, [phase.state]);

  const stale = () =>
    set({
      state: "private",
      message:
        "The issue or Work destination changed. Review the current values.",
    });

  async function review() {
    if (!valid) return;
    set({ state: "loading" });

    try {
      const result = await reviewLinearWork(work, draft.source, {
        projectId,
        taskId: create ? null : target,
      });

      if (!result) return stale();
      set({ state: "review", review: result });
    } catch {
      set({
        state: "private",
        message: "Review unavailable. Check access to Linear and Work.",
      });
    }
  }

  async function confirm(review: LinearReview, check: boolean) {
    set({ state: check ? "checking" : "saving", review });

    try {
      if (check) {
        const receipt = await review.receipt();

        if (receipt.state === "draft") return stale();

        if (receipt.state !== "complete")
          return set({ state: "unknown", review });

        return set({
          state: "complete",
          key: receipt.result.key,
          kind: review.kind,
        });
      }

      const result = await review.accept();

      if (!result) return stale();
      set({ state: "complete", key: result.key, kind: review.kind });
    } catch {
      set({ state: "unknown", review });
    }
  }

  if (phase.state === "complete")
    return (
      <div>
        <h3 ref={heading} tabIndex={-1}>
          {phase.kind === "link" ? "Linked in Work" : "Created in Work"} ·{" "}
          {phase.key}
        </h3>
        <p>The draft stayed private. Nothing was posted to Linear.</p>
      </div>
    );

  if (!projects.length)
    return (
      <p>Link a Work project to this assignment before sharing a reference.</p>
    );

  if ("review" in phase) {
    const { preview, kind } = phase.review;
    const uncertain = phase.state === "unknown" || phase.state === "checking";
    const cancel = () => set({ state: "private" });

    return (
      <section
        aria-label="Work field review"
        className={pane}
        onKeyDown={(event) => {
          if (event.key === "Escape" && phase.state === "review") {
            event.stopPropagation();
            cancel();
          }
        }}
      >
        <h3 ref={heading} tabIndex={-1}>
          {uncertain ? "Work receipt unconfirmed" : preview.label}
        </h3>
        <p>
          {preview.project} · Visible to {preview.audience.join(", ")}
        </p>
        <dl>
          {preview.fields.map((field) => (
            <div key={field.label}>
              <dt className="font-medium">{field.label}</dt>
              <dd>{field.after}</dd>
            </div>
          ))}
        </dl>
        {kind === "link" && (
          <p>Keep the title, comments and assignee ({preview.assignee}).</p>
        )}
        <p>Exclude the draft and private evidence. Linear stays unchanged.</p>
        {preview.hold && <p role="status">{preview.hold}</p>}
        {uncertain && (
          <p role="status">
            Check the existing request before making any more changes.
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button
            className={control}
            disabled={
              !!preview.hold ||
              phase.state === "saving" ||
              phase.state === "checking"
            }
            onClick={() => void confirm(phase.review, uncertain)}
          >
            {uncertain ? "Check Work receipt" : preview.label}
          </Button>
          {!uncertain && (
            <Button
              className={control}
              variant="outline"
              disabled={phase.state === "saving"}
              onClick={cancel}
            >
              Keep private
            </Button>
          )}
        </div>
      </section>
    );
  }

  return (
    <div className={pane}>
      <label className="grid gap-1">
        Work project
        <select
          className={select}
          value={projectId}
          disabled={phase.state === "loading"}
          onChange={(event) => {
            project(event.target.value);
            selectTarget("");
          }}
        >
          <option value="">Select a project</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      {match && !target && (
        <p>
          Possible match · {match.key} · {match.title}
        </p>
      )}
      <label className="grid gap-1">
        Work item
        <select
          className={select}
          value={target}
          disabled={!projectId || phase.state === "loading"}
          onChange={(event) => selectTarget(event.target.value)}
        >
          <option value="">Choose an existing item or create one</option>
          {options.map((task) => (
            <option key={task.id} value={task.id}>
              {task.key} · {task.title}
            </option>
          ))}
          <option value="new">Create a new item</option>
        </select>
      </label>
      {existing && (
        <p>
          {existing.key} · {existing.title}
        </p>
      )}
      <Button
        className={control}
        ref={origin}
        disabled={!valid || phase.state === "loading"}
        onClick={() => void review()}
      >
        {create ? "Review new item" : "Review link"}
      </Button>
      <span role="status">
        {phase.state === "private"
          ? phase.message
          : "Checking the destination…"}
      </span>
    </div>
  );
}

export function LinearTriage({ rule, triage, refresh, work }: Props) {
  const [refreshing, set] = useState<"idle" | "loading" | "failed">("idle");
  const evidence = "evidence" in triage ? triage.evidence : null;

  const messages = {
    baseline: "Baseline saved. Existing issues did not start work.",
    unavailable: "Linear reads unavailable. Check connection access.",
    frozen: "The issue or assignment changed. Private work is on hold.",
    actor: "The actor could not be verified. Triage is on hold.",
    history:
      "Earlier status unavailable. Seeing the same status again cannot confirm a move.",
    draft: "Private triage draft",
  };

  return (
    <section className={pane} aria-label="Linear triage">
      <strong>
        {rule.workspace} · {rule.project} · Reading as {rule.account}
      </strong>
      <p>{rule.enabled.map((kind) => triggers(rule)[kind]).join(" · ")}</p>
      {evidence && (
        <div>
          <a
            href={evidence.url}
            className="inline-flex min-h-7 items-center underline pointer-coarse:min-h-11"
            target="_blank"
            rel="noreferrer"
          >
            {evidence.identifier}
          </a>{" "}
          · {evidence.team} · Assigned to {evidence.assignee}
          <p>{triggers(rule)[evidence.kind]}</p>
          <p>
            {evidence.kind === "entered"
              ? (evidence.previous ?? "Earlier status unknown") + " → "
              : null}
            {evidence.current}
          </p>
          <p>
            {evidence.actor ?? "Actor unknown"} ·{" "}
            <time dateTime={evidence.evidenceAt}>{evidence.evidenceAt}</time>
          </p>
        </div>
      )}
      <p role="status">
        {refreshing === "failed"
          ? "Refresh failed. Check Linear access."
          : messages[triage.state]}
      </p>
      {triage.state === "draft" ? (
        <>
          <p className="whitespace-pre-wrap">{triage.body}</p>
          <p>Only you can see this draft. No Linear reply will be sent.</p>
          {work ? (
            <Publish
              key={JSON.stringify(triage.source)}
              draft={triage}
              work={work}
            />
          ) : (
            <p>Work is unavailable. The draft stays private.</p>
          )}
        </>
      ) : (
        <Button
          variant="outline"
          className={control}
          disabled={refreshing === "loading"}
          onClick={async () => {
            set("loading");

            try {
              await refresh();
              set("idle");
            } catch {
              set("failed");
            }
          }}
        >
          {triage.state === "history"
            ? "Verify issue history"
            : "Refresh Linear access"}
        </Button>
      )}
    </section>
  );
}
