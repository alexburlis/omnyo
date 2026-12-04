import {
  experimental_ProviderModelPicker as ProviderModelPicker,
  experimental_useAppContext,
  experimental_useProviders as useProviders,
  useSdk,
} from "@omnyo/plugin-sdk/app";
import { type FormEvent, useEffect, useId, useState } from "react";

import {
  GITHUB_AUTO_SOLVE_CONFIG_META,
  GITHUB_AUTO_SOLVE_DEFAULTS,
  GITHUB_WATCHER_DEFAULTS,
} from "../../../templates/github-auto-solve.js";
import {
  SENTRY_AUTO_SOLVE_CONFIG_META,
  SENTRY_AUTO_SOLVE_DEFAULTS,
} from "../../../templates/sentry-auto-solve.js";
import { editorDraftInputSchema } from "../../definition/draft.js";
import { errorFromCatch, newRequestId, type SmError, useSmClient } from "../data/client.js";
import type { Execution, SmInput } from "../data/contract.js";
import { useEnvironments } from "../data/hooks.js";
import { Button, ErrorAlert, Field } from "../primitives.js";
import type { MachineTemplate } from "../routes.js";
import { Page, useGo } from "../shell.js";

const TEMPLATES: { value: MachineTemplate; title: string; body: string }[] = [
  { value: "blank", title: "Blank machine", body: "Start with an empty graph." },
  {
    value: "sentry-auto-solve",
    title: "Sentry Auto-Solve",
    body: "Watch Sentry every 10m or via webhook, replicate issues, solve them, and keep local or open/merge PRs.",
  },
  {
    value: "github-watcher",
    title: "GitHub Events Watcher",
    body: "Watch tracked GitHub repos for CI failures or custom events and launch auto-fix runs in each failing project.",
  },
  {
    value: "github-auto-solve",
    title: "GitHub Auto-Solve",
    body: "Investigate GitHub CI failures or notifications in a worktree, fix code or broken CI config, and open Draft PRs.",
  },
  {
    value: "release-loop",
    title: "Release loop template",
    body: "Wait for commits, gate, build, fix and ask a person.",
  },
  {
    value: "local-check-loop",
    title: "Local check loop",
    body: "Run a local check on every new commit.",
  },
];

interface ProjectOption {
  id: string;
  name: string;
}

const POLL_OPTIONS = [
  { value: 300_000, label: "Every 5 minutes" },
  { value: 600_000, label: "Every 10 minutes (recommended)" },
  { value: 1_800_000, label: "Every 30 minutes" },
  { value: 3_600_000, label: "Every 1 hour" },
] as const;

