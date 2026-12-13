import { useEffect, useRef, useState } from "react";
import {
  useComposer,
  experimental_useAppNavigate,
  experimental_useSidebarThreads,
  useRpc,
  useSdk,
  useRealtime,
  useRealtimeConnectionState,
  experimental_useAppContext,
  type ComposerCustomization,
  type PluginThreadPanelProps,
} from "@omnyo/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  recipeCatalog,
  recipeFor,
  recipePackage,
  starterIds,
  type Artifact,
  type Capability,
} from "./bot-recipes.js";
import { sourceLabels } from "./recipe-evidence.js";
import { parseWorkProof } from "./bot-suggestion-inbox.js";
import { tryExample } from "./recipe-examples.js";
import type { RecipeRequest, Recipes } from "./recipe-service.js";
import type { recipeContract } from "./recipe-rpc.js";
import type { DocsReview } from "./recipe-docs.js";
import type { HomeSelection } from "./bot-home-contract.js";
import { picked } from "../bot-home-picker.js";

type Choice = { label: string; request: RecipeRequest };

type Source = { request: RecipeRequest; review: string };

type Draft = {
  name: string;
  role: string;
  recipeId: number;
  version: number;
  source: { kind: "package"; text: string };
};

export type RecipeControls = {
  revision: string;
  choices: Choice[];
  recipes: Recipes;
  create: (draft: Draft) => void;
  reviewWork?: (source: Source) => void;
  docs?: {
    review: (source: Source) => Promise<DocsReview>;
    approve: (
      source: Source,
      review: DocsReview,
      reconcileOnly: boolean,
    ) => Promise<"confirmed" | "unconfirmed">;
  };
};

export function recipeClient(
  rpc: ReturnType<typeof useRpc<typeof recipeContract>>,
  target?: { vaultId: string; path: string },
): Pick<RecipeControls, "recipes" | "docs"> {
  return {
    recipes: {
      preview: (request) => rpc.call("bot_recipe_preview", request),
      runOnce: (request, review) =>
        rpc.call("bot_recipe_run_once", { request, review }),
      reopen: (request, review) =>
        rpc.call("bot_recipe_result", { request, review }),
      saveDisabled: (request, review) =>
        rpc.call("bot_recipe_save_disabled", { request, review }),
      bindingStatus: (request) => rpc.call("bot_recipe_binding", request),
    },
    docs: target
      ? {
          review: (source) =>
            rpc.call("bot_recipe_docs_review", { ...source, target }),
          approve: (source, review, reconcileOnly) =>
            rpc.call("bot_recipe_docs_proposal", {
              ...source,
              target,
              digest: review.digest,
              action: reconcileOnly ? "reconcile" : "approve",
            }),
        }
      : undefined,
  };
}

export function starterDraft(recipeId: number): Draft {
  const manifest = recipePackage(recipeId);

  return {
    recipeId,
    version: manifest.revision,
    name: manifest.profile.name,
    role: manifest.profile.role,
    source: { kind: "package", text: JSON.stringify(manifest) },
  };
}

const label = (s: Capability) =>
  s === "simple-notes"
    ? "Docs for reviewed proposals"
    : (sourceLabels[s] ?? "Unsupported source");

const fields =
  "min-h-8 max-sm:min-h-11 pointer-coarse:min-h-11 w-full min-w-0 rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-2 focus-visible:outline-ring";

function Result({
  artifact,
  example = false,
}: {
  artifact: Artifact;
  example?: boolean;
}) {
  return (
    <div className="space-y-2 border-l border-border pl-3">
      <h4 className="font-medium">
        {example ? "Example · local data" : "Private result"}
      </h4>
      {artifact.status === "empty" && <p>No matching evidence.</p>}
      {artifact.status === "partial" && (
        <p>Incomplete evidence. The last successful period stays unchanged.</p>
      )}
      {artifact.omitted.map((reason) => (
        <p key={reason}>{reason}</p>
      ))}
      {artifact.sections.map((section) => (
        <section key={section.title}>
          <h5 className="font-medium">{section.title}</h5>
          {section.claims.length === 0 && <p>No matching evidence.</p>}
          {section.claims.map((claim, i) => (
            <p key={i}>
              {claim.text}
              {!example &&
                claim.citations.map((index) => {
                  const source = artifact.sources[index]!;

                  return (
                    <a
                      className="ml-1 inline-block min-h-7 underline focus-visible:outline-2 max-sm:min-h-11 pointer-coarse:min-h-11"
                      key={index}
                      href={source.link}
                    >
                      {label(source.source)} · {source.id} @ {source.revision}
                    </a>
                  );
                })}
            </p>
          ))}
        </section>
      ))}
    </div>
  );
}

