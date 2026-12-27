import type {
  AgentAction,
  ContextSchema,
  GuardExpression,
  JsonObject,
  PatchOperation,
  TransitionDefinition,
  Trigger,
  TypedField,
} from "../src/contracts/definition.js";
import { githubAutoSolveEffects } from "../src/contracts/github-workflow.js";
import {
  createEmptyDraft,
  DEFAULT_AGENT_PERMISSION_MODE,
  type EditorDraft,
} from "../src/definition/draft.js";

const sharedPolicyDefaults = {
  repoFilter: "",
  branchScope: "default-branch",
  ignoreDependabot: true,
  maxAgeDays: 7,
  reactionMode: "auto-fix-pr",
  deliveryMode: "draft-pr",
  targetBranch: "",
  mergeMethod: "squash",
  ciChangePolicy: "draft-pr-broken-workflow-only",
  requireReview: true,
  markNotificationRead: "on-pr",
  onFailure: "skip-and-continue",
  dailyLimit: 5,
  cooldownHours: 24,
  customInstructions: "",
} as const;

export const GITHUB_WATCHER_DEFAULTS = {
  triggers: "ci_activity",
  repoScope: "all-tracked",
  ...sharedPolicyDefaults,
  workerProviderId: "",
  workerModel: "",
  workerReasoningLevel: "",
} as const;

export const GITHUB_AUTO_SOLVE_DEFAULTS = {
  runMode: "watch",
  triggers: "ci_activity",
  repoScope: "project",
  ...sharedPolicyDefaults,
} as const;

export const GITHUB_AUTO_SOLVE_CONFIG_META: Record<
  keyof typeof GITHUB_WATCHER_DEFAULTS | keyof typeof GITHUB_AUTO_SOLVE_DEFAULTS,
  { label: string; hint: string; options?: Record<string, string> }
> = {
  runMode: {
    label: "Run mode",
    hint: "Continuous project watcher or single-event dispatched run",
    options: {
      watch: "Continuous watch loop",
      "single-event": "Single dispatched event",
    },
  },
  triggers: {
    label: "GitHub event triggers",
    hint: 'Comma-separated triggers: ci_activity (default), actions_failure, mention, review_requested, comment, assign, author, security_alert, state_change, or "all"',
  },
  repoScope: {
    label: "Repository scope",
    hint: "Which workspace-github repositories to monitor",
    options: {
      "all-tracked": "All tracked GitHub repositories",
      project: "Only this Omnyo project's repositories",
      custom: "Only repos listed in Repository filter",
    },
  },
  repoFilter: {
    label: "Repository filter",
    hint: "Optional comma-separated owner/repo list (required when Repository scope is custom)",
  },
  branchScope: {
    label: "Branch scope",
    hint: "Which branches CI failure triggers monitor",
    options: {
      "default-branch": "Default branch only",
      "default-and-prs": "Default branch & open PR branches",
      all: "All branches",
    },
  },
  ignoreDependabot: {
    label: "Ignore Dependabot runs",
    hint: "Skip Dependabot dynamic npm_and_yarn update failures",
  },
  maxAgeDays: {
    label: "Max event age (days)",
    hint: "Ignore notifications or workflow failures older than this many days",
  },
  reactionMode: {
    label: "Reaction mode",
    hint: "Whether to open fix PRs or post an investigation summary only",
    options: {
      "auto-fix-pr": "Investigate, fix, review & deliver",
      "investigate-only": "Investigate & report only (no PRs)",
    },
  },
  deliveryMode: {
    label: "Delivery mode",
    hint: "How verified code fixes are delivered",
    options: {
      local: "Fix & keep local commit",
      "draft-pr": "Fix & create draft PR",
      pr: "Fix & create ready PR",
      "pr-auto-merge": "Fix, create PR & auto-merge",
    },
  },
  targetBranch: {
    label: "Target branch",
    hint: "Branch PRs target (blank uses the repository default branch)",
  },
  mergeMethod: {
    label: "Merge method",
    hint: "GitHub merge strategy when auto-merge is enabled",
    options: {
      squash: "Squash and merge",
      merge: "Create a merge commit",
      rebase: "Rebase and merge",
    },
  },
  ciChangePolicy: {
    label: "CI workflow change policy",
    hint: "How to handle rare cases where .github/workflows/* itself is broken",
    options: {
      "draft-pr-broken-workflow-only":
        "Suggest in PR/chat; Draft PR only if workflow itself is broken",
      "suggest-only": "Never edit workflows; suggest improvements in PR/chat only",
      "allow-ci-pr": "Allow flagged Draft PR for genuine workflow defects",
    },
  },
  requireReview: {
    label: "Independent review",
    hint: "Run a read-only reviewer before opening a PR",
  },
  markNotificationRead: {
    label: "Notification read policy",
    hint: "When to mark the originating GitHub notification as read",
    options: {
      "on-pr": "Mark read after PR creation",
      "on-handled": "Mark read when handled or reported",
      never: "Leave notifications unread",
    },
  },
  onFailure: {
    label: "On unfixable / failure",
    hint: "What to do if investigation, fix, or PR delivery fails",
    options: {
      "skip-and-continue": "Clean up & continue",
      "pause-for-review": "Pause & ask a person",
    },
  },
  dailyLimit: {
    label: "Daily attempt limit",
    hint: "Maximum automatic investigations per UTC day",
  },
  cooldownHours: {
    label: "Failure retry cooldown (hours)",
    hint: "Hours before retrying the same failed event key",
  },
  customInstructions: {
    label: "Custom instructions",
    hint: "Optional guidance passed to investigation and fix agents",
  },
  workerProviderId: {
    label: "Worker provider",
    hint: "Provider ID used when dispatching per-project auto-fix runs (blank picks available default)",
  },
  workerModel: {
    label: "Worker model",
    hint: "Model ID used when dispatching per-project auto-fix runs",
  },
  workerReasoningLevel: {
    label: "Worker reasoning",
    hint: "Reasoning effort used when dispatching per-project auto-fix runs",
  },
};

export const GITHUB_WATCHER_CONFIG_META = GITHUB_AUTO_SOLVE_CONFIG_META;

type EdgeSpec = [
  id: string,
  from: string,
  to: string,
  trigger: Trigger,
  label: string,
  guard?: GuardExpression | null,
  contextPatch?: PatchOperation[],
];

function buildTransitions(edges: EdgeSpec[]): TransitionDefinition[] {
  const priorityBySourceTrigger = new Map<string, number>();

  return edges.map(([id, from, to, trigger, _label, guard = null, contextPatch = []]) => {
    const key = `${from}:${trigger.kind}`;
    const priority = priorityBySourceTrigger.get(key) ?? 0;
    priorityBySourceTrigger.set(key, priority + 1);

    return { id: `tr_${id}`, from, to, trigger, guard, contextPatch, priority };
  });
}

