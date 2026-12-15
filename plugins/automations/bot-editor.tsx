import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useRpc } from "@omnyo/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { assignmentRef, emptyLocal } from "./src/bot-profile-values.js";
import {
  type BotRole,
  type BotLocal,
  type profileContract,
  type Handoff,
  type BotAssignment,
  type BotProfile,
  type BotProposal,
  type ProfileList,
  type ProfileCommand,
} from "./src/bot-profile-contract.js";
import { mapping } from "./src/bot-operation-catalog.js";
import { useProfileChange } from "./use-bot-profiles.js";
import { starterIds } from "./src/bot-recipes.js";
import { starterDraft } from "./src/recipe-chooser.js";
import { PERSONAL_PROJECT_ID } from "./lib/format-schedule.js";

export const starters = Object.entries(starterIds).map(([name, recipeId]) => {
  const { role, version } = starterDraft(recipeId);

  return {
    id: name.toLowerCase().replaceAll(" ", "-"),
    name,
    role,
    starter: { recipeId, version },
  };
});

export type Seed = {
  starter?: Handoff["starter"];
  name?: string;
  role?: string;
  excerpt?: string;
  messageId?: string;
  handoff?: Handoff;
  proposal?: BotProposal;
  threadId?: string;
};

export type EditorMode =
  | { kind: "create"; seed: Seed }
  | { kind: "update"; profile: BotProfile }
  | { kind: "assign"; profile: BotProfile }
  | { kind: "edit"; profile: BotProfile; assignment: BotAssignment };

export const panelClass =
  "min-w-0 space-y-4 text-sm text-foreground [overflow-wrap:anywhere] [&_button]:h-auto [&_button]:min-h-7 [&_button]:max-w-full [&_button]:whitespace-normal [&_button]:py-1 pointer-coarse:[&_button]:min-h-11 [&_button]:max-sm:min-h-11 [&_summary]:min-h-7 [&_summary]:cursor-pointer max-sm:[&_summary]:min-h-11";

const field =
  "block mt-1 min-h-8 max-sm:min-h-11 pointer-coarse:min-h-11 min-w-0 w-full rounded-md border border-input bg-background px-2 py-1 text-sm focus-visible:outline-2 focus-visible:outline-ring";

export function ChangeStatus({
  change,
  open,
}: {
  change: ReturnType<typeof useProfileChange>;
  open?: (id: string) => void;
}) {
  const { state } = change;

  if (state.kind === "unknown")
    return (
      <div>
        Save unconfirmed. Verify access before continuing.{" "}
        <Button
          type="button"
          variant="outline"
          onClick={() => void change.reconcile(state.requestId)}
        >
          Check receipt
        </Button>
      </div>
    );

  if (state.kind === "error")
    return (
      <div role="alert" className="text-destructive-text">
        {state.message}{" "}
        {state.duplicate && open && (
          <Button
            type="button"
            variant="outline"
            onClick={() => open(state.duplicate!)}
          >
            Open existing bot
          </Button>
        )}
      </div>
    );

  return (
    <span role="status">
      {state.kind === "saving"
        ? "Saving…"
        : state.kind === "saved"
          ? state.receipt.conflicts.length
            ? "Some assignments changed. Review conflicts before continuing."
            : "Saved."
          : ""}
    </span>
  );
}

interface Draft {
  key: string;
  role: BotRole;
  projectId: string;
  local: BotLocal;
  advanced: boolean;
  confirmed: boolean;
  automatic?: boolean;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDraft(value: unknown): value is Draft {
  if (!record(value) || !record(value.role) || !record(value.local))
    return false;
  const { role, local } = value;

  const id = (v: unknown) =>
    typeof v === "string" && v.length > 0 && v.length <= 256;

  return (
    typeof value.key === "string" &&
    typeof value.projectId === "string" &&
    typeof value.advanced === "boolean" &&
    typeof value.confirmed === "boolean" &&
    (value.automatic === undefined || typeof value.automatic === "boolean") &&
    Object.keys(role).length === 5 &&
    typeof role.name === "string" &&
    typeof role.role === "string" &&
    typeof role.handle === "string" &&
    typeof role.playbook === "string" &&
    role.playbook.length <= 8000 &&
    Array.isArray(role.skills) &&
    role.skills.length <= 32 &&
    role.skills.every(id) &&
    Object.keys(local).length === Object.keys(emptyLocal()).length &&
    typeof local.instructions === "string" &&
    local.instructions.length <= 8000 &&
    typeof local.pinned === "boolean" &&
    ((local.ceiling === "interactive" && local.backgroundLimit === 0) ||
      (local.ceiling === "schedule" && local.backgroundLimit === 2)) &&
    [local.hostId, local.providerId, local.model, local.reasoning].every(
      (v) => v === null || id(v),
    )
  );
}

function restore(storageKey: string, initial: Draft) {
  const raw = sessionStorage.getItem(storageKey);

  if (!raw) return initial;
  let parsed: unknown;

  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;

    return initial;
  }