type Stage =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "blocked"; message: string }
  | { kind: "review"; source: Source; artifact: Artifact }
  | { kind: "submitting" }
  | { kind: "unknown"; source: Source; effect: "run" | "bind" }
  | { kind: "saved" }
  | { kind: "result"; source: Source; artifact: Artifact }
  | { kind: "proposal"; source: Source; review: DocsReview; uncertain: boolean }
  | { kind: "proposed" };

function stageMessage(stage: Stage) {
  switch (stage.kind) {
    case "idle":
      return "";
    case "checking":
      return "Checking access…";
    case "submitting":
      return "Checking receipt…";
    case "saved":
      return "Starter saved · Disabled. No schedule.";
    case "unknown":
      return "Outcome unconfirmed. Check the original receipt.";
    case "blocked":
      return stage.message;
    case "review":
      return "Review the selected inputs.";
    case "result":
      return "Private result saved.";
    case "proposed":
      return "Docs proposal created. The document is unchanged.";
    case "proposal":
      return stage.uncertain
        ? "Proposal unconfirmed. Check its receipt."
        : "Review the exact Docs proposal.";
  }
}

function ManualReview({
  choice,
  controls,
  prepare,
}: {
  choice: Choice;
  controls: Pick<RecipeControls, "recipes" | "docs" | "reviewWork">;
  prepare?: (input: RecipeRequest) => Promise<RecipeRequest>;
}) {
  const { request } = choice;
  const entry = recipeFor(request.recipeId, request.version);
  const [stage, setStage] = useState<Stage>({ kind: "idle" });
  const busy = stage.kind === "checking" || stage.kind === "submitting";
  const heading = useRef<HTMLHeadingElement>(null);
  const previewButton = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);

  function cancel() {
    restoreFocus.current = true;
    setStage({ kind: "idle" });
  }

  useEffect(() => {
    if (stage.kind === "idle" && restoreFocus.current) {
      restoreFocus.current = false;
      previewButton.current?.focus();
    }

    if (!busy && stage.kind !== "idle") heading.current?.focus();
  }, [stage, busy]);

  async function preview() {
    setStage({ kind: "checking" });

    try {
      const selected = prepare ? await prepare(request) : request;
      const result = await controls.recipes.preview(selected);

      if (result.kind === "blocked") {
        setStage({
          kind: "blocked",
          message:
            "Missing access · " +
            result.missing.map(label).join(", ") +
            ". Review this assignment.",
        });

        return;
      }

      setStage({
        kind: "review",
        source: { request: selected, review: result.digest },
        artifact: result.artifact,
      });
    } catch {
      setStage({
        kind: "blocked",
        message: "Inputs unavailable. Check access and preview again.",
      });
    }
  }

  async function submit(
    source: Source,
    effect: "run" | "bind",
    recover = false,
  ) {
    setStage({ kind: "submitting" });

    try {
      if (effect === "bind") {
        const saved = recover
          ? await controls.recipes.bindingStatus(source.request)
          : await controls.recipes.saveDisabled(source.request, source.review);

        setStage(
          saved ? { kind: "saved" } : { kind: "unknown", source, effect },
        );
      } else {
        const operation = recover
          ? controls.recipes.reopen
          : controls.recipes.runOnce;

        const artifact = await operation(source.request, source.review);
        setStage(
          artifact
            ? { kind: "result", source, artifact }
            : { kind: "unknown", source, effect },
        );
      }
    } catch {
      setStage({ kind: "unknown", source, effect });
    }
  }

  async function reviewDocs(source: Source) {
    if (!controls.docs) return;
    setStage({ kind: "checking" });

    try {
      setStage({
        kind: "proposal",
        source,
        review: await controls.docs.review(source),
        uncertain: false,
      });
    } catch {
      setStage({
        kind: "blocked",
        message:
          "Check the Docs audience and choose an unchanged page without an existing proposal. Your private result is saved.",
      });
    }
  }

  async function approveDocs(step: Extract<Stage, { kind: "proposal" }>) {
    if (!controls.docs) return;
    setStage({ kind: "submitting" });

    try {
      const status = await controls.docs.approve(
        step.source,
        step.review,
        step.uncertain,
      );

      setStage(
        status === "confirmed"
          ? { kind: "proposed" }
          : { ...step, uncertain: true },
      );
    } catch {
      setStage({ ...step, uncertain: true });
    }
  }

  const window =
    stage.kind === "review" || stage.kind === "result"
      ? stage.artifact.window
      : request.window;

  return (
    <div
      className="space-y-2"
      onKeyDown={(event) => {
        if (
          event.key === "Escape" &&
          (stage.kind === "review" ||
            (stage.kind === "proposal" && !stage.uncertain))
        ) {
          event.stopPropagation();
          event.preventDefault();
          cancel();
        }
      }}
    >
      <h4 ref={heading} tabIndex={-1} className="font-medium">
        {choice.label}
      </h4>
      <p>
        {request.scope.projectId} · Private to {request.scope.ownerId} · Manual
        · No model calls
      </p>
      <p>
        {window.kind === "selection"
          ? prepare
            ? "Selected input"
            : window.subjects.join(", ")
          : new Date(window.from).toISOString() +
            " to " +
            new Date(window.through).toISOString()}
      </p>
      <p role="status">{stageMessage(stage)}</p>
      {(stage.kind === "idle" || stage.kind === "blocked") && (
        <Button
          type="button"
          ref={previewButton}
          onClick={() => void preview()}
        >
          Preview inputs
        </Button>
      )}
      {stage.kind === "review" && (
        <>
          <p>
            {stage.artifact.sources.length} sources · {entry.output}
          </p>
          {stage.source.request.report && <Result artifact={stage.artifact} />}
          {stage.artifact.sources.map((s, i) => (
            <p key={i}>
              {label(s.source)} · {s.id} @ {s.revision} ·{" "}
              {new Date(s.at).toISOString()}
            </p>
          ))}
          {stage.artifact.omitted.map((s) => (
            <p key={s}>Omitted · {s}</p>
          ))}
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              onClick={() => void submit(stage.source, "run")}
            >
              Use once
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => void submit(stage.source, "bind")}
            >
              Add to existing bot · Disabled
            </Button>
            <Button type="button" variant="ghost" onClick={cancel}>
              Cancel
            </Button>
          </div>
        </>
      )}
      {stage.kind === "unknown" && (
        <Button
          type="button"
          variant="outline"
          onClick={() => void submit(stage.source, stage.effect, true)}
        >
          Check receipt
        </Button>
      )}
      {stage.kind === "result" && (
        <>
          <Result artifact={stage.artifact} />
          {entry.destination === "Docs" &&
            stage.artifact.status === "complete" &&
            (controls.docs ? (
              <Button
                type="button"
                variant="outline"
                onClick={() => void reviewDocs(stage.source)}
              >
                Review Docs proposal
              </Button>
            ) : (
              <p>Docs review unavailable. The draft stays private.</p>
            ))}
          {entry.destination === "Work" &&
            stage.artifact.status === "complete" &&
            (controls.reviewWork ? (
              <Button
                type="button"
                variant="outline"
                onClick={() => controls.reviewWork?.(stage.source)}
              >
                Review Work draft
              </Button>
            ) : (
              <p>Work review unavailable. The draft stays private.</p>
            ))}
        </>
      )}
      {stage.kind === "proposal" && (
        <>
          <h4>Share a proposal with {stage.review.audience}</h4>
          <p>
            {stage.review.payload.vaultId} · {stage.review.payload.path} ·{" "}
            {stage.review.payload.expectedSha256} · No current proposal
          </p>
          <pre className="whitespace-pre-wrap">
            {stage.review.payload.content}
          </pre>
          <Button type="button" onClick={() => void approveDocs(stage)}>
            {stage.uncertain
              ? "Check proposal receipt"
              : "Submit Docs proposal"}
          </Button>
          {!stage.uncertain && (
            <Button type="button" variant="ghost" onClick={cancel}>
              Cancel proposal
            </Button>
          )}
        </>
      )}
    </div>
  );
}

