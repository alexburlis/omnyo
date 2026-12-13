import { useEffect, useRef, useState } from "react";
import {
  useRpc,
  useRealtimeConnectionState,
  experimental_Icon as Icon,
} from "@omnyo/plugin-sdk/app";
import { Button } from "@omnyo/shared-ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { toast } from "sonner";
import type { z } from "zod";
import type {
  GitRetention,
  GitRetentionUpdate,
  GitReview,
  rpcContract,
} from "./contract";

type Change = Exclude<GitRetentionUpdate["change"], { kind: "onboarding" }>;

type Projects = z.infer<typeof rpcContract.projects.output>;

type Review = GitReview | null;

function summary({ defaults, projects }: GitRetention) {
  const enabled = [
    ...(defaults.folders ? ["worktrees"] : []),
    ...(defaults.branches ? ["branches"] : []),
  ];

  const label = enabled.length
    ? `Auto-remove ${enabled.join(" and ")}`
    : "Off by default";

  return projects.length
    ? `${label} · ${projects.length} project ${projects.length === 1 ? "override" : "overrides"}`
    : label;
}

function settingsFor(policy: GitRetention, projectId: string): Change {
  if (!projectId) return { kind: "defaults", ...policy.defaults };

  const project = policy.projects.find((item) => item.projectId === projectId);

  return {
    kind: "project",
    projectId,
    folders: project?.folders ?? null,
    branches: project?.branches ?? null,
    protectedBranches: project?.protectedBranches ?? [],
  };
}

const actions = [
  ["folders", "Remove clean, unused worktrees"],
  ["branches", "Delete merged local branches"],
] as const;