  return isDraft(parsed) ? parsed : initial;
}

function ExecutionDefaults({ projectId }: { projectId: string }) {
  const rpc = useRpc<typeof profileContract>();
  const [description, set] = useState("");
  useEffect(() => {
    let active = true;
    void rpc.call("bot_profile_defaults", { projectId }).then(
      (d) => {
        if (active)
          set(
            d
              ? [d.providerId, d.model, d.reasoningLevel]
                  .filter(Boolean)
                  .join(" · ")
              : "No project model configured.",
          );
      },
      () => {
        if (active)
          set("Project defaults unavailable. Check project settings.");
      },
    );

    return () => {
      active = false;
    };
  }, [rpc, projectId]);

  return <p>{description}</p>;
}

export function BotEditor({
  data,
  mode,
  initialProject,
  onCancel,
  onOpen,
}: {
  data: ProfileList;
  mode: EditorMode;
  initialProject: string | null;
  onCancel: () => void;
  onOpen: (id: string, projectId: string | null, assignmentId?: string) => void;
}) {
  const seed = mode.kind === "create" ? mode.seed : {};
  const proposal = seed.proposal;
  const rpc = useRpc<typeof profileContract>();

  const [handoff, setHandoff] = useState<"idle" | "sending" | "sent" | "error">(
    "idle",
  );

  const profile = mode.kind === "create" ? null : mode.profile;
  const starter = seed.handoff?.starter ?? seed.starter;
  const name = profile?.name ?? proposal?.name ?? seed.name ?? "";

  const projects = data.projects.filter(
    (p) =>
      mode.kind !== "assign" ||
      !mode.profile.assignments.some((a) => a.projectId === p.id),
  );

  const assignment = mode.kind === "edit" ? mode.assignment : null;
  const localOnly = mode.kind === "assign" || mode.kind === "edit";

  const storageKey = JSON.stringify([
    "bot-draft",
    data.ownerKey,
    mode.kind,
    profile?.profileId,
    profile?.revision,
    assignment?.assignmentId,
    seed.threadId,
    seed.messageId,
    seed.handoff?.draftId,
    proposal?.proposalId,
    seed.name,
    ...(starter ? [starter.recipeId, starter.version] : []),
    initialProject,
  ]);

  const [draft, setDraft] = useState(() =>
    restore(storageKey, {
      key: crypto.randomUUID(),
      role: seed.handoff?.role ?? {
        name,
        role: profile?.role ?? proposal?.role ?? seed.role ?? "",
        handle:
          profile?.handle ??
          name
            .toLowerCase()
            .replace(/[^a-z0-9_-]+/gu, "-")
            .slice(0, 40),
        playbook: profile?.playbook ?? "",
        skills: profile?.skills ?? [],
      },
      projectId:
        seed.handoff?.projectId ??
        assignment?.projectId ??
        proposal?.projectId ??
        (mode.kind === "assign" ? "" : (initialProject ?? PERSONAL_PROJECT_ID)),
      local: seed.handoff?.local ??
        assignment?.local ?? {
          ...emptyLocal(),
          instructions: seed.excerpt ?? "",
        },
      advanced: false,
      confirmed: mode.kind === "edit",
    }),
  );

  const [errors, setErrors] = useState<Record<string, string>>({});
  const form = useRef<HTMLFormElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const project = projects.find((p) => p.id === draft.projectId);

  const registration =
    mode.kind === "create" && data.admin
      ? data.learning?.find((x) => x.projectId === draft.projectId)
          ?.registration
      : undefined;

  const automatic =
    !!registration &&
    (draft.automatic ??
      (draft.projectId === PERSONAL_PROJECT_ID && !seed.handoff));

  const change = useProfileChange((receipt) => {
    sessionStorage.removeItem(storageKey);

    if (receipt.profileId)
      onOpen(
        receipt.profileId,
        mode.kind === "update" ? null : draft.projectId,
        receipt.changed[0]?.assignmentId,
      );
  });

  const duplicate =
    change.state.kind === "error" && change.state.duplicate !== undefined;

  useLayoutEffect(() => {
    title.current?.focus();
  }, []);
  useEffect(() => {
    if (duplicate)
      form.current?.querySelector<HTMLInputElement>("[name=handle]")?.focus();
  }, [duplicate]);

  function patch(next: Partial<Draft>) {
    const value = { ...draft, ...next, key: crypto.randomUUID() };
    sessionStorage.setItem(storageKey, JSON.stringify(value));
    setDraft(value);
    setHandoff("idle");
    setErrors({});
    change.reset();
  }

  function submit() {
    if (change.blocked || handoff === "sending" || handoff === "sent") return;
    const invalid: Record<string, string> = {};

    if (!localOnly) {
      if (!draft.role.name.trim()) invalid.name = "Enter a name.";

      if (draft.role.name.trim().length > 100)
        invalid.name = "Use up to 100 characters for the name.";

      if (!draft.role.handle.match(/^[a-z0-9_-]{1,40}$/u))
        invalid.handle =
          "Use 1–40 lowercase letters, digits, hyphens or underscores.";

      if (draft.role.handle === "luna")
        invalid.handle = "@luna is reserved for the workspace coordinator.";

      if (
        draft.role.skills.length > 32 ||
        draft.role.skills.some((skill) => skill.length > 256)
      )
        invalid.skills = "Use up to 32 references of 256 characters or fewer.";

      if (draft.role.role.length > 4000)
        invalid.role = "Shorten the responsibility to 4,000 characters.";

      if (!draft.role.role.trim())
        invalid.role = "Describe the responsibility.";
    }

    if (mode.kind !== "update" && (!project || !draft.confirmed))
      invalid[project ? "confirmation" : "projectId"] =
        "Confirm the project for this private assignment.";

    if (draft.local.instructions.length > 8000)
      invalid.instructions = "Shorten the excerpt to 8,000 characters.";
    setErrors(invalid);
    const first = Object.keys(invalid)[0];

    if (first) {
      if (first === "skills")
        form.current?.querySelector("details")?.setAttribute("open", "");
      form.current
        ?.querySelector<HTMLElement>('[name="' + first + '"]')
        ?.focus();

      return;
    }

    let command: ProfileCommand;

    if (mode.kind === "create")
      command = {
        action: "create",
        ...(automatic && { automaticLearning: registration }),
        ...(starter ? { starter } : {}),
        role: draft.role,
        local: draft.local,
        projectId: draft.projectId,
        proposalId: seed.handoff?.proposalId ?? proposal?.proposalId ?? null,
        ...(seed.handoff ? { draftId: seed.handoff.draftId } : {}),
      };
    else {
      const target = {
        profileId: mode.profile.profileId,
        revision: mode.profile.revision,
      };

      switch (mode.kind) {
        case "assign":
          command = {
            ...target,
            action: "assign",
            projectId: draft.projectId,
            local: draft.local,
          };
          break;
        case "edit":
          command = {
            ...target,
            action: "edit",
            assignment: assignmentRef(mode.assignment),
            local: draft.local,
          };
          break;
        case "update":
          command = { ...target, action: "update", role: draft.role };
          break;
      }
    }

    if (!data.admin) {
      if (command.action !== "create") return;
      setHandoff("sending");
      void rpc
        .call("bot_profile_share_draft", {
          registration: data.registration,
          draft: {
            draftId: draft.key,
            ...(starter ? { starter } : {}),
            projectId: command.projectId,
            role: command.role,
            local: command.local,
            proposalId: command.proposalId,
          },
        })
        .then(
          () => setHandoff("sent"),
          () => setHandoff("error"),
        );

      return;
    }

    void change.submit(data.registration, draft.key, command);
  }

  function label(id: string, text: string, content: ReactNode) {
    return (
      <label className="block min-w-0">
        {text}
        {content}
        {errors[id] && (
          <span role="alert" className="text-destructive-text">
            {errors[id]}
          </span>
        )}
      </label>
    );
  }

  const role = draft.role;
  const local = draft.local;

  const matching = data.profiles.find(
    (p) => p.handle === role.handle && p.profileId !== profile?.profileId,
  );

  return (
    <form
      ref={form}
      className={panelClass}
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        event.preventDefault();

        if (
          event.target instanceof HTMLInputElement ||
          event.target instanceof HTMLTextAreaElement ||
          event.target instanceof HTMLSelectElement
        ) {
          title.current?.focus();

          return;
        }

        if (!change.blocked) onCancel();
      }}
    >
      <h2 className="font-semibold" tabIndex={-1} ref={title}>
        {mode.kind === "create"
          ? "Create a bot"
          : mode.kind === "assign"
            ? "Assign " + name
            : mode.kind === "edit"
              ? "Project instructions"
              : "Edit shared role"}
      </h2>
      {starter && (
        <p>
          Starter {starter.recipeId} · Version {starter.version} · Inactive.
          Review access separately.
        </p>
      )}
      <fieldset
        disabled={change.blocked || handoff === "sending"}
        className="min-w-0 space-y-3"
      >
        {!localOnly && (
          <>
            <div className="grid gap-3 sm:grid-cols-2">
              {label(
                "name",
                "Name",
                <input
                  name="name"
                  className={field}
                  maxLength={100}
                  value={role.name}
                  onChange={(e) =>
                    patch({ role: { ...role, name: e.target.value } })
                  }
                />,
              )}
              <div>
                {label(
                  "handle",
                  "Handle",
                  <span className="flex items-center gap-1">
                    <span aria-hidden>@</span>
                    <input
                      name="handle"
                      className={field}
                      value={role.handle}
                      onChange={(e) =>
                        patch({ role: { ...role, handle: e.target.value } })
                      }
                    />
                  </span>,
                )}
                {duplicate ? (
                  <ChangeStatus
                    change={change}
                    open={(id) => onOpen(id, null)}
                  />
                ) : matching ? (
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => onOpen(matching.profileId, null)}
                  >
                    Open existing bot
                  </Button>
                ) : null}
              </div>
            </div>
            {label(
              "role",
              "Shared responsibility",
              <textarea
                name="role"
                className={field}
                rows={3}
                maxLength={4000}
                value={role.role}
                onChange={(e) =>
                  patch({ role: { ...role, role: e.target.value } })
                }
              />,
            )}
            {proposal && (
              <p>
                Suggestions only ·{" "}
                {[
                  proposal.sources,
                  ...(proposal.reads ?? []).map(
                    (read) =>
                      (mapping(read.operation)?.label ?? read.operation) +
                      " (" +
                      (read.required ? "required" : "optional") +
                      ") for " +
                      read.purpose,
                  ),
                  proposal.trigger,
                ]
                  .filter(Boolean)
                  .join(" · ") || "No sources or schedule"}
              </p>
            )}
          </>
        )}
        {mode.kind === "update" ? (
          <p>
            Changes the shared role for{" "}
            {mode.profile.assignments
              .filter((a) => !a.pinned)
              .map((a) => data.projects.find((p) => p.id === a.projectId)?.name)
              .join(", ") || "future projects"}
            . Pinned assignments and reviewed jobs keep their versions.
          </p>
        ) : (
          <>
            {label(
              "projectId",
              "Project",
              <select
                name="projectId"
                className={field}
                value={draft.projectId}
                disabled={mode.kind === "edit" || !!seed.handoff}
                onChange={(e) =>
                  patch({
                    projectId: e.target.value,
                    confirmed: false,
                    automatic: undefined,
                    local: {
                      ...emptyLocal(),
                      instructions:
                        mode.kind === "create" ? local.instructions : "",
                    },
                  })
                }
              >
                <option value="">Select a project</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>,
            )}
            <label className="flex min-h-11 items-center gap-2">
              <input
                type="checkbox"
                name="confirmation"
                checked={draft.confirmed}
                onChange={(e) => patch({ confirmed: e.target.checked })}
              />
              Confirm {project?.name ?? "project"} for @{role.handle || "…"}
            </label>
            {errors.confirmation && (
              <span role="alert" className="text-destructive-text">
                {errors.confirmation}
              </span>
            )}
            {seed.excerpt !== undefined ? (
              <p>Selected excerpt · Edit or remove it below.</p>
            ) : mode.kind === "create" ? (
              <p>No chat history or attachments.</p>
            ) : null}
            {label(
              "instructions",
              "Private project instructions",
              <textarea
                name="instructions"
                className={field}
                rows={3}
                value={local.instructions}
                onChange={(e) =>
                  patch({ local: { ...local, instructions: e.target.value } })
                }
              />,
            )}
            {project && (
              <ExecutionDefaults key={project.id} projectId={project.id} />
            )}
          </>
        )}
        {mode.kind === "create" && project && (
          <div className="space-y-1">
            <label className="flex items-center gap-2 min-h-7 max-sm:min-h-11 pointer-coarse:min-h-11">
              <input
                type="checkbox"
                className="focus-visible:outline-2 focus-visible:outline-ring"
                checked={automatic}
                disabled={!registration}
                onChange={(e) => patch({ automatic: e.target.checked })}
              />
              Save automatically
            </label>
            <p>
              {registration
                ? "Private verified work only. Remember and recall start on. Reflection is off."
                : "Automatic saving is off. Check Memory and project access to enable it."}
            </p>
          </div>
        )}
        <p>
          {local.ceiling === "schedule"
            ? "Only you · Reviewed schedules · Up to two model starts per day. Review access and timing separately."
            : "Only you · Interactive · No connections or background usage."}{" "}
          Saving starts no work.
        </p>
        <details
          open={draft.advanced}
          onToggle={(e) => {
            if (e.currentTarget.open !== draft.advanced) {
              const value = { ...draft, advanced: e.currentTarget.open };
              sessionStorage.setItem(storageKey, JSON.stringify(value));
              setDraft(value);
            }
          }}
        >
          <summary>Advanced</summary>
          <div className="space-y-2">
            {!localOnly && (
              <>
                {label(
                  "playbook",
                  "Reviewed playbook for all projects",
                  <textarea
                    className={field}
                    maxLength={8000}
                    value={role.playbook}
                    onChange={(e) =>
                      patch({ role: { ...role, playbook: e.target.value } })
                    }
                  />,
                )}
                {label(
                  "skills",
                  "Approved skill references, one per line",
                  <textarea
                    className={field}
                    name="skills"
                    defaultValue={role.skills.join("\n")}
                    onChange={(e) =>
                      patch({
                        role: {
                          ...role,
                          skills: e.target.value
                            .split("\n")
                            .map((v) => v.trim())
                            .filter(Boolean),
                        },
                      })
                    }
                  />,
                )}
              </>
            )}
            {mode.kind !== "update" && (
              <>
                <label className="flex min-h-11 items-center gap-2">
                  <input
                    type="checkbox"
                    checked={local.pinned}
                    onChange={(e) =>
                      patch({ local: { ...local, pinned: e.target.checked } })
                    }
                  />
                  Pin the reviewed role version
                </label>
                <label className="flex min-h-11 items-center gap-2">
                  <input
                    type="checkbox"
                    checked={local.ceiling === "schedule"}
                    onChange={(e) =>
                      patch({
                        local: {
                          ...local,
                          ceiling: e.target.checked
                            ? "schedule"
                            : "interactive",
                          backgroundLimit: e.target.checked ? 2 : 0,
                        },
                      })
                    }
                  />
                  Allow reviewed schedules for this assignment
                </label>
                {label(
                  "host",
                  "Host",
                  <select
                    className={field}
                    value={local.hostId ?? ""}
                    onChange={(e) =>
                      patch({
                        local: { ...local, hostId: e.target.value || null },
                      })
                    }
                  >
                    <option value="">No host selected</option>
                    {project?.hosts.map((h) => (
                      <option key={h}>{h}</option>
                    ))}
                  </select>,
                )}
                {(["providerId", "model", "reasoning"] as const).map((key) => (
                  <div key={key}>
                    {label(
                      key,
                      {
                        providerId: "Provider",
                        model: "Model",
                        reasoning: "Reasoning level",
                      }[key],
                      <input
                        className={field}
                        maxLength={256}
                        value={local[key] ?? ""}
                        onChange={(e) =>
                          patch({
                            local: { ...local, [key]: e.target.value || null },
                          })
                        }
                      />,
                    )}
                  </div>
                ))}
                <p>
                  Preferences only. No execution access. Background limit 0.
                </p>
              </>
            )}
          </div>
        </details>
      </fieldset>
      {!data.admin && (
        <div>
          <p>
            Keep this draft private for 24 hours. Open My bots in a verified
            administrator app to finish.
          </p>
          <Button
            type="submit"
            disabled={handoff === "sent" || handoff === "sending"}
          >
            Save for owner review
          </Button>
          <span role="status">
            {handoff === "sent"
              ? "Draft saved. No bot created."
              : handoff === "error"
                ? "Draft unconfirmed. Verify access before retrying."
                : ""}
          </span>
        </div>
      )}
      {!duplicate && <ChangeStatus change={change} />}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={!data.admin || change.blocked}>
          {mode.kind === "create"
            ? "Save inactive"
            : mode.kind === "assign"
              ? "Assign project"
              : "Save changes"}
        </Button>
        <Button
          variant="outline"
          type="button"
          disabled={change.blocked}
          onClick={onCancel}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}