export function StarterExample({ id }: { id: number }) {
  const result = tryExample(id);

  return result.kind === "example" ? (
    <Result example artifact={result.artifact} />
  ) : null;
}

export function starterRoute(recipeId: number, version: number) {
  return "starter-" + recipeId + "-v" + version;
}

export function starterSeed(route: string) {
  const match = recipeCatalog.find(
    (r) => !r.unavailable && starterRoute(r.id, r.version) === route,
  );

  if (!match) return null;
  const { name, role, recipeId, version } = starterDraft(match.id);

  return { name, role, starter: { recipeId, version } };
}

type Target = { label: string; scope: RecipeRequest["scope"] };

type Selection = { label: string; subject: string };

type ProjectStep =
  | { kind: "start" }
  | { kind: "loading" }
  | { kind: "held"; message: string }
  | { kind: "assign"; targets: Target[] }
  | {
      kind: "inputs";
      target: Target;
      checks: Selection[];
      work?: RecipeRequest["work"];
      choice?: Choice;
    };

type ProjectProps = {
  projectId: string;
  id: number;
  selection?: HomeSelection;
};

function ProjectInputs({ projectId, id, selection }: ProjectProps) {
  const [reporter, setReporter] = useState("");
  const rpc = useRpc<typeof recipeContract>();
  const sdk = useSdk();
  const entry = recipeFor(id, 1);
  const [step, setStep] = useState<ProjectStep>({ kind: "start" });
  const pending = useRef(false);
  const writing = id === 129 || id === 130 || id === 133;
  const selectWork = writing || id === 135;
  const [vault, setVault] = useState("personal");
  const [path, setPath] = useState("");

  const note =
    writing && vault.trim() && path.trim()
      ? { vaultId: vault.trim(), path: path.trim() }
      : undefined;

  async function load(target?: Target) {
    if (pending.current) return;
    pending.current = true;
    setStep({ kind: "loading" });

    try {
      if (!target) {
        const targets = await rpc.call("bot_recipe_assignments", { projectId });
        setStep(
          targets.length > 0
            ? { kind: "assign", targets }
            : {
                kind: "held",
                message: "Enable an assignment for this project in Bots first.",
              },
        );

        return;
      }

      if (id === 138 && selection) {
        setStep({
          kind: "inputs",
          target,
          checks: [],
          choice: {
            label: "Selected message " + selection.messageId,
            request: {
              scope: target.scope,
              recipeId: id,
              version: 1,
              operationId: crypto.randomUUID(),
              window: { kind: "selection", subjects: [selection.digest] },
            },
          },
        });

        return;
      }

      if (selectWork) {
        const work = await workProof(target.scope);

        const checks = await rpc.call("bot_recipe_work_inputs", {
          scope: target.scope,
          work,
          recipeId: id,
        });

        setStep(
          checks.length
            ? { kind: "inputs", target, checks, work }
            : {
                kind: "held",
                message:
                  id === 130
                    ? "No visible Work requirements for this project."
                    : "No verified merged pull requests linked to Work.",
              },
        );

        return;
      }

      const checks =
        entry.window === "selection"
          ? await rpc.call("bot_recipe_checks", { scope: target.scope })
          : [];

      setStep(
        entry.window === "selection" && !checks.length
          ? {
              kind: "held",
              message:
                "No current checks. Review the assignment’s GitHub check access in Bots.",
            }
          : { kind: "inputs", target, checks },
      );
    } catch {
      setStep({
        kind: "held",
        message:
          "Project inputs unavailable. Review access in Bots and try again.",
      });
    } finally {
      pending.current = false;
    }
  }

  async function workProof({
    profileId,
    assignmentId,
    generation,
  }: RecipeRequest["scope"]) {
    return sdk.plugins.callRpc({
      pluginId: "tasks",
      method: "botEvidenceSlice",
      input: { profileId, projectId, assignmentId, generation },
      outputSchema: { parse: parseWorkProof },
    });
  }

  async function prepare(request: RecipeRequest) {
    if (selection && id === 138)
      return { ...request, report: { selection, reporter: reporter.trim() } };

    if (selectWork) {
      if (step.kind !== "inputs" || !step.work)
        throw new Error("Choose a Work item.");

      if (!writing) return { ...request, work: step.work };

      if (!note) throw new Error("Choose an existing Docs page.");

      return { ...request, document: note, work: step.work };
    }

    if (!entry.required.includes("work")) return request;

    return { ...request, work: await workProof(request.scope) };
  }

  function select(value: string) {
    if (step.kind !== "inputs") return;
    const check = step.checks.find((row) => row.subject === value);
    const through = Date.now();

    const window: RecipeRequest["window"] | null =
      entry.window === "period"
        ? ["1", "7", "30"].includes(value)
          ? {
              kind: "period",
              from: through - Number(value) * 86400000,
              through,
            }
          : null
        : check
          ? { kind: "selection", subjects: [check.subject] }
          : null;

    const choice = window
      ? {
          label: check?.label ?? step.target.label,
          request: {
            scope: step.target.scope,
            operationId: crypto.randomUUID(),
            version: 1 as const,
            recipeId: id,
            window,
          },
        }
      : undefined;

    setStep({ ...step, choice });
  }

  if (step.kind === "loading")
    return <p role="status">Checking project access…</p>;

  if (step.kind === "start" || step.kind === "held")
    return (
      <>
        {step.kind === "held" && <p role="status">{step.message}</p>}
        <Button type="button" onClick={() => void load()}>
          {step.kind === "held" ? "Try again" : "Use project data"}
        </Button>
      </>
    );

  return (
    <div className="space-y-2">
      {step.kind === "assign" ? (
        <label className="block">
          Project assignment
          <select
            className={fields}
            defaultValue=""
            onChange={(event) => {
              const target = step.targets.find(
                (item) => item.scope.assignmentId === event.target.value,
              );

              if (target) void load(target);
            }}
          >
            <option value="">Choose an assignment</option>
            {step.targets.map(({ scope, label }) => (
              <option key={scope.assignmentId} value={scope.assignmentId}>
                {label} · {projectId}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <>
          <p>
            {step.target.label} · {projectId}
          </p>
          {selection ? (
            <label className="block">
              Reported by
              <Input
                value={reporter}
                maxLength={256}
                onChange={(event) => setReporter(event.target.value)}
              />
            </label>
          ) : (
            <label className="block">
              {selectWork
                ? id === 130
                  ? "Work requirement"
                  : "Linked change"
                : entry.window === "selection"
                  ? "Current check"
                  : "First period"}
              <select
                key={entry.window}
                className={fields}
                defaultValue=""
                onChange={(event) => select(event.target.value)}
              >
                <option value="">Choose inputs</option>
                {entry.window === "selection"
                  ? step.checks.map((check) => (
                      <option key={check.subject} value={check.subject}>
                        {check.label}
                      </option>
                    ))
                  : [1, 7, 30].map((days) => (
                      <option key={days} value={days}>
                        {days === 1
                          ? "Last 24 hours"
                          : "Last " + String(days) + " days"}
                      </option>
                    ))}
              </select>
            </label>
          )}
          {entry.window === "period" && (
            <p>After the first run, start at the last successful period.</p>
          )}
          {writing && step.choice && (
            <fieldset className="space-y-2">
              <legend>Existing Docs page</legend>
              <label className="block">
                Vault ID
                <Input
                  value={vault}
                  onChange={(e) => setVault(e.target.value)}
                />
              </label>
              <label className="block">
                Page path
                <Input
                  placeholder="guide.md"
                  value={path}
                  onChange={(e) => setPath(e.target.value)}
                />
              </label>
              <p>
                Preview reads this page and the selected Work item. Sharing a
                proposal needs a separate review.
              </p>
            </fieldset>
          )}
          {step.choice &&
            (!selection || reporter.trim()) &&
            (!writing || note) && (
              <ManualReview
                key={JSON.stringify([
                  step.choice.request.operationId,
                  note,
                  reporter,
                ])}
                choice={step.choice}
                prepare={prepare}
                controls={recipeClient(rpc, note)}
              />
            )}
        </>
      )}
      <Button
        type="button"
        variant="ghost"
        onClick={() => setStep({ kind: "start" })}
      >
        Clear selection
      </Button>
    </div>
  );
}

function ProjectStarter(props: ProjectProps) {
  const connection = useRealtimeConnectionState();
  const [epoch, reset] = useState(0);
  const [visible, show] = useState(!document.hidden);
  useEffect(() => {
    const update = () => show(!document.hidden);
    document.addEventListener("visibilitychange", update);

    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  useRealtime("automations", () => reset((n) => n + 1));
  useRealtime("bot-suggestions-changed", () => reset((n) => n + 1));

  if (!visible || connection !== "connected")
    return <p role="status">Reconnect to use project data.</p>;

  return <ProjectInputs key={epoch} {...props} />;
}

function OpenStarter({
  id,
  projectId,
  close,
}: {
  id: number;
  projectId?: string;
  close?: () => void;
}) {
  const navigate = experimental_useAppNavigate();
  const draft = starterDraft(id);

  return (
    <Button
      type="button"
      variant="outline"
      onClick={() => {
        navigate.toPluginPanel("automations", {
          subPath:
            "new-bot/" +
            starterRoute(id, draft.version) +
            (projectId ? "/" + encodeURIComponent(projectId) : ""),
        });
        close?.();
      }}
    >
      Create bot · Review disabled draft
    </Button>
  );
}

function Entry({
  projectId,
  id,
  controls,
  close,
}: {
  id: number;
  projectId?: string;
  controls?: RecipeControls;
  close?: () => void;
}) {
  const entry = recipeFor(id, 1);
  const [example, setExample] = useState(false);
  const [selected, select] = useState("");

  const choices =
    controls?.choices.filter(
      (c) => c.request.recipeId === id && c.request.version === entry.version,
    ) ?? [];

  const choice = choices.find(
    (item) => JSON.stringify(item.request) === selected,
  );

  const missing = entry.required.filter(
    (capability) =>
      entry.destination !== "Docs" &&
      id !== 135 &&
      ![
        "work",
        "questions",
        "waits",
        "github.checks.read",
        "github.diff.read",
      ].includes(capability),
  );

  if (entry.unavailable)
    return <p role="status">{entry.unavailable} Choose another starter.</p>;

  return (
    <div className="space-y-2">
      {id === 116 && (
        <p>
          Choose a current check on a watched pull request. Allow manual PR
          review in Bots to check changed files for merge markers. Other changes
          need manual review.
        </p>
      )}
      <p>{entry.output}</p>
      <p>
        Required · {entry.required.map(label).join(", ")} ·{" "}
        {entry.window === "selection" ? "Selected items" : "Explicit period"}
      </p>
      {entry.optional.length > 0 && (
        <p>Optional · {entry.optional.map(label).join(", ")}</p>
      )}
      <p>Private · Manual · No schedule or model use</p>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          aria-expanded={example}
          onClick={() => setExample(!example)}
        >
          {example ? "Hide example" : "Try example"}
        </Button>
        {controls ? (
          <Button
            type="button"
            variant="outline"
            onClick={() => controls.create(starterDraft(id))}
          >
            Create bot · Review disabled draft
          </Button>
        ) : (
          <OpenStarter id={id} projectId={projectId} close={close} />
        )}
      </div>
      {example && <StarterExample id={id} />}
      {choices.length > 0 ? (
        <label className="block">
          Assignment and inputs
          <select
            value={choice ? selected : ""}
            className={fields}
            onChange={(event) => select(event.target.value)}
          >
            <option value="">Choose an eligible assignment</option>
            {choices.map((item) => (
              <option
                key={item.request.operationId}
                value={JSON.stringify(item.request)}
              >
                {item.label} · {item.request.scope.projectId}
              </option>
            ))}
          </select>
        </label>
      ) : !controls && id === 138 ? (
        <p>Select the issue in a chat message and choose Draft a bug report.</p>
      ) : !controls && missing.length ? (
        <p>
          Example and draft only. Missing project inputs ·{" "}
          {missing.map(label).join(", ")}.
        </p>
      ) : !controls && projectId ? (
        <ProjectStarter key={projectId} projectId={projectId} id={id} />
      ) : (
        <p>
          Choose a project and review a compatible assignment in Bots to use
          your data.
        </p>
      )}
      {choice && controls && (
        <ManualReview key={selected} choice={choice} controls={controls} />
      )}
    </div>
  );
}

export function StarterCatalog() {
  const { projects, status } = experimental_useSidebarThreads();
  const [selected, select] = useState("");

  const project =
    status === "ready" ? projects.find((p) => p.id === selected) : undefined;

  return (
    <div className="space-y-2">
      <label className="block text-sm">
        Project for starter
        <select
          className={fields}
          value={project?.id ?? ""}
          disabled={status !== "ready"}
          onChange={(e) => select(e.target.value)}
        >
          <option value="">Examples only</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      {status !== "ready" && (
        <p role="status">
          {status === "loading"
            ? "Checking projects…"
            : "Reconnect to choose a project."}
        </p>
      )}
      <RecipeChooser projectId={project?.id} />
    </div>
  );
}

export function RecipeChooser({
  projectId,
  controls,
  initialId = 116,
  close,
}: {
  controls?: RecipeControls;
  projectId?: string;
  initialId?: number;
  close?: () => void;
}) {
  const [query, search] = useState("");
  const [selected, select] = useState(initialId);

  const matches = recipeCatalog.filter((r) =>
    [r.title, r.id, ...r.required.map(label), ...r.optional.map(label)]
      .join(" ")
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );

  const entry = matches.find((r) => r.id === selected) ?? matches[0];

  return (
    <section
      aria-label="Starter recipes"
      className="min-w-0 space-y-3 text-sm text-foreground [overflow-wrap:anywhere] [&_button]:max-w-full [&_button]:whitespace-normal [&_button]:h-auto [&_button]:min-h-7 [&_button]:py-1 max-sm:[&_button]:min-h-11 pointer-coarse:[&_button]:min-h-11"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();

        if (
          event.target instanceof HTMLInputElement ||
          event.target instanceof HTMLSelectElement
        )
          return;
        event.preventDefault();
        close?.();
      }}
    >
      <h3 className="font-medium">Starter recipes</h3>
      <div className="flex flex-wrap gap-1">
        {Object.entries(starterIds).map(([name, id]) => (
          <Button
            type="button"
            key={id}
            aria-pressed={entry?.id === id}
            variant="ghost"
            onClick={() => {
              search("");
              select(id);
            }}
          >
            {name}
          </Button>
        ))}
      </div>
      <label className="block">
        Search starters
        <Input
          type="search"
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              event.stopPropagation();
            }
          }}
          className={fields}
          value={query}
          onChange={(event) => search(event.target.value)}
        />
      </label>
      {entry ? (
        <>
          <label className="block">
            Starter
            <select
              className={fields}
              value={entry.id}
              onChange={(event) => select(Number(event.target.value))}
            >
              {matches.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.title}
                  {r.unavailable ? " · Unavailable" : ""}
                </option>
              ))}
            </select>
          </label>
          <Entry
            projectId={projectId}
            key={entry.id + ":" + (controls?.revision ?? "sample")}
            id={entry.id}
            controls={controls}
            close={close}
          />
        </>
      ) : (
        <p role="status">No matching starters. Try another name or source.</p>
      )}
      {close && (
        <Button type="button" variant="ghost" onClick={close}>
          Close starters
        </Button>
      )}
    </section>
  );
}