function ReviewList({
  review,
  projects,
  projectId,
}: {
  review: Review;
  projects: Projects;
  projectId: string;
}) {
  if (!review) return null;

  const items = review.items.filter(
    (item) => !projectId || item.projectId === projectId,
  );

  const skipped = (review.skipped ?? []).filter(
    (item) => !projectId || item.projectId === projectId,
  );

  if (!items.length && !review.issues.length && !skipped.length) return null;

  return (
    <section
      aria-label="Cleanup review"
      className="space-y-1 border-t border-border pt-3 text-xs"
    >
      <p className="font-medium">
        Review · {new Date(review.checkedAt).toLocaleString()}
      </p>
      <ul className="max-h-52 space-y-2 overflow-y-auto [overflow-wrap:anywhere]">
        {items.map((item, index) => (
          <li key={`${item.repo}-${item.branch}-${index}`}>
            <strong>{item.branch}</strong> · {item.reason}
            <p className="text-muted-foreground">
              {projects.find((project) => project.id === item.projectId)
                ?.name ?? item.projectId}{" "}
              · {item.repo}
            </p>
          </li>
        ))}
        {review.issues.map((issue, index) => (
          <li key={`issue-${index}`} className="wt-error">
            {issue}
          </li>
        ))}
        {skipped.map((item, index) => (
          <li key={`skip-${index}`} className="text-muted-foreground">
            {projects.find((project) => project.id === item.projectId)?.name ??
              item.projectId}
            {" · "}
            {item.repo}
            {" · "}
            {item.reason === "submodule"
              ? "Skipped because this checkout is a Git submodule."
              : "Excluded from Workspace GitHub."}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function GitRetentionPanel({
  refresh,
  autoOpenReview,
}: {
  refresh: number;
  autoOpenReview: boolean;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const connection = useRealtimeConnectionState();
  const [open, setOpen] = useState(autoOpenReview);
  const [reload, setReload] = useState(0);
  const [policy, setPolicy] = useState<GitRetention | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [review, setReview] = useState<Review | { error: string }>(null);
  const [projects, setProjects] = useState<Projects>([]);
  const [projectId, setProjectId] = useState("");
  const [branch, setBranch] = useState("");
  const [pending, setPending] = useState<Change | null>(null);
  const saving = useRef(false);

  useEffect(() => {
    if (autoOpenReview) setOpen(true);
  }, [autoOpenReview]);

  function accept(next: GitRetention) {
    setPolicy((current) =>
      current && current.revision > next.revision ? current : next,
    );
    setError(null);
  }

  useEffect(() => {
    let active = true;
    rpc.call("getGitReview").then(
      (result) => {
        if (active) setReview(result);
      },
      (cause: Error) => {
        if (active) setReview({ error: cause.message });
      },
    );
    rpc.call("getGitRetention").then(
      (next) => {
        if (active) accept(next);
      },
      (cause: Error) => {
        if (active) setError(cause.message);
      },
    );

    return () => {
      active = false;
    };
  }, [rpc, refresh, connection, reload]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    rpc.call("projects").then(
      (result) => {
        if (active) setProjects(result);
      },
      (cause: Error) => {
        if (active)
          toast.error("Couldn’t load projects", { description: cause.message });
      },
    );

    return () => {
      active = false;
    };
  }, [open, rpc, refresh, connection]);

  async function save(change: Change) {
    if (!policy || saving.current) return false;
    saving.current = true;
    setPending(change);

    try {
      accept(
        await rpc.call("setGitRetention", {
          revision: policy.revision,
          change,
        }),
      );

      return true;
    } catch (cause) {
      toast.error("Couldn’t save cleanup settings", {
        description: cause instanceof Error ? cause.message : String(cause),
      });
      setReload((value) => value + 1);

      return false;
    } finally {
      saving.current = false;
      setPending(null);
    }
  }

  const settings = pending ?? (policy && settingsFor(policy, projectId));

  const inherited =
    projectId && policy ? policy.defaults.protectedBranches : [];

  const name = branch.trim();

  const canProtect =
    name.length > 0 &&
    !inherited.includes(name) &&
    !settings?.protectedBranches.includes(name);

  const missing =
    projectId !== "" && !projects.some((project) => project.id === projectId);

  const disabled = pending !== null || missing;

  return (
    <details
      className="mb-3 rounded-lg border border-border bg-card"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="wt-disclosure px-3 py-2">
        <Icon
          name="ChevronRight"
          aria-hidden="true"
          className="wt-disclosure-chevron"
        />
        <strong className="font-medium">Automatic cleanup</strong>
        <span className="wt-disclosure-hint text-xs">
          {error
            ? "Settings unavailable"
            : pending
              ? "Saving…"
              : policy
                ? summary(policy)
                : "Loading…"}
        </span>
        {review && !("error" in review) && review.items.length > 0 && (
          <span className="wt-badge">{review.items.length} to review</span>
        )}
        {review && ("error" in review || review.issues.length > 0) && (
          <span className="wt-badge">Check failed</span>
        )}
      </summary>
      {error ? (
        <div className="flex flex-wrap items-center gap-2 px-3 pb-3">
          <span role="alert" className="wt-error">
            {error}
          </span>
          <Button
            size="xs"
            variant="outline"
            onClick={() => setReload((value) => value + 1)}
          >
            Retry settings
          </Button>
        </div>
      ) : (
        policy &&
        settings && (
          <div className="space-y-3 px-3 pb-3">
            {review && "error" in review ? (
              <p className="wt-error" role="alert">
                Couldn’t load the cleanup review. {review.error}
              </p>
            ) : (
              <ReviewList
                review={review}
                projectId={projectId}
                projects={projects}
              />
            )}
            <p className="text-xs text-muted-foreground">
              Every three hours, Omnyo checks that GitHub pull requests reached
              the default branch, including squash merges. Cleanup runs on the
              primary machine and leaves remote branches intact.
            </p>
            <label className="flex flex-wrap items-center justify-between gap-2">
              Settings for
              <span className="wt-select max-w-full">
                <select
                  aria-label="Cleanup scope"
                  value={projectId}
                  disabled={pending !== null}
                  onChange={(event) => {
                    setProjectId(event.target.value);
                    setBranch("");
                  }}
                >
                  <option value="">All projects (default)</option>
                  {missing && (
                    <option value={projectId}>Project unavailable</option>
                  )}
                  {projects.map(({ id, name }) => (
                    <option key={id} value={id}>
                      {name}
                      {policy.projects.some((item) => item.projectId === id)
                        ? " · Custom"
                        : ""}
                    </option>
                  ))}
                </select>
                <Icon
                  name="ChevronDown"
                  aria-hidden="true"
                  className="wt-select-chevron"
                />
              </span>
            </label>
            {actions.map(([key, label]) => (
              <label
                key={key}
                className="flex flex-wrap items-center justify-between gap-2"
              >
                {label}
                {settings.kind === "defaults" ? (
                  <Switch
                    aria-label={label}
                    checked={settings[key]}
                    disabled={disabled}
                    onCheckedChange={(checked) =>
                      void save({ ...settings, [key]: checked })
                    }
                  />
                ) : (
                  <span className="wt-select">
                    <select
                      aria-label={label}
                      value={
                        settings[key] === null
                          ? "inherit"
                          : settings[key]
                            ? "on"
                            : "off"
                      }
                      disabled={disabled}
                      onChange={(event) => {
                        const value = event.target.value;
                        void save({
                          ...settings,
                          [key]: value === "inherit" ? null : value === "on",
                        });
                      }}
                    >
                      <option value="inherit">
                        Default ({policy.defaults[key] ? "on" : "off"})
                      </option>
                      <option value="on">On</option>
                      <option value="off">Off</option>
                    </select>
                    <Icon
                      name="ChevronDown"
                      aria-hidden="true"
                      className="wt-select-chevron"
                    />
                  </span>
                )}
              </label>
            ))}
            <form
              className="flex flex-wrap items-center gap-2"
              onSubmit={async (event) => {
                event.preventDefault();

                if (!canProtect || disabled) return;

                if (
                  await save({
                    ...settings,
                    protectedBranches: [...settings.protectedBranches, name],
                  })
                ) {
                  setBranch("");
                }
              }}
            >
              <label className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                Protected branches
                <Input
                  className="min-w-0 flex-1 basis-36"
                  value={branch}
                  disabled={disabled}
                  placeholder="Exact branch name"
                  aria-label="Branch name to protect"
                  onChange={(event) => setBranch(event.target.value)}
                />
              </label>
              <Button
                size="sm"
                type="submit"
                variant="outline"
                disabled={!canProtect || disabled}
              >
                Protect
              </Button>
            </form>
            {inherited.length > 0 && (
              <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                Protected for all projects · {inherited.join(", ")}
              </p>
            )}
            {settings.protectedBranches.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {settings.protectedBranches.map((item) => (
                  <Button
                    key={item}
                    size="xs"
                    variant="secondary"
                    className="max-w-full"
                    aria-label={`Remove protection for ${item}`}
                    disabled={disabled}
                    onClick={() =>
                      void save({
                        ...settings,
                        protectedBranches: settings.protectedBranches.filter(
                          (entry) => entry !== item,
                        ),
                      })
                    }
                  >
                    <span className="truncate">{item}</span>
                    <Icon name="X" aria-hidden="true" />
                  </Button>
                ))}
              </div>
            )}
          </div>
        )
      )}
    </details>
  );
}