function githubCommandState(input: {
  id: string;
  title: string;
  subtitle: string;
  operation: keyof typeof githubAutoSolveEffects;
  deadlineMs: number;
  environmentId: string | null;
}): EditorDraft["states"][number] {
  const effect = githubAutoSolveEffects[input.operation];

  return {
    id: input.id,
    kind: "command",
    title: input.title,
    subtitle: input.subtitle,
    action: {
      argv: [
        { literal: "omnyo" },
        { literal: "workspace-github" },
        { literal: "auto-solve" },
        { literal: input.operation },
      ],
      shell: false,
      cwd: ".",
      environmentId: input.environmentId,
      successExitCodes: [0],
      retrySafety: "never",
    },
    deadlineMs: input.deadlineMs,
    maxAttempts: 1,
    effect,
    effectTarget: "Workspace GitHub plugin & target project repository",
    annotations: {
      category:
        input.operation === "create-pr" || input.operation === "merge-pr"
          ? "release"
          : "repository",
    },
  };
}

const blankEvent = {
  runId: "",
  eventKey: "",
  eventKind: "",
  eventReason: "",
  notificationId: "",
  githubRepository: "",
  targetProjectId: "",
  targetHostId: "",
  targetRepoPath: "",
  workflowName: "",
  workflowRunId: "",
  headBranch: "",
  headSha: "",
  baseBranch: "",
  eventTitle: "",
  eventUrl: "",
  eventSummary: "",
};

const blankProgress = {
  worktreePath: "",
  branch: "",
  baseSha: "",
  classification: "",
  rootCause: "",
  reproCommand: "",
  fixPlan: "",
  ciSuggestions: "",
  solveCiSuggestions: "",
  commitSha: "",
  fixSummary: "",
  verificationReport: "",
  reviewSummary: "",
  reviewFeedback: "",
  reviewAttempted: false,
  prNumber: 0,
  prUrl: "",
  prHeadSha: "",
  mergeCommit: "",
};

function resetFields(values: Record<string, string | number | boolean>): PatchOperation[] {
  return Object.entries(values).map(([field, value]) => ({ op: "set", path: [field], value }));
}

function resultPatch(field: string, source = field): PatchOperation {
  return { op: "set", path: [field], value: { root: "result", segments: [source] } };
}

function clearEventPatches(outcome: string): PatchOperation[] {
  return [...resetFields(blankEvent), { op: "set", path: ["lastOutcome"], value: outcome }];
}

function eventFoundPatches(): PatchOperation[] {
  return Object.keys(blankEvent).map((field) => resultPatch(field));
}

interface GithubDraftInput {
  machineId: string;
  name?: string;
  description?: string;
  environmentId?: string | null;
  defaultExecution?: AgentAction["execution"] | null;
  checkEveryMs?: number;
  initialContext?: Partial<JsonObject>;
}

function pollingEdges(): EdgeSpec[] {
  return [
    ["idle", "check-events", "watch", { kind: "result", outcome: "no-events" }, "no new events"],
    ["check_err", "check-events", "handle-error", { kind: "failed" }, "check failed"],
    ["check_timeout", "check-events", "handle-error", { kind: "timed-out" }, "check timed out"],
    ["wake_timer", "watch", "check-events", { kind: "timer" }, "poll schedule"],
    [
      "wake_manual",
      "watch",
      "check-events",
      { kind: "event", eventType: "github.check-now" },
      "check now",
    ],
  ];
}

function watchState(checkEveryMs: number): EditorDraft["states"][number] {
  return {
    id: "watch",
    kind: "wait",
    title: "Watch GitHub",
    subtitle: "poll + check-now",
    triggers: [
      { kind: "check", everyMs: checkEveryMs },
      { kind: "event", eventType: "github.check-now", filter: {} },
    ],
  };
}

function policyFields(): ContextSchema["properties"] {
  return {
    triggers: { type: "string", maxLength: 500, readOnly: true },
    repoScope: {
      type: "string",
      enum: ["all-tracked", "project", "custom"],
      readOnly: true,
    },
    repoFilter: { type: "string", maxLength: 2000, readOnly: true },
    branchScope: {
      type: "string",
      enum: ["default-branch", "default-and-prs", "all"],
      readOnly: true,
    },
    ignoreDependabot: { type: "boolean", readOnly: true },
    maxAgeDays: { type: "integer", minimum: 1, maximum: 90, readOnly: true },
    reactionMode: {
      type: "string",
      enum: ["auto-fix-pr", "investigate-only"],
      readOnly: true,
    },
    deliveryMode: {
      type: "string",
      enum: ["local", "draft-pr", "pr", "pr-auto-merge"],
      readOnly: true,
    },
    targetBranch: { type: "string", maxLength: 200, readOnly: true },
    mergeMethod: { type: "string", enum: ["squash", "merge", "rebase"], readOnly: true },
    ciChangePolicy: {
      type: "string",
      enum: ["suggest-only", "draft-pr-broken-workflow-only", "allow-ci-pr"],
      readOnly: true,
    },
    requireReview: { type: "boolean", readOnly: true },
    markNotificationRead: {
      type: "string",
      enum: ["never", "on-pr", "on-handled"],
      readOnly: true,
    },
    onFailure: {
      type: "string",
      enum: ["skip-and-continue", "pause-for-review"],
      readOnly: true,
    },
    dailyLimit: { type: "integer", minimum: 1, maximum: 100, readOnly: true },
    cooldownHours: { type: "integer", minimum: 1, maximum: 168, readOnly: true },
    customInstructions: { type: "string", maxLength: 4000, readOnly: true },
  };
}

function eventFields(): ContextSchema["properties"] {
  return {
    runId: { type: "string", maxLength: 160 },
    eventKey: { type: "string", maxLength: 400 },
    eventKind: { type: "string", maxLength: 64 },
    eventReason: { type: "string", maxLength: 64 },
    notificationId: { type: "string", maxLength: 120 },
    githubRepository: { type: "string", maxLength: 200 },
    targetProjectId: { type: "string", maxLength: 160 },
    targetHostId: { type: "string", maxLength: 160 },
    targetRepoPath: { type: "string", maxLength: 1000 },
    workflowName: { type: "string", maxLength: 200 },
    workflowRunId: { type: "string", maxLength: 64 },
    headBranch: { type: "string", maxLength: 200 },
    headSha: { type: "string", maxLength: 64 },
    baseBranch: { type: "string", maxLength: 200 },
    eventTitle: { type: "string", maxLength: 400 },
    eventUrl: { type: "string", maxLength: 500 },
    eventSummary: { type: "string", maxLength: 8192 },
  };
}