export function ReportPanel(props: PluginThreadPanelProps) {
  const { projectId, threadId } = experimental_useAppContext();
  const selection = picked(props);

  if (!projectId || threadId !== props.threadId || !selection)
    return <p role="status">Select the report in a message in this project.</p>;

  return (
    <section className="min-w-0 space-y-3 p-3 text-sm [overflow-wrap:anywhere]">
      <h3>Bug intake</h3>
      <p>
        Preview the selected excerpt and reporter before saving a private draft.
        Nothing goes to Work.
      </p>
      <ProjectStarter
        key={JSON.stringify([projectId, selection])}
        projectId={projectId}
        id={138}
        selection={selection}
      />
    </section>
  );
}

function StarterPopup() {
  const composer = useComposer();
  const { projectId, threadId } = experimental_useAppContext();

  const inContext =
    composer.scope.kind !== "thread" || composer.scope.threadId === threadId;

  return (
    <div className="max-h-[65dvh] w-full min-w-0 max-w-lg overflow-y-auto p-3">
      <RecipeChooser
        key={JSON.stringify([projectId, threadId])}
        projectId={inContext && projectId ? projectId : undefined}
        close={() => composer.experimental_closePopup()}
      />
    </div>
  );
}

const popup = "starter-recipes";

export const starterComposer: ComposerCustomization = {
  id: popup,
  plusMenu: [
    {
      id: popup,
      label: "Starter recipes",
      icon: "Bot",
      run: ({ composer }) => {
        composer.experimental_openPopup(popup);
      },
    },
  ],
  experimental_popups: [
    { id: popup, label: "Starter recipes", component: StarterPopup },
  ],
};