function SentryAutoSolveSetup({
  projectId,
  environmentId,
  onEnvironmentChange,
  execution,
  onExecutionChange,
  config,
  onConfigChange,
}: {
  projectId: string | null;
  environmentId: string | null;
  onEnvironmentChange(next: string | null): void;
  execution: Execution | null;
  onExecutionChange(next: Execution | null): void;
  config: {
    deliveryMode: string;
    targetBranch: string;
    mergeMethod: string;
    requireReproduction: boolean;
    requireReview: boolean;
    sentryTriage: string;
    onFailure: string;
    checkEveryMs: number;
  };
  onConfigChange(patch: Partial<typeof config>): void;
}) {
  const sdk = useSdk();
  const environments = useEnvironments(projectId);
  const providers = useProviders();

  useEffect(() => {
    if (environmentId !== null || !environments.data?.length) return;
    const preferred = environments.data.find((item) => item.available && item.persistent);

    if (preferred) onEnvironmentChange(preferred.environmentId);
  }, [environmentId, environments.data, onEnvironmentChange]);

  const firstProvider = providers.providers.find((item) => item.available);

  useEffect(() => {
    if (execution !== null || !firstProvider) return;
    let cancelled = false;

    void sdk.providers
      .models(
        environmentId !== null
          ? { environmentId, providerId: firstProvider.id }
          : { providerId: firstProvider.id },
      )
      .then((catalog) => {
        if (cancelled) return;
        const firstModel = catalog.models[0];

        if (firstModel) {
          onExecutionChange({
            providerId: firstProvider.id,
            model: firstModel.id,
            reasoningLevel: firstModel.supportedReasoningEfforts[0]?.reasoningEffort ?? "high",
          });
        }
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
    };
  }, [environmentId, execution, firstProvider, onExecutionChange, sdk.providers]);

  return (
    <div className="flex flex-col gap-3 rounded-[10px] border border-border bg-card p-3">
      <h2 className="m-0 text-sm font-semibold">Auto-Solve Configuration</h2>
      <p className="m-0 text-xs text-muted-foreground">
        Configure defaults below. You can still edit any prompt, condition, or setting in the visual
        graph afterward.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="stm-field">
          <span className="text-xs font-medium text-muted-foreground">
            {SENTRY_AUTO_SOLVE_CONFIG_META.deliveryMode.label}
          </span>
          <select
            className="stm-input"
            aria-label={SENTRY_AUTO_SOLVE_CONFIG_META.deliveryMode.label}
            value={config.deliveryMode}
            onChange={(event) => onConfigChange({ deliveryMode: event.target.value })}
          >
            {Object.entries(SENTRY_AUTO_SOLVE_CONFIG_META.deliveryMode.options ?? {}).map(
              ([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ),
            )}
          </select>
        </label>
        <label className="stm-field">
          <span className="text-xs font-medium text-muted-foreground">Check schedule</span>
          <select
            className="stm-input"
            aria-label="Check schedule"
            value={String(config.checkEveryMs)}
            onChange={(event) => onConfigChange({ checkEveryMs: Number(event.target.value) })}
          >
            {POLL_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        {config.deliveryMode !== "local" ? (
          <label className="stm-field">
            <span className="text-xs font-medium text-muted-foreground">Target branch</span>
            <input
              type="text"
              className="stm-input"
              aria-label="Target branch"
              placeholder="Default route branch (e.g. main)"
              value={config.targetBranch}
              onChange={(event) => onConfigChange({ targetBranch: event.target.value })}
            />
          </label>
        ) : null}
        {config.deliveryMode === "pr-auto-merge" ? (
          <label className="stm-field">
            <span className="text-xs font-medium text-muted-foreground">Merge method</span>
            <select
              className="stm-input"
              aria-label="Merge method"
              value={config.mergeMethod}
              onChange={(event) => onConfigChange({ mergeMethod: event.target.value })}
            >
              {Object.entries(SENTRY_AUTO_SOLVE_CONFIG_META.mergeMethod.options ?? {}).map(
                ([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ),
              )}
            </select>
          </label>
        ) : null}
        <label className="stm-field">
          <span className="text-xs font-medium text-muted-foreground">Sentry issue triage</span>
          <select
            className="stm-input"
            aria-label="Sentry issue triage"
            value={config.sentryTriage}
            onChange={(event) => onConfigChange({ sentryTriage: event.target.value })}
          >
            {Object.entries(SENTRY_AUTO_SOLVE_CONFIG_META.sentryTriage.options ?? {}).map(
              ([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ),
            )}
          </select>
        </label>
        <label className="stm-field">
          <span className="text-xs font-medium text-muted-foreground">On unfixable / failure</span>
          <select
            className="stm-input"
            aria-label="On unfixable / failure"
            value={config.onFailure}
            onChange={(event) => onConfigChange({ onFailure: event.target.value })}
          >
            {Object.entries(SENTRY_AUTO_SOLVE_CONFIG_META.onFailure.options ?? {}).map(
              ([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ),
            )}
          </select>
        </label>
      </div>
      <div className="flex flex-wrap gap-4">
        <label className="stm-check">
          <input
            type="checkbox"
            checked={config.requireReproduction}
            onChange={(event) => onConfigChange({ requireReproduction: event.target.checked })}
          />
          <span>Replicate issue before solving</span>
        </label>
        <label className="stm-check">
          <input
            type="checkbox"
            checked={config.requireReview}
            onChange={(event) => onConfigChange({ requireReview: event.target.checked })}
          />
          <span>Run independent review before PR</span>
        </label>
      </div>
      {environments.data && environments.data.length > 0 ? (
        <label className="stm-field">
          <span className="text-xs font-medium text-muted-foreground">Workspace</span>
          <select
            className="stm-input"
            aria-label="Workspace"
            value={environmentId ?? ""}
            onChange={(event) =>
              onEnvironmentChange(event.target.value.length > 0 ? event.target.value : null)
            }
          >
            <option value="">Choose workspace (can pick later)</option>
            {environments.data.map((env) => (
              <option key={env.environmentId} value={env.environmentId} disabled={!env.available}>
                {env.label}
                {env.available ? "" : " (offline)"}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {execution ? (
        <div className="stm-field">
          <span className="text-xs font-medium text-muted-foreground">Default model</span>
          <ProviderModelPicker
            value={execution}
            onChange={onExecutionChange}
            routing={environmentId !== null ? { kind: "environment", environmentId } : undefined}
          />
        </div>
      ) : null}
    </div>
  );
}

function GithubAutoSolveSetup({
  template,
  projectId,
  environmentId,
  onEnvironmentChange,
  execution,
  onExecutionChange,
  config,
  onConfigChange,
}: {
  template: "github-watcher" | "github-auto-solve";
  projectId: string | null;
  environmentId: string | null;
  onEnvironmentChange(next: string | null): void;
  execution: Execution | null;
  onExecutionChange(next: Execution | null): void;
  config: {
    triggers: string;
    repoScope: string;
    repoFilter: string;
    branchScope: string;
    ignoreDependabot: boolean;
    reactionMode: string;
    deliveryMode: string;
    ciChangePolicy: string;
    requireReview: boolean;
    markNotificationRead: string;
    onFailure: string;
    customInstructions: string;
    checkEveryMs: number;
  };
  onConfigChange(patch: Partial<typeof config>): void;
}) {
  const sdk = useSdk();
  const environments = useEnvironments(projectId);
  const providers = useProviders();

  useEffect(() => {
    if (environmentId !== null || !environments.data?.length) return;
    const preferred = environments.data.find((item) => item.available && item.persistent);

    if (preferred) onEnvironmentChange(preferred.environmentId);
  }, [environmentId, environments.data, onEnvironmentChange]);

  const firstProvider = providers.providers.find((item) => item.available);

  useEffect(() => {
    if (execution !== null || !firstProvider) return;
    let cancelled = false;

    void sdk.providers
      .models(
        environmentId !== null
          ? { environmentId, providerId: firstProvider.id }
          : { providerId: firstProvider.id },
      )
      .then((catalog) => {
        if (cancelled) return;
        const firstModel = catalog.models[0];

        if (firstModel) {
          onExecutionChange({
            providerId: firstProvider.id,
            model: firstModel.id,
            reasoningLevel: firstModel.supportedReasoningEfforts[0]?.reasoningEffort ?? "high",
          });
        }
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
    };
  }, [environmentId, execution, firstProvider, onExecutionChange, sdk.providers]);

  return (
    <div className="flex flex-col gap-3 rounded-[10px] border border-border bg-card p-3">
      <h2 className="m-0 text-sm font-semibold">
        {template === "github-watcher"
          ? "GitHub Watcher Configuration"
          : "GitHub Auto-Solve Configuration"}
      </h2>
      <p className="m-0 text-xs text-muted-foreground">
        Configure defaults below. You can still customize triggers, prompts, or policies in the
        graph afterward.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="stm-field">
          <span className="text-xs font-medium text-muted-foreground">
            {GITHUB_AUTO_SOLVE_CONFIG_META.triggers.label}
          </span>
          <input
            type="text"
            className="stm-input"
            aria-label={GITHUB_AUTO_SOLVE_CONFIG_META.triggers.label}
            placeholder="ci_activity (or actions_failure, mention, all)"
            value={config.triggers}
            onChange={(event) => onConfigChange({ triggers: event.target.value })}
          />
        </label>
        <label className="stm-field">
          <span className="text-xs font-medium text-muted-foreground">Check schedule</span>
          <select
            className="stm-input"
            aria-label="GitHub check schedule"
            value={String(config.checkEveryMs)}
            onChange={(event) => onConfigChange({ checkEveryMs: Number(event.target.value) })}
          >
            {POLL_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <label className="stm-field">
          <span className="text-xs font-medium text-muted-foreground">
            {GITHUB_AUTO_SOLVE_CONFIG_META.repoScope.label}
          </span>
          <select
            className="stm-input"
            aria-label={GITHUB_AUTO_SOLVE_CONFIG_META.repoScope.label}
            value={config.repoScope}
            onChange={(event) => onConfigChange({ repoScope: event.target.value })}
          >
            {Object.entries(GITHUB_AUTO_SOLVE_CONFIG_META.repoScope.options ?? {}).map(
              ([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ),
            )}
          </select>
        </label>
        <label className="stm-field">
          <span className="text-xs font-medium text-muted-foreground">
            {GITHUB_AUTO_SOLVE_CONFIG_META.branchScope.label}
          </span>
          <select
            className="stm-input"
            aria-label={GITHUB_AUTO_SOLVE_CONFIG_META.branchScope.label}
            value={config.branchScope}
            onChange={(event) => onConfigChange({ branchScope: event.target.value })}
          >
            {Object.entries(GITHUB_AUTO_SOLVE_CONFIG_META.branchScope.options ?? {}).map(
              ([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ),
            )}
          </select>
        </label>
        {config.repoScope === "custom" || config.repoFilter.trim().length > 0 ? (
          <label className="stm-field sm:col-span-2">
            <span className="text-xs font-medium text-muted-foreground">
              {GITHUB_AUTO_SOLVE_CONFIG_META.repoFilter.label}
            </span>
            <input
              type="text"
              className="stm-input"
              aria-label={GITHUB_AUTO_SOLVE_CONFIG_META.repoFilter.label}
              placeholder="alexburlis/omnyo, alexburlis/nest"
              value={config.repoFilter}
              onChange={(event) => onConfigChange({ repoFilter: event.target.value })}
            />
          </label>
        ) : null}
        <label className="stm-field">
          <span className="text-xs font-medium text-muted-foreground">
            {GITHUB_AUTO_SOLVE_CONFIG_META.reactionMode.label}
          </span>
          <select
            className="stm-input"
            aria-label={GITHUB_AUTO_SOLVE_CONFIG_META.reactionMode.label}
            value={config.reactionMode}
            onChange={(event) => onConfigChange({ reactionMode: event.target.value })}
          >
            {Object.entries(GITHUB_AUTO_SOLVE_CONFIG_META.reactionMode.options ?? {}).map(
              ([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ),
            )}
          </select>
        </label>
        <label className="stm-field">
          <span className="text-xs font-medium text-muted-foreground">
            {GITHUB_AUTO_SOLVE_CONFIG_META.deliveryMode.label}
          </span>
          <select
            className="stm-input"
            aria-label={GITHUB_AUTO_SOLVE_CONFIG_META.deliveryMode.label}
            value={config.deliveryMode}
            onChange={(event) => onConfigChange({ deliveryMode: event.target.value })}
          >
            {Object.entries(GITHUB_AUTO_SOLVE_CONFIG_META.deliveryMode.options ?? {}).map(
              ([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ),
            )}
          </select>
        </label>
        <label className="stm-field">
          <span className="text-xs font-medium text-muted-foreground">
            {GITHUB_AUTO_SOLVE_CONFIG_META.ciChangePolicy.label}
          </span>
          <select
            className="stm-input"
            aria-label={GITHUB_AUTO_SOLVE_CONFIG_META.ciChangePolicy.label}
            value={config.ciChangePolicy}
            onChange={(event) => onConfigChange({ ciChangePolicy: event.target.value })}
          >
            {Object.entries(GITHUB_AUTO_SOLVE_CONFIG_META.ciChangePolicy.options ?? {}).map(
              ([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ),
            )}
          </select>
        </label>
        <label className="stm-field">
          <span className="text-xs font-medium text-muted-foreground">
            {GITHUB_AUTO_SOLVE_CONFIG_META.markNotificationRead.label}
          </span>
          <select
            className="stm-input"
            aria-label={GITHUB_AUTO_SOLVE_CONFIG_META.markNotificationRead.label}
            value={config.markNotificationRead}
            onChange={(event) => onConfigChange({ markNotificationRead: event.target.value })}
          >
            {Object.entries(GITHUB_AUTO_SOLVE_CONFIG_META.markNotificationRead.options ?? {}).map(
              ([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ),
            )}
          </select>
        </label>
      </div>
      <div className="flex flex-wrap gap-4">
        <label className="stm-check">
          <input
            type="checkbox"
            checked={config.ignoreDependabot}
            onChange={(event) => onConfigChange({ ignoreDependabot: event.target.checked })}
          />
          <span>Ignore Dependabot runs</span>
        </label>
        <label className="stm-check">
          <input
            type="checkbox"
            checked={config.requireReview}
            onChange={(event) => onConfigChange({ requireReview: event.target.checked })}
          />
          <span>Run independent review before PR</span>
        </label>
      </div>
      <label className="stm-field">
        <span className="text-xs font-medium text-muted-foreground">
          {GITHUB_AUTO_SOLVE_CONFIG_META.customInstructions.label}
        </span>
        <input
          type="text"
          className="stm-input"
          aria-label={GITHUB_AUTO_SOLVE_CONFIG_META.customInstructions.label}
          placeholder="Optional guidance for investigating & fixing events"
          value={config.customInstructions}
          onChange={(event) => onConfigChange({ customInstructions: event.target.value })}
        />
      </label>
      {environments.data && environments.data.length > 0 ? (
        <label className="stm-field">
          <span className="text-xs font-medium text-muted-foreground">Workspace</span>
          <select
            className="stm-input"
            aria-label="GitHub Workspace"
            value={environmentId ?? ""}
            onChange={(event) =>
              onEnvironmentChange(event.target.value.length > 0 ? event.target.value : null)
            }
          >
            <option value="">Choose workspace (can pick later)</option>
            {environments.data.map((env) => (
              <option key={env.environmentId} value={env.environmentId} disabled={!env.available}>
                {env.label}
                {env.available ? "" : " (offline)"}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {execution ? (
        <div className="stm-field">
          <span className="text-xs font-medium text-muted-foreground">Default model</span>
          <ProviderModelPicker
            value={execution}
            onChange={onExecutionChange}
            routing={environmentId !== null ? { kind: "environment", environmentId } : undefined}
          />
        </div>
      ) : null}
    </div>
  );
}

export function NewMachine({ initialTemplate }: { initialTemplate?: MachineTemplate }) {
  const context = experimental_useAppContext();
  const sdk = useSdk();
  const client = useSmClient();
  const go = useGo();
  const startTemplate = initialTemplate ?? "blank";
  const [template, setTemplate] = useState<MachineTemplate>(startTemplate);

  const [name, setName] = useState(
    startTemplate === "sentry-auto-solve"
      ? "Sentry Auto-Solve"
      : startTemplate === "github-watcher"
        ? "GitHub Events Watcher"
        : startTemplate === "github-auto-solve"
          ? "GitHub Auto-Solve"
          : "",
  );

  const [description, setDescription] = useState("");
  const [projectId, setProjectId] = useState<string | null>(context.projectId);
  const [projects, setProjects] = useState<ProjectOption[] | null>(null);
  const [environmentId, setEnvironmentId] = useState<string | null>(null);
  const [execution, setExecution] = useState<Execution | null>(null);
  const [importedJson, setImportedJson] = useState("");

  const [autoSolveConfig, setAutoSolveConfig] = useState<{
    deliveryMode: string;
    targetBranch: string;
    mergeMethod: string;
    requireReproduction: boolean;
    requireReview: boolean;
    sentryTriage: string;
    onFailure: string;
    checkEveryMs: number;
  }>({
    deliveryMode: SENTRY_AUTO_SOLVE_DEFAULTS.deliveryMode,
    targetBranch: SENTRY_AUTO_SOLVE_DEFAULTS.targetBranch,
    mergeMethod: SENTRY_AUTO_SOLVE_DEFAULTS.mergeMethod,
    requireReproduction: SENTRY_AUTO_SOLVE_DEFAULTS.requireReproduction,
    requireReview: SENTRY_AUTO_SOLVE_DEFAULTS.requireReview,
    sentryTriage: SENTRY_AUTO_SOLVE_DEFAULTS.sentryTriage,
    onFailure: SENTRY_AUTO_SOLVE_DEFAULTS.onFailure,
    checkEveryMs: 600_000,
  });

  const [githubConfig, setGithubConfig] = useState<{
    triggers: string;
    repoScope: string;
    repoFilter: string;
    branchScope: string;
    ignoreDependabot: boolean;
    reactionMode: string;
    deliveryMode: string;
    ciChangePolicy: string;
    requireReview: boolean;
    markNotificationRead: string;
    onFailure: string;
    customInstructions: string;
    checkEveryMs: number;
  }>({
    triggers: GITHUB_WATCHER_DEFAULTS.triggers,
    repoScope:
      startTemplate === "github-auto-solve"
        ? GITHUB_AUTO_SOLVE_DEFAULTS.repoScope
        : GITHUB_WATCHER_DEFAULTS.repoScope,
    repoFilter: GITHUB_WATCHER_DEFAULTS.repoFilter,
    branchScope: GITHUB_WATCHER_DEFAULTS.branchScope,
    ignoreDependabot: GITHUB_WATCHER_DEFAULTS.ignoreDependabot,
    reactionMode: GITHUB_WATCHER_DEFAULTS.reactionMode,
    deliveryMode: GITHUB_WATCHER_DEFAULTS.deliveryMode,
    ciChangePolicy: GITHUB_WATCHER_DEFAULTS.ciChangePolicy,
    requireReview: GITHUB_WATCHER_DEFAULTS.requireReview,
    markNotificationRead: GITHUB_WATCHER_DEFAULTS.markNotificationRead,
    onFailure: GITHUB_WATCHER_DEFAULTS.onFailure,
    customInstructions: GITHUB_WATCHER_DEFAULTS.customInstructions,
    checkEveryMs: 600_000,
  });

  const [error, setError] = useState<SmError | null>(null);
  const [pending, setPending] = useState(false);
  const [requestId] = useState(newRequestId);
  const nameId = useId();
  const descriptionId = useId();
  const projectFieldId = useId();

  useEffect(() => {
    if (context.projectId !== null) return;

    let cancelled = false;

    sdk.projects
      .list()
      .then((list) => {
        if (!cancelled) {
          const mapped = list.map((project) => ({ id: project.id, name: project.name }));
          setProjects(mapped);

          if (
            (initialTemplate === "sentry-auto-solve" ||
              initialTemplate === "github-watcher" ||
              initialTemplate === "github-auto-solve") &&
            mapped.length > 0 &&
            mapped[0]
          ) {
            setProjectId(mapped[0].id);
          }
        }
      })
      .catch((caught: Error) => {
        if (!cancelled) setError(errorFromCatch(caught));
      });

    return () => {
      cancelled = true;
    };
  }, [context.projectId, initialTemplate, sdk]);

  const nameError =
    name.trim().length === 0
      ? "Enter a title."
      : name.length > 60
        ? "Use 60 characters or fewer."
        : null;

  const chooseTemplate = (next: MachineTemplate) => {
    setTemplate(next);

    if (next === "sentry-auto-solve" && name.trim().length === 0) {
      setName("Sentry Auto-Solve");
    } else if (next === "github-watcher") {
      setGithubConfig((current) => ({ ...current, repoScope: GITHUB_WATCHER_DEFAULTS.repoScope }));

      if (name.trim().length === 0) setName("GitHub Events Watcher");
    } else if (next === "github-auto-solve") {
      setGithubConfig((current) => ({
        ...current,
        repoScope: GITHUB_AUTO_SOLVE_DEFAULTS.repoScope,
      }));

      if (name.trim().length === 0) setName("GitHub Auto-Solve");
    }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();

    if (nameError !== null || projectId === null) return;

    setPending(true);
    setError(null);

    try {
      let document: SmInput<"sm_machine_create">["document"] | undefined;

      if (importedJson.trim().length > 0) {
        const parsedJson: unknown = JSON.parse(importedJson);
        document = editorDraftInputSchema.parse(parsedJson);
      }

      const payload: SmInput<"sm_machine_create"> = {
        projectId,
        name: name.trim(),
        description: description.trim(),
        template: document ? "blank" : template,
        requestId,
      };

      if (environmentId !== null) payload.environmentId = environmentId;

      if (document !== undefined) {
        payload.document = document;
      } else if (template === "sentry-auto-solve") {
        payload.checkEveryMs = autoSolveConfig.checkEveryMs;
        payload.initialContext = {
          deliveryMode: autoSolveConfig.deliveryMode,
          targetBranch: autoSolveConfig.targetBranch.trim(),
          mergeMethod: autoSolveConfig.mergeMethod,
          requireReproduction: autoSolveConfig.requireReproduction,
          requireReview: autoSolveConfig.requireReview,
          sentryTriage: autoSolveConfig.sentryTriage,
          onFailure: autoSolveConfig.onFailure,
        };

        if (execution !== null) payload.defaultExecution = execution;
      } else if (template === "github-watcher" || template === "github-auto-solve") {
        payload.checkEveryMs = githubConfig.checkEveryMs;
        payload.initialContext = {
          triggers: githubConfig.triggers.trim() || "ci_activity",
          repoScope: githubConfig.repoScope,
          repoFilter: githubConfig.repoFilter.trim(),
          branchScope: githubConfig.branchScope,
          ignoreDependabot: githubConfig.ignoreDependabot,
          reactionMode: githubConfig.reactionMode,
          deliveryMode: githubConfig.deliveryMode,
          ciChangePolicy: githubConfig.ciChangePolicy,
          requireReview: githubConfig.requireReview,
          markNotificationRead: githubConfig.markNotificationRead,
          onFailure: githubConfig.onFailure,
          customInstructions: githubConfig.customInstructions.trim(),
        };

        if (execution !== null) payload.defaultExecution = execution;
      }

      const created = await client.call("sm_machine_create", payload);

      go({ screen: "draft", machineId: created.machineId, selection: null }, { replace: true });
    } catch (caught) {
      setError(errorFromCatch(caught instanceof Error ? caught : null));
      setPending(false);
    }
  };

  return (
    <Page
      crumbs={[
        { label: "State machines", route: { screen: "list" } },
        { label: "New machine", route: null },
      ]}
      title="New machine"
    >
      <form className="flex flex-col gap-4 max-w-[600px]" onSubmit={(event) => void submit(event)}>
        <fieldset className="stm-choice-cards">
          <legend className="text-xs font-medium text-muted-foreground p-0">Start from</legend>
          {TEMPLATES.map((option) => (
            <label
              key={option.value}
              className={`stm-choice-card${template === option.value ? " stm-choice-card--selected" : ""}`}
            >
              <input
                type="radio"
                name="template"
                value={option.value}
                checked={template === option.value}
                onChange={() => chooseTemplate(option.value)}
              />
              <span className="font-medium">{option.title}</span>
              <span className="text-muted-foreground">{option.body}</span>
            </label>
          ))}
        </fieldset>
        {context.projectId === null ? (
          <Field label="Project" htmlFor={projectFieldId}>
            <select
              id={projectFieldId}
              className="stm-input"
              value={projectId ?? ""}
              onChange={(event) => {
                setProjectId(event.target.value.length > 0 ? event.target.value : null);
                setEnvironmentId(null);
              }}
            >
              <option value="">
                {projects === null ? "Loading projects…" : "Choose a project"}
              </option>
              {(projects ?? []).map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </select>
          </Field>
        ) : null}
        {(template === "github-watcher" || template === "github-auto-solve") &&
        importedJson.trim().length === 0 ? (
          <GithubAutoSolveSetup
            template={template}
            projectId={projectId}
            environmentId={environmentId}
            onEnvironmentChange={setEnvironmentId}
            execution={execution}
            onExecutionChange={setExecution}
            config={githubConfig}
            onConfigChange={(patch) => setGithubConfig((current) => ({ ...current, ...patch }))}
          />
        ) : null}
        {template === "sentry-auto-solve" && importedJson.trim().length === 0 ? (
          <SentryAutoSolveSetup
            projectId={projectId}
            environmentId={environmentId}
            onEnvironmentChange={setEnvironmentId}
            execution={execution}
            onExecutionChange={setExecution}
            config={autoSolveConfig}
            onConfigChange={(patch) => setAutoSolveConfig((current) => ({ ...current, ...patch }))}
          />
        ) : null}
        <Field label="Title" htmlFor={nameId} error={name.length > 0 ? nameError : null}>
          <input
            id={nameId}
            className="stm-input"
            value={name}
            maxLength={60}
            required
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <Field label="Description" htmlFor={descriptionId} hint="Optional.">
          <input
            id={descriptionId}
            className="stm-input"
            value={description}
            maxLength={140}
            onChange={(event) => setDescription(event.target.value)}
          />
        </Field>
        <details>
          <summary className="text-xs font-medium text-muted-foreground cursor-pointer">
            Or import a state machine JSON file
          </summary>
          <div className="mt-2 flex flex-col gap-2">
            <input
              type="file"
              accept=".json,.state-machine.json"
              onChange={(event) => {
                const file = event.target.files?.[0];

                if (!file) return;

                void file.text().then((text) => {
                  setImportedJson(text);

                  if (name.trim().length === 0) {
                    setName(file.name.replace(/\.state-machine\.json$|\.json$/iu, ""));
                  }
                });
              }}
            />
            <textarea
              className="stm-input stm-textarea font-mono text-xs"
              rows={4}
              placeholder="Paste state machine definition JSON (optional)…"
              value={importedJson}
              onChange={(event) => setImportedJson(event.target.value)}
            />
          </div>
        </details>
        {error === null ? null : <ErrorAlert error={error} subject="project" />}
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="submit"
            variant="primary"
            disabled={nameError !== null || projectId === null}
            pending={pending}
          >
            Create
          </Button>
          <Button variant="ghost" onClick={() => go({ screen: "list" })}>
            Cancel
          </Button>
        </div>
      </form>
    </Page>
  );
}