export function createGithubWatcherDraft(input: GithubDraftInput): EditorDraft {
  const draft = createEmptyDraft({
    machineId: input.machineId,
    name: input.name ?? "GitHub Events Watcher",
    description:
      input.description ??
      "Polls GitHub notifications and CI failures across tracked repositories and dispatches isolated investigations inside each target project.",
  });

  const environmentId = input.environmentId ?? null;
  const checkEveryMs = Math.max(30_000, Math.min(86_400_000, input.checkEveryMs ?? 600_000));

  const edges: EdgeSpec[] = [
    [
      "found",
      "check-events",
      "dispatch-project",
      { kind: "result", outcome: "event-found" },
      "event found",
      null,
      [
        ...eventFoundPatches(),
        { op: "set", path: ["dispatchedInstanceId"], value: "" },
        { op: "set", path: ["dispatchedHomeThreadId"], value: "" },
        { op: "set", path: ["lastOutcome"], value: "event-found" },
      ],
    ],
    ...pollingEdges(),
    [
      "dispatched",
      "dispatch-project",
      "watch",
      { kind: "result", outcome: "dispatched" },
      "launched in project",
      null,
      [
        ...clearEventPatches("dispatched"),
        resultPatch("dispatchedInstanceId"),
        resultPatch("dispatchedHomeThreadId"),
      ],
    ],
    [
      "unroutable",
      "dispatch-project",
      "watch",
      { kind: "result", outcome: "unroutable" },
      "unroutable repo",
      null,
      clearEventPatches("unroutable"),
    ],
    [
      "already_active",
      "dispatch-project",
      "watch",
      { kind: "result", outcome: "already-active" },
      "already active",
      null,
      clearEventPatches("already-active"),
    ],
    ["dispatch_err", "dispatch-project", "handle-error", { kind: "failed" }, "dispatch failed"],
    [
      "dispatch_timeout",
      "dispatch-project",
      "handle-error",
      { kind: "timed-out" },
      "dispatch timed out",
    ],
    [
      "error_pause",
      "handle-error",
      "needs-person",
      { kind: "always" },
      "pause for review",
      { eq: [{ root: "context", segments: ["onFailure"] }, "pause-for-review"] },
    ],
    [
      "error_skip",
      "handle-error",
      "watch",
      { kind: "always" },
      "skip & wait",
      null,
      clearEventPatches("error-skipped"),
    ],
    [
      "person_retry_check",
      "needs-person",
      "check-events",
      { kind: "decision", decisionId: "retry-check" },
      "recheck GitHub",
    ],
    [
      "person_skip",
      "needs-person",
      "watch",
      { kind: "decision", decisionId: "skip-event" },
      "skip event",
      null,
      clearEventPatches("skipped"),
    ],
    [
      "person_wait",
      "needs-person",
      "watch",
      { kind: "decision", decisionId: "wait-next" },
      "sleep until next",
    ],
  ];

  const transitions = buildTransitions(edges);

  const workerDefaults: JsonObject = input.defaultExecution
    ? {
        workerProviderId: input.defaultExecution.providerId,
        workerModel: input.defaultExecution.model,
        workerReasoningLevel: input.defaultExecution.reasoningLevel,
      }
    : {};

  const mergedInitialContext: JsonObject = {
    ...GITHUB_WATCHER_DEFAULTS,
    ...workerDefaults,
    ...blankEvent,
    dispatchedInstanceId: "",
    dispatchedHomeThreadId: "",
    lastOutcome: "",
    ...input.initialContext,
  };

  return {
    ...draft,
    initialStateId: "check-events",
    contextSchema: {
      type: "object",
      properties: {
        ...policyFields(),
        workerProviderId: { type: "string", maxLength: 120, readOnly: true },
        workerModel: { type: "string", maxLength: 160, readOnly: true },
        workerReasoningLevel: { type: "string", maxLength: 64, readOnly: true },
        ...eventFields(),
        dispatchedInstanceId: { type: "string", maxLength: 160 },
        dispatchedHomeThreadId: { type: "string", maxLength: 160 },
        lastOutcome: { type: "string", maxLength: 120 },
      },
      required: [
        "triggers",
        "repoScope",
        "repoFilter",
        "branchScope",
        "ignoreDependabot",
        "maxAgeDays",
        "reactionMode",
        "deliveryMode",
        "targetBranch",
        "mergeMethod",
        "ciChangePolicy",
        "requireReview",
        "markNotificationRead",
        "onFailure",
        "dailyLimit",
        "cooldownHours",
        "customInstructions",
        "workerProviderId",
        "workerModel",
        "workerReasoningLevel",
        ...Object.keys(blankEvent),
        "dispatchedInstanceId",
        "dispatchedHomeThreadId",
        "lastOutcome",
      ],
      additionalProperties: false,
    },
    initialContext: mergedInitialContext,
    states: [
      watchState(checkEveryMs),
      githubCommandState({
        id: "check-events",
        title: "Check GitHub",
        subtitle: "poll notifications & CI",
        operation: "check-events",
        deadlineMs: 180_000,
        environmentId,
      }),
      githubCommandState({
        id: "dispatch-project",
        title: "Launch in project",
        subtitle: "start auto-solve run",
        operation: "dispatch-project",
        deadlineMs: 180_000,
        environmentId,
      }),
      {
        id: "handle-error",
        kind: "choice",
        title: "On error",
        subtitle: "onFailure",
      },
      {
        id: "needs-person",
        kind: "manual",
        title: "Needs review",
        subtitle: "paused on error",
        prompt:
          "Inspect the watcher state for context.githubRepository (context.eventTitle) before choosing how to continue.",
        decisions: [
          {
            id: "retry-check",
            label: "Recheck GitHub now",
            evidenceRequired: false,
            evidencePrompt: "",
          },
          {
            id: "skip-event",
            label: "Skip event & continue",
            evidenceRequired: false,
            evidencePrompt: "",
          },
          {
            id: "wait-next",
            label: "Sleep until next check",
            evidenceRequired: false,
            evidencePrompt: "",
          },
        ],
      },
    ],
    transitions,
    layout: {
      initial: { x: 80, y: 0 },
      nodes: {
        "check-events": { x: 80, y: 80 },
        "dispatch-project": { x: 380, y: 80 },
        watch: { x: 80, y: 340 },
        "handle-error": { x: 380, y: 340 },
        "needs-person": { x: 380, y: 600 },
      },
      edges: {},
      edgeLabels: Object.fromEntries(edges.map(([id, , , , label]) => [`tr_${id}`, label])),
    },
  };
}

function investigationPatches(
  classification: "code-defect" | "both" | "ci-config-defect",
): PatchOperation[] {
  return [
    { op: "set", path: ["classification"], value: classification },
    resultPatch("rootCause"),
    resultPatch("reproCommand"),
    resultPatch("fixPlan"),
    resultPatch("ciSuggestions"),
  ];
}

function fixedPatches(): PatchOperation[] {
  return [
    resultPatch("commitSha"),
    resultPatch("fixSummary", "summary"),
    resultPatch("verificationReport"),
    resultPatch("solveCiSuggestions", "ciSuggestions"),
    { op: "set", path: ["lastOutcome"], value: "fixed" },
  ];
}

function cannotFixPatches(): PatchOperation[] {
  return [
    resultPatch("fixSummary", "reason"),
    { op: "set", path: ["lastOutcome"], value: "cannot-fix" },
  ];
}

function investigationFields(suggestionMinLength: 0 | 1): TypedField[] {
  return [
    {
      name: "rootCause",
      schema: { type: "string", minLength: 1, maxLength: 4000 },
      required: true,
    },
    {
      name: "reproCommand",
      schema: { type: "string", minLength: 1, maxLength: 2000 },
      required: true,
    },
    {
      name: "fixPlan",
      schema: { type: "string", minLength: 1, maxLength: 4000 },
      required: true,
    },
    {
      name: "ciSuggestions",
      schema: { type: "string", minLength: suggestionMinLength, maxLength: 4000 },
      required: true,
    },
  ];
}

function solverResult(): AgentAction["result"] {
  return {
    outcomes: [
      {
        name: "fixed",
        fields: [
          {
            name: "commitSha",
            schema: { type: "string", minLength: 7, maxLength: 64 },
            required: true,
          },
          {
            name: "summary",
            schema: { type: "string", minLength: 1, maxLength: 4000 },
            required: true,
          },
          {
            name: "verificationReport",
            schema: { type: "string", minLength: 1, maxLength: 4000 },
            required: true,
          },
          {
            name: "ciSuggestions",
            schema: { type: "string", minLength: 0, maxLength: 4000 },
            required: true,
          },
        ],
      },
      {
        name: "cannot-fix",
        fields: [
          {
            name: "reason",
            schema: { type: "string", minLength: 1, maxLength: 2000 },
            required: true,
          },
        ],
      },
    ],
  };
}

function clearAutoSolveEventPatches(outcome: string): PatchOperation[] {
  return [...clearEventPatches(outcome), ...resetFields(blankProgress)];
}

export function createGithubAutoSolveDraft(input: GithubDraftInput): EditorDraft {
  const draft = createEmptyDraft({
    machineId: input.machineId,
    name: input.name ?? "GitHub Auto-Solve",
    description:
      input.description ??
      "Investigates failing GitHub CI runs or notifications in an isolated worktree, fixes root causes, runs independent review, and opens Draft PRs.",
  });

  const environmentId = input.environmentId ?? null;
  const execution = input.defaultExecution ?? null;
  const checkEveryMs = Math.max(30_000, Math.min(86_400_000, input.checkEveryMs ?? 600_000));

  const edges: EdgeSpec[] = [
    [
      "entry_dispatched",
      "entry-route",
      "prepare-worktree",
      { kind: "always" },
      "preloaded event",
      { ne: [{ root: "context", segments: ["eventKey"] }, ""] },
    ],
    ["entry_poll", "entry-route", "check-events", { kind: "always" }, "poll GitHub"],
    [
      "found",
      "check-events",
      "prepare-worktree",
      { kind: "result", outcome: "event-found" },
      "event found",
      null,
      [
        ...eventFoundPatches(),
        ...resetFields(blankProgress),
        { op: "set", path: ["lastOutcome"], value: "investigating" },
      ],
    ],
    ...pollingEdges(),
    [
      "wt_ready",
      "prepare-worktree",
      "investigate",
      { kind: "result", outcome: "ready" },
      "worktree ready",
      null,
      [
        resultPatch("worktreePath"),
        resultPatch("branch"),
        resultPatch("baseBranch"),
        resultPatch("baseSha"),
        { op: "set", path: ["lastOutcome"], value: "investigating" },
      ],
    ],
    [
      "wt_already_fixed",
      "prepare-worktree",
      "cleanup",
      { kind: "result", outcome: "already-fixed" },
      "already passing",
      null,
      [{ op: "set", path: ["lastOutcome"], value: "already-fixed" }],
    ],
    [
      "wt_skipped",
      "prepare-worktree",
      "cleanup",
      { kind: "result", outcome: "skipped" },
      "skipped",
      null,
      [{ op: "set", path: ["lastOutcome"], value: "skipped" }],
    ],
    ["wt_err", "prepare-worktree", "handle-error", { kind: "failed" }, "worktree failed"],
    ["wt_timeout", "prepare-worktree", "handle-error", { kind: "timed-out" }, "worktree timed out"],
    [
      "inv_code",
      "investigate",
      "route-investigation",
      { kind: "result", outcome: "code-defect" },
      "code defect",
      null,
      investigationPatches("code-defect"),
    ],
    [
      "inv_both",
      "investigate",
      "route-investigation",
      { kind: "result", outcome: "both" },
      "code + CI note",
      null,
      investigationPatches("both"),
    ],
    [
      "inv_ci",
      "investigate",
      "route-investigation",
      { kind: "result", outcome: "ci-config-defect" },
      "broken CI config",
      null,
      investigationPatches("ci-config-defect"),
    ],
    [
      "inv_report",
      "investigate",
      "route-investigation",
      { kind: "result", outcome: "report-only" },
      "report only",
      null,
      [
        { op: "set", path: ["classification"], value: "report-only" },
        resultPatch("fixSummary", "summary"),
        resultPatch("ciSuggestions"),
      ],
    ],
    [
      "inv_flake",
      "investigate",
      "route-investigation",
      { kind: "result", outcome: "transient-flake" },
      "transient flake",
      null,
      [
        { op: "set", path: ["classification"], value: "transient-flake" },
        resultPatch("fixSummary", "reason"),
        { op: "set", path: ["lastOutcome"], value: "transient-flake" },
      ],
    ],
    [
      "inv_not_actionable",
      "investigate",
      "route-investigation",
      { kind: "result", outcome: "not-actionable" },
      "not actionable",
      null,
      [
        { op: "set", path: ["classification"], value: "not-actionable" },
        resultPatch("fixSummary", "reason"),
        { op: "set", path: ["lastOutcome"], value: "not-actionable" },
      ],
    ],
    ["inv_missing", "investigate", "handle-error", { kind: "no-result" }, "no result"],
    ["inv_err", "investigate", "handle-error", { kind: "failed" }, "investigate failed"],
    ["inv_timeout", "investigate", "handle-error", { kind: "timed-out" }, "investigate timed out"],
    [
      "route_investigate_only",
      "route-investigation",
      "record-report",
      { kind: "always" },
      "investigate only",
      { eq: [{ root: "context", segments: ["reactionMode"] }, "investigate-only"] },
    ],
    [
      "route_code",
      "route-investigation",
      "solve-code",
      { kind: "always" },
      "fix code",
      { in: [{ root: "context", segments: ["classification"] }, ["code-defect", "both"]] },
    ],
    [
      "route_ci_suggest",
      "route-investigation",
      "record-report",
      { kind: "always" },
      "suggest CI only",
      {
        all: [
          { eq: [{ root: "context", segments: ["classification"] }, "ci-config-defect"] },
          { eq: [{ root: "context", segments: ["ciChangePolicy"] }, "suggest-only"] },
        ],
      },
    ],
    [
      "route_ci_fix",
      "route-investigation",
      "solve-ci",
      { kind: "always" },
      "fix CI config",
      {
        all: [
          { eq: [{ root: "context", segments: ["classification"] }, "ci-config-defect"] },
          {
            in: [
              { root: "context", segments: ["ciChangePolicy"] },
              ["draft-pr-broken-workflow-only", "allow-ci-pr"],
            ],
          },
        ],
      },
    ],
    [
      "route_report",
      "route-investigation",
      "record-report",
      { kind: "always" },
      "record summary",
      { eq: [{ root: "context", segments: ["classification"] }, "report-only"] },
    ],
    ["route_unfixable", "route-investigation", "handle-unfixable", { kind: "always" }, "unfixable"],
    [
      "code_fixed",
      "solve-code",
      "check-review",
      { kind: "result", outcome: "fixed" },
      "code fixed",
      null,
      fixedPatches(),
    ],
    [
      "code_cannot_fix",
      "solve-code",
      "handle-unfixable",
      { kind: "result", outcome: "cannot-fix" },
      "cannot fix",
      null,
      cannotFixPatches(),
    ],
    ["code_missing", "solve-code", "handle-error", { kind: "no-result" }, "no result"],
    ["code_err", "solve-code", "handle-error", { kind: "failed" }, "solve failed"],
    ["code_timeout", "solve-code", "handle-error", { kind: "timed-out" }, "solve timed out"],
    [
      "ci_fixed",
      "solve-ci",
      "check-review",
      { kind: "result", outcome: "fixed" },
      "CI config fixed",
      null,
      fixedPatches(),
    ],
    [
      "ci_cannot_fix",
      "solve-ci",
      "handle-unfixable",
      { kind: "result", outcome: "cannot-fix" },
      "cannot fix CI",
      null,
      cannotFixPatches(),
    ],
    ["ci_missing", "solve-ci", "handle-error", { kind: "no-result" }, "no result"],
    ["ci_err", "solve-ci", "handle-error", { kind: "failed" }, "solve CI failed"],
    ["ci_timeout", "solve-ci", "handle-error", { kind: "timed-out" }, "solve CI timed out"],
    [
      "do_review",
      "check-review",
      "review",
      { kind: "always" },
      "review required",
      { eq: [{ root: "context", segments: ["requireReview"] }, true] },
    ],
    ["skip_review", "check-review", "choose-delivery", { kind: "always" }, "skip review"],
    [
      "review_ok",
      "review",
      "choose-delivery",
      { kind: "result", outcome: "approved" },
      "approved",
      null,
      [resultPatch("reviewSummary", "summary")],
    ],
    [
      "review_changes",
      "review",
      "check-review-retry",
      { kind: "result", outcome: "changes-required" },
      "changes requested",
      null,
      [resultPatch("reviewFeedback", "feedback")],
    ],
    ["review_missing", "review", "handle-error", { kind: "no-result" }, "no result"],
    ["review_err", "review", "handle-error", { kind: "failed" }, "review failed"],
    ["review_timeout", "review", "handle-error", { kind: "timed-out" }, "review timed out"],
    [
      "retry_ci_solve",
      "check-review-retry",
      "solve-ci",
      { kind: "always" },
      "retry CI fix",
      {
        all: [
          { eq: [{ root: "context", segments: ["reviewAttempted"] }, false] },
          { eq: [{ root: "context", segments: ["classification"] }, "ci-config-defect"] },
        ],
      },
      [{ op: "set", path: ["reviewAttempted"], value: true }],
    ],
    [
      "retry_code_solve",
      "check-review-retry",
      "solve-code",
      { kind: "always" },
      "fix review feedback",
      { eq: [{ root: "context", segments: ["reviewAttempted"] }, false] },
      [{ op: "set", path: ["reviewAttempted"], value: true }],
    ],
    ["review_exhausted", "check-review-retry", "handle-error", { kind: "always" }, "review limit"],
    [
      "deliver_local",
      "choose-delivery",
      "record-report",
      { kind: "always" },
      "keep local",
      { eq: [{ root: "context", segments: ["deliveryMode"] }, "local"] },
    ],
    [
      "deliver_pr",
      "choose-delivery",
      "create-pr",
      { kind: "always" },
      "open PR",
      {
        in: [{ root: "context", segments: ["deliveryMode"] }, ["draft-pr", "pr", "pr-auto-merge"]],
      },
    ],
    ["deliver_default", "choose-delivery", "record-report", { kind: "always" }, "default"],
    [
      "pr_opened",
      "create-pr",
      "check-merge",
      { kind: "result", outcome: "pr-created" },
      "PR created",
      null,
      [
        resultPatch("prNumber"),
        resultPatch("prUrl"),
        resultPatch("prHeadSha", "headSha"),
        { op: "set", path: ["lastOutcome"], value: "pr-created" },
      ],
    ],
    ["pr_err", "create-pr", "handle-error", { kind: "failed" }, "PR failed"],
    ["pr_timeout", "create-pr", "handle-error", { kind: "timed-out" }, "PR timed out"],
    [
      "do_merge",
      "check-merge",
      "merge-pr",
      { kind: "always" },
      "auto-merge enabled",
      {
        all: [
          { eq: [{ root: "context", segments: ["deliveryMode"] }, "pr-auto-merge"] },
          { ne: [{ root: "context", segments: ["classification"] }, "ci-config-defect"] },
        ],
      },
    ],
    ["leave_pr", "check-merge", "check-triage", { kind: "always" }, "leave PR open"],
    [
      "pr_merged",
      "merge-pr",
      "check-triage",
      { kind: "result", outcome: "merged" },
      "merged",
      null,
      [resultPatch("mergeCommit"), { op: "set", path: ["lastOutcome"], value: "merged" }],
    ],
    [
      "checks_wait",
      "merge-pr",
      "wait-checks",
      { kind: "result", outcome: "pending" },
      "CI pending",
    ],
    [
      "checks_red",
      "merge-pr",
      "handle-error",
      { kind: "result", outcome: "checks-failed" },
      "CI failed",
      null,
      [{ op: "set", path: ["lastOutcome"], value: "checks-failed" }],
    ],
    ["merge_err", "merge-pr", "handle-error", { kind: "failed" }, "merge failed"],
    ["merge_timeout", "merge-pr", "handle-error", { kind: "timed-out" }, "merge timed out"],
    ["recheck_ci", "wait-checks", "merge-pr", { kind: "timer" }, "recheck CI"],
    [
      "report_recorded",
      "record-report",
      "check-triage",
      { kind: "result", outcome: "recorded" },
      "report recorded",
      null,
      [{ op: "set", path: ["lastOutcome"], value: "reported" }],
    ],
    ["report_err", "record-report", "handle-error", { kind: "failed" }, "report failed"],
    ["report_timeout", "record-report", "handle-error", { kind: "timed-out" }, "report timed out"],
    [
      "do_triage",
      "check-triage",
      "triage-github",
      { kind: "always" },
      "update GitHub",
      { ne: [{ root: "context", segments: ["markNotificationRead"] }, "never"] },
    ],
    ["skip_triage", "check-triage", "cleanup", { kind: "always" }, "skip triage"],
    ["triaged", "triage-github", "cleanup", { kind: "result", outcome: "triaged" }, "triaged"],
    ["triage_err", "triage-github", "handle-error", { kind: "failed" }, "triage failed"],
    ["triage_timeout", "triage-github", "handle-error", { kind: "timed-out" }, "triage timed out"],
    [
      "cleaned",
      "cleanup",
      "after-cleanup",
      { kind: "result", outcome: "cleaned" },
      "cleaned up",
      null,
      clearAutoSolveEventPatches("completed"),
    ],
    [
      "cleanup_err",
      "cleanup",
      "after-cleanup",
      { kind: "failed" },
      "cleanup warning",
      null,
      clearAutoSolveEventPatches("cleanup-warning"),
    ],
    [
      "cleanup_timeout",
      "cleanup",
      "after-cleanup",
      { kind: "timed-out" },
      "cleanup timed out",
      null,
      clearAutoSolveEventPatches("cleanup-timeout"),
    ],
    [
      "after_single",
      "after-cleanup",
      "done",
      { kind: "always" },
      "single event done",
      { eq: [{ root: "context", segments: ["runMode"] }, "single-event"] },
    ],
    ["after_watch", "after-cleanup", "watch", { kind: "always" }, "watch next event"],
    [
      "unfixable_pause",
      "handle-unfixable",
      "needs-person",
      { kind: "always" },
      "pause for review",
      { eq: [{ root: "context", segments: ["onFailure"] }, "pause-for-review"] },
    ],
    ["unfixable_skip", "handle-unfixable", "cleanup", { kind: "always" }, "skip & continue"],
    [
      "error_pause",
      "handle-error",
      "needs-person",
      { kind: "always" },
      "pause for review",
      { eq: [{ root: "context", segments: ["onFailure"] }, "pause-for-review"] },
    ],
    ["error_skip", "handle-error", "cleanup", { kind: "always" }, "skip & continue"],
    [
      "person_retry_check",
      "needs-person",
      "entry-route",
      { kind: "decision", decisionId: "retry-check" },
      "recheck event",
    ],
    [
      "person_retry_solve",
      "needs-person",
      "prepare-worktree",
      { kind: "decision", decisionId: "retry-solve" },
      "retry investigation",
    ],
    [
      "person_skip",
      "needs-person",
      "cleanup",
      { kind: "decision", decisionId: "skip-event" },
      "skip event",
    ],
    [
      "person_wait",
      "needs-person",
      "after-cleanup",
      { kind: "decision", decisionId: "wait-next" },
      "finish or sleep",
    ],
  ];

  const transitions = buildTransitions(edges);

  const mergedInitialContext: JsonObject = {
    ...GITHUB_AUTO_SOLVE_DEFAULTS,
    ...blankEvent,
    ...blankProgress,
    lastOutcome: "",
    ...input.initialContext,
  };

  return {
    ...draft,
    initialStateId: "entry-route",
    contextSchema: {
      type: "object",
      properties: {
        runMode: { type: "string", enum: ["watch", "single-event"], readOnly: true },
        githubConnection: { type: "string", enum: ["app", "personal"], readOnly: true },
        ...policyFields(),
        ...eventFields(),
        worktreePath: { type: "string", maxLength: 1000 },
        branch: { type: "string", maxLength: 200 },
        baseSha: { type: "string", maxLength: 64 },
        classification: { type: "string", maxLength: 64 },
        rootCause: { type: "string", maxLength: 4000 },
        reproCommand: { type: "string", maxLength: 2000 },
        fixPlan: { type: "string", maxLength: 4000 },
        ciSuggestions: { type: "string", maxLength: 4000 },
        solveCiSuggestions: { type: "string", maxLength: 4000 },
        commitSha: { type: "string", maxLength: 64 },
        fixSummary: { type: "string", maxLength: 4000 },
        verificationReport: { type: "string", maxLength: 4000 },
        reviewSummary: { type: "string", maxLength: 4000 },
        reviewFeedback: { type: "string", maxLength: 4000 },
        reviewAttempted: { type: "boolean" },
        prNumber: { type: "integer", minimum: 0 },
        prUrl: { type: "string", maxLength: 500 },
        prHeadSha: { type: "string", maxLength: 64 },
        mergeCommit: { type: "string", maxLength: 64 },
        lastOutcome: { type: "string", maxLength: 120 },
      },
      required: [
        "runMode",
        "triggers",
        "repoScope",
        "repoFilter",
        "branchScope",
        "ignoreDependabot",
        "maxAgeDays",
        "reactionMode",
        "deliveryMode",
        "targetBranch",
        "mergeMethod",
        "ciChangePolicy",
        "requireReview",
        "markNotificationRead",
        "onFailure",
        "dailyLimit",
        "cooldownHours",
        "customInstructions",
        ...Object.keys(blankEvent),
        ...Object.keys(blankProgress),
        "lastOutcome",
      ],
      additionalProperties: false,
    },
    initialContext: mergedInitialContext,
    states: [
      {
        id: "entry-route",
        kind: "choice",
        title: "Entry mode",
        subtitle: "dispatched vs watch",
      },
      watchState(checkEveryMs),
      githubCommandState({
        id: "check-events",
        title: "Check GitHub",
        subtitle: "fetch next event",
        operation: "check-events",
        deadlineMs: 180_000,
        environmentId,
      }),
      githubCommandState({
        id: "prepare-worktree",
        title: "Prepare worktree",
        subtitle: "isolated branch",
        operation: "prepare-worktree",
        deadlineMs: 180_000,
        environmentId,
      }),
      {
        id: "investigate",
        kind: "agent",
        title: "Investigate event",
        subtitle: "logs, repro & classify",
        action: {
          prompt: [
            "Investigate GitHub event in context.githubRepository (reason: context.eventReason, title: context.eventTitle).",
            "Work ONLY inside the isolated worktree context.worktreePath on branch context.branch (NEVER edit the primary checkout).",
            "Inspect context.eventSummary and context.eventUrl. For CI failures with context.workflowRunId, fetch the exact failing logs using `gh run view <workflowRunId> -R <githubRepository> --log-failed`. For issue/PR/mention events, inspect `gh issue view` or `gh pr view` as needed.",
            "If context.worktreePath is a Node/pnpm workspace missing node_modules, check if workspace dependencies are needed and bootstrap cleanly inside context.worktreePath (e.g., `pnpm install --frozen-lockfile --offline`, falling back to normal install only if offline cache misses).",
            "Honor any user instructions in context.customInstructions and respect context.reactionMode (if 'investigate-only', do not plan edits; return 'report-only').",
            "Reproduce the failure locally first with the smallest real verification command (lint, typecheck, unit test, build) and classify strictly:",
            "- 'code-defect' (DEFAULT ~95%+): failing lint/format/typecheck/tests/build/runtime code in the repo. Return {rootCause, reproCommand, fixPlan, ciSuggestions} (set ciSuggestions to '' if none).",
            "- 'both': code/test defect PLUS genuinely useful CI workflow improvement ideas (NEVER modify .github/workflows/* on the code-fix path). Return {rootCause, reproCommand, fixPlan, ciSuggestions}.",
            "- 'ci-config-defect' (EXTREMELY RARE strict bar): ONLY when code & tests are proven sound and the GitHub Actions workflow itself is broken (e.g. startup_failure, broken action reference, invalid workflow YAML, missing/wrong runner or toolchain version). NEVER classify lint, format, typecheck, or test failures as ci-config-defect, and NEVER suggest weakening or skipping checks! Return {rootCause, reproCommand, fixPlan, ciSuggestions}.",
            "- 'report-only': investigation, question answer, or review summary without code edits. Return {summary, ciSuggestions}.",
            "- 'transient-flake' or 'not-actionable': external runner outage or already obsolete. Return {reason}.",
            "Do NOT commit production fixes in this step, do NOT push, and keep any scratch files under /tmp outside context.worktreePath.",
          ].join("\n\n"),
          execution,
          permissionMode: DEFAULT_AGENT_PERMISSION_MODE,
          environmentId,
          result: {
            outcomes: [
              {
                name: "code-defect",
                fields: investigationFields(0),
              },
              {
                name: "both",
                fields: investigationFields(1),
              },
              {
                name: "ci-config-defect",
                fields: investigationFields(0),
              },
              {
                name: "report-only",
                fields: [
                  {
                    name: "summary",
                    schema: { type: "string", minLength: 1, maxLength: 4000 },
                    required: true,
                  },
                  {
                    name: "ciSuggestions",
                    schema: { type: "string", minLength: 0, maxLength: 4000 },
                    required: true,
                  },
                ],
              },
              {
                name: "transient-flake",
                fields: [
                  {
                    name: "reason",
                    schema: { type: "string", minLength: 1, maxLength: 2000 },
                    required: true,
                  },
                ],
              },
              {
                name: "not-actionable",
                fields: [
                  {
                    name: "reason",
                    schema: { type: "string", minLength: 1, maxLength: 2000 },
                    required: true,
                  },
                ],
              },
            ],
          },
        },
        deadlineMs: 1_800_000,
        maxAttempts: 1,
        effect: "local-edit",
        effectTarget: "Isolated worktree in context.worktreePath",
        annotations: { category: "repository" },
      },
      {
        id: "route-investigation",
        kind: "choice",
        title: "Route classification",
        subtitle: "code vs rare CI config",
      },
      {
        id: "solve-code",
        kind: "agent",
        title: "Fix code & tests",
        subtitle: "fix, verify & commit",
        action: {
          prompt: [
            "Implement the minimal root-cause code/test fix inside context.worktreePath on branch context.branch.",
            "Use context.rootCause, context.reproCommand, context.fixPlan, context.customInstructions, and any context.reviewFeedback.",
            "HARD RULE: Do NOT modify `.github/workflows/*` in this step! If you notice helpful CI improvements while fixing the code, pass them in `ciSuggestions` (or keep existing context.ciSuggestions) instead of editing workflow files.",
            "Add/update a regression test or lint/type fix, re-run context.reproCommand and relevant repo checks on your fixed tree until green, keep scratch files in /tmp so no untracked files pollute context.worktreePath, and commit your exact changed files on branch context.branch.",
            "Do NOT push, open PRs, merge, or mutate GitHub notifications — downstream steps handle those effects.",
            "Submit omnyo_state_machine_result with 'fixed' ({commitSha, summary, verificationReport, ciSuggestions}) or 'cannot-fix' ({reason}).",
          ].join("\n\n"),
          execution,
          permissionMode: DEFAULT_AGENT_PERMISSION_MODE,
          environmentId,
          result: solverResult(),
        },
        deadlineMs: 1_800_000,
        maxAttempts: 1,
        effect: "local-edit",
        effectTarget: "Isolated worktree in context.worktreePath",
        annotations: { category: "repository" },
      },
      {
        id: "solve-ci",
        kind: "agent",
        title: "Fix broken CI config",
        subtitle: "rare workflow repair",
        action: {
          prompt: [
            "Implement the minimal CI workflow repair inside context.worktreePath on branch context.branch for a proven broken CI workflow configuration (context.rootCause).",
            "HARD RULES: NEVER disable, skip, suppress, or weaken lint rules, typechecks, tests, or security checks. Only repair broken workflow syntax, runner/toolchain pins, cache/setup steps, or action versions.",
            "Validate YAML syntax and workflow behavior locally where possible, document exact before/after evidence in verificationReport, commit only the exact workflow fix on branch context.branch, and explain why this is a CI defect in summary & ciSuggestions.",
            "Do NOT push or open PRs — downstream steps open a clearly flagged Draft PR requiring owner review.",
            "Submit omnyo_state_machine_result with 'fixed' ({commitSha, summary, verificationReport, ciSuggestions}) or 'cannot-fix' ({reason}).",
          ].join("\n\n"),
          execution,
          permissionMode: DEFAULT_AGENT_PERMISSION_MODE,
          environmentId,
          result: solverResult(),
        },
        deadlineMs: 1_800_000,
        maxAttempts: 1,
        effect: "local-edit",
        effectTarget: "Isolated worktree in context.worktreePath",
        annotations: { category: "repository" },
      },
      {
        id: "check-review",
        kind: "choice",
        title: "Review?",
        subtitle: "requireReview",
      },
      {
        id: "review",
        kind: "agent",
        title: "Review fix",
        subtitle: "independent check",
        action: {
          prompt: [
            "Perform a read-only independent review inside context.worktreePath of `git diff context.baseSha...context.commitSha` along with context.rootCause, context.reproCommand, and context.verificationReport.",
            "Verify: (1) the change fixes the root cause without unrelated edits, stray files, swallowed errors, or secrets; (2) no lint/type/test checks were weakened or skipped; (3) `.github/workflows/` files were NOT touched unless context.classification is 'ci-config-defect'.",
            "Do NOT modify files or push. Submit omnyo_state_machine_result with 'approved' ({summary}) or 'changes-required' ({feedback}).",
          ].join("\n\n"),
          execution,
          permissionMode: DEFAULT_AGENT_PERMISSION_MODE,
          environmentId,
          result: {
            outcomes: [
              {
                name: "approved",
                fields: [
                  {
                    name: "summary",
                    schema: { type: "string", minLength: 1, maxLength: 4000 },
                    required: true,
                  },
                ],
              },
              {
                name: "changes-required",
                fields: [
                  {
                    name: "feedback",
                    schema: { type: "string", minLength: 1, maxLength: 4000 },
                    required: true,
                  },
                ],
              },
            ],
          },
        },
        deadlineMs: 900_000,
        maxAttempts: 1,
        effect: "local-read",
        effectTarget: "Isolated worktree in context.worktreePath",
        annotations: { category: "repository" },
      },
      {
        id: "check-review-retry",
        kind: "choice",
        title: "Retry fix?",
        subtitle: "once per event",
      },
      {
        id: "choose-delivery",
        kind: "choice",
        title: "Delivery mode",
        subtitle: "local / PR / auto-merge",
      },
      githubCommandState({
        id: "create-pr",
        title: "Create PR",
        subtitle: "push & open pull request",
        operation: "create-pr",
        deadlineMs: 600_000,
        environmentId,
      }),
      {
        id: "check-merge",
        kind: "choice",
        title: "Auto-merge?",
        subtitle: "never for CI config",
      },
      githubCommandState({
        id: "merge-pr",
        title: "Auto-merge PR",
        subtitle: "wait CI & merge",
        operation: "merge-pr",
        deadlineMs: 600_000,
        environmentId,
      }),
      {
        id: "wait-checks",
        kind: "wait",
        title: "Wait for CI",
        subtitle: "every 2m",
        triggers: [{ kind: "check", everyMs: 120_000 }],
      },
      githubCommandState({
        id: "record-report",
        title: "Record report",
        subtitle: "save findings & notify",
        operation: "record-report",
        deadlineMs: 180_000,
        environmentId,
      }),
      {
        id: "check-triage",
        kind: "choice",
        title: "Triage GitHub?",
        subtitle: "markNotificationRead",
      },
      githubCommandState({
        id: "triage-github",
        title: "Triage GitHub",
        subtitle: "notification read policy",
        operation: "triage-github",
        deadlineMs: 180_000,
        environmentId,
      }),
      githubCommandState({
        id: "cleanup",
        title: "Clean up",
        subtitle: "release worktree & reset",
        operation: "cleanup",
        deadlineMs: 120_000,
        environmentId,
      }),
      {
        id: "after-cleanup",
        kind: "choice",
        title: "Continue?",
        subtitle: "single-event vs watch",
      },
      {
        id: "done",
        kind: "end",
        title: "Completed",
        outcome: "success",
        reason: "Single GitHub event investigation and delivery completed.",
      },
      {
        id: "handle-unfixable",
        kind: "choice",
        title: "Unfixable?",
        subtitle: "onFailure",
      },
      {
        id: "handle-error",
        kind: "choice",
        title: "On error",
        subtitle: "onFailure",
      },
      {
        id: "needs-person",
        kind: "manual",
        title: "Needs review",
        subtitle: "paused on failure",
        prompt:
          "Inspect the linked step chat, worktree (context.worktreePath), and PR (context.prUrl) before choosing how to continue.",
        decisions: [
          {
            id: "retry-check",
            label: "Recheck event now",
            evidenceRequired: false,
            evidencePrompt: "",
          },
          {
            id: "retry-solve",
            label: "Retry investigation",
            evidenceRequired: false,
            evidencePrompt: "",
          },
          {
            id: "skip-event",
            label: "Skip event & clean up",
            evidenceRequired: false,
            evidencePrompt: "",
          },
          {
            id: "wait-next",
            label: "Finish or sleep until next",
            evidenceRequired: false,
            evidencePrompt: "",
          },
        ],
      },
    ],
    transitions,
    layout: {
      initial: { x: 80, y: 0 },
      nodes: {
        "entry-route": { x: 80, y: 80 },
        "check-events": { x: 80, y: 260 },
        watch: { x: 80, y: 460 },
        "prepare-worktree": { x: 380, y: 80 },
        investigate: { x: 680, y: 80 },
        "route-investigation": { x: 980, y: 80 },
        "solve-code": { x: 1280, y: 80 },
        "solve-ci": { x: 1280, y: 260 },
        "check-review": { x: 1580, y: 80 },
        review: { x: 1880, y: 80 },
        "check-review-retry": { x: 1880, y: 260 },
        "choose-delivery": { x: 1580, y: 340 },
        "create-pr": { x: 1280, y: 460 },
        "check-merge": { x: 980, y: 460 },
        "merge-pr": { x: 980, y: 660 },
        "wait-checks": { x: 1280, y: 660 },
        "record-report": { x: 980, y: 260 },
        "check-triage": { x: 680, y: 340 },
        "triage-github": { x: 680, y: 460 },
        cleanup: { x: 380, y: 460 },
        "after-cleanup": { x: 380, y: 660 },
        done: { x: 80, y: 660 },
        "handle-unfixable": { x: 1580, y: 580 },
        "handle-error": { x: 1880, y: 580 },
        "needs-person": { x: 1580, y: 800 },
      },
      edges: {},
      edgeLabels: Object.fromEntries(edges.map(([id, , , , label]) => [`tr_${id}`, label])),
    },
  };
}
