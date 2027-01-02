import type {
  AgentAction,
  GuardExpression,
  JsonObject,
  PatchOperation,
  TransitionDefinition,
  Trigger,
} from "../src/contracts/definition.js";
import {
  createEmptyDraft,
  DEFAULT_AGENT_PERMISSION_MODE,
  type EditorDraft,
} from "../src/definition/draft.js";
import { sentryAutoSolveEffects } from "../src/contracts/sentry-workflow.js";

export const SENTRY_AUTO_SOLVE_DEFAULTS = {
  deliveryMode: "draft-pr",
  targetBranch: "",
  mergeMethod: "squash",
  requireReproduction: true,
  requireReview: true,
  sentryTriage: "comment",
  severityFilter: "error",
  onFailure: "skip-and-continue",
  dailyLimit: 5,
  routeId: "",
} as const;

export const SENTRY_AUTO_SOLVE_CONFIG_META: Record<
  keyof typeof SENTRY_AUTO_SOLVE_DEFAULTS,
  { label: string; hint: string; options?: Record<string, string> }
> = {
  deliveryMode: {
    label: "Delivery mode",
    hint: "What to do after a verified fix passes checks",
    options: {
      local: "Solve & keep local commit",
      "draft-pr": "Solve & create draft PR",
      pr: "Solve & create ready PR",
      "pr-auto-merge": "Solve, create PR & auto-merge",
    },
  },
  targetBranch: {
    label: "Target branch",
    hint: "Branch PRs target and auto-merge into (blank uses each route's base branch)",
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
  requireReproduction: {
    label: "Replicate first",
    hint: "Run a dedicated reproduction step before editing production code",
  },
  requireReview: {
    label: "Independent review",
    hint: "Run a read-only reviewer before opening or merging a PR",
  },
  sentryTriage: {
    label: "Sentry issue triage",
    hint: "How to update the Sentry issue after a verified solve",
    options: {
      none: "Do not modify Sentry",
      comment: "Comment summary only",
      "resolve-next-release": "Comment & resolve in next release",
      resolve: "Comment & mark resolved",
    },
  },
  severityFilter: {
    label: "Minimum severity",
    hint: "Which Sentry issues to pick up automatically",
    options: {
      all: "All open issues",
      error: "Error and fatal",
      fatal: "Fatal only",
    },
  },
  onFailure: {
    label: "On unfixable / failure",
    hint: "What to do if reproduction, fix, or checks fail",
    options: {
      "skip-and-continue": "Clean up & wait for next issue",
      "pause-for-review": "Pause & ask a person",
    },
  },
  dailyLimit: {
    label: "Daily attempt limit",
    hint: "Maximum automatic solve attempts per UTC day",
  },
  routeId: {
    label: "Sentry route filter",
    hint: "Optional Sentry route ID in this project (blank watches all enabled routes)",
  },
};

function resetIssueProgress(): PatchOperation[] {
  return [
    { op: "set", path: ["reproEnvironment"], value: "" },
    { op: "set", path: ["reproCommand"], value: "" },
    { op: "set", path: ["rootCause"], value: "" },
    { op: "set", path: ["commitSha"], value: "" },
    { op: "set", path: ["fixSummary"], value: "" },
    { op: "set", path: ["verificationReport"], value: "" },
    { op: "set", path: ["reviewSummary"], value: "" },
    { op: "set", path: ["reviewFeedback"], value: "" },
    { op: "set", path: ["reviewAttempted"], value: false },
    { op: "set", path: ["prNumber"], value: 0 },
    { op: "set", path: ["prUrl"], value: "" },
    { op: "set", path: ["headSha"], value: "" },
    { op: "set", path: ["mergeCommit"], value: "" },
  ];
}

function clearIssuePatches(): PatchOperation[] {
  return [
    { op: "set", path: ["runId"], value: "" },
    { op: "set", path: ["activeRouteId"], value: "" },
    { op: "set", path: ["issueKey"], value: "" },
    { op: "set", path: ["issueId"], value: "" },
    { op: "set", path: ["shortId"], value: "" },
    { op: "set", path: ["issueTitle"], value: "" },
    { op: "set", path: ["issueUrl"], value: "" },
    { op: "set", path: ["issueSummary"], value: "" },
    { op: "set", path: ["worktreePath"], value: "" },
    { op: "set", path: ["branch"], value: "" },
    { op: "set", path: ["baseBranch"], value: "" },
    { op: "set", path: ["baseSha"], value: "" },
    { op: "set", path: ["githubRepository"], value: "" },
    ...resetIssueProgress(),
    { op: "set", path: ["lastOutcome"], value: "" },
  ];
}

function issueFoundPatches(): PatchOperation[] {
  const fromResult = (field: string): PatchOperation => ({
    op: "set",
    path: [field],
    value: { root: "result", segments: [field] },
  });

  return [
    fromResult("runId"),
    fromResult("activeRouteId"),
    fromResult("issueKey"),
    fromResult("issueId"),
    fromResult("shortId"),
    fromResult("issueTitle"),
    fromResult("issueUrl"),
    fromResult("issueSummary"),
    fromResult("worktreePath"),
    fromResult("branch"),
    fromResult("baseBranch"),
    fromResult("baseSha"),
    fromResult("githubRepository"),
    ...resetIssueProgress(),
    { op: "set", path: ["lastOutcome"], value: "investigating" },
  ];
}

type EdgeSpec = [
  id: string,
  from: string,
  to: string,
  trigger: Trigger,
  label: string,
  guard?: GuardExpression | null,
  contextPatch?: PatchOperation[],
];

export function createSentryAutoSolveDraft(input: {
  machineId: string;
  name?: string;
  description?: string;
  environmentId?: string | null;
  defaultExecution?: AgentAction["execution"] | null;
  checkEveryMs?: number;
  initialContext?: Partial<JsonObject>;
}): EditorDraft {
  const draft = createEmptyDraft({
    machineId: input.machineId,
    name: input.name ?? "Sentry Auto-Solve",
    description:
      input.description ??
      "Polls Sentry on a schedule or wakes on webhook, replicates each issue first, solves and reviews it, and keeps a local commit, opens a PR, or auto-merges into your target branch.",
  });

  const environmentId = input.environmentId ?? null;
  const execution = input.defaultExecution ?? null;
  const checkEveryMs = Math.max(30_000, Math.min(86_400_000, input.checkEveryMs ?? 900_000));

  const pauseOnFailure: GuardExpression = {
    eq: [{ root: "context", segments: ["onFailure"] }, "pause-for-review"],
  };

  const retryCheck = {
    id: "retry-check",
    label: "Recheck Sentry now",
    evidenceRequired: false,
    evidencePrompt: "",
  };

  const waitNext = {
    id: "wait-next",
    label: "Sleep until next check",
    evidenceRequired: false,
    evidencePrompt: "",
  };

  const edges: EdgeSpec[] = [
    [
      "found",
      "check-issues",
      "check-reproduce",
      { kind: "result", outcome: "issue-found" },
      "issue found",
      null,
      issueFoundPatches(),
    ],
    ["idle", "check-issues", "watch", { kind: "result", outcome: "no-issues" }, "no new issues"],
    [
      "check_failed_pause",
      "check-issues",
      "needs-check",
      { kind: "failed" },
      "review failed check",
      pauseOnFailure,
    ],
    [
      "check_timeout_pause",
      "check-issues",
      "needs-check",
      { kind: "timed-out" },
      "review timed-out check",
      pauseOnFailure,
    ],
    ["check_err", "check-issues", "handle-error", { kind: "failed" }, "check failed"],
    ["check_timeout", "check-issues", "handle-error", { kind: "timed-out" }, "check timed out"],
    ["wake_timer", "watch", "check-issues", { kind: "timer" }, "poll schedule"],
    [
      "wake_webhook",
      "watch",
      "check-issues",
      { kind: "event", eventType: "sentry.issue-received" },
      "Sentry webhook",
    ],
    [
      "wake_manual",
      "watch",
      "check-issues",
      { kind: "event", eventType: "sentry.check-now" },
      "check now",
    ],
    [
      "do_repro",
      "check-reproduce",
      "reproduce",
      { kind: "always" },
      "replicate first",
      { eq: [{ root: "context", segments: ["requireReproduction"] }, true] },
    ],
    ["skip_repro", "check-reproduce", "solve", { kind: "always" }, "skip repro"],
    [
      "reproduced",
      "reproduce",
      "solve",
      { kind: "result", outcome: "reproduced" },
      "replicated",
      null,
      [
        {
          op: "set",
          path: ["reproEnvironment"],
          value: { root: "result", segments: ["reproEnvironment"] },
        },
        {
          op: "set",
          path: ["reproCommand"],
          value: { root: "result", segments: ["reproCommand"] },
        },
        { op: "set", path: ["rootCause"], value: { root: "result", segments: ["rootCause"] } },
      ],
    ],
    [
      "not_repro",
      "reproduce",
      "handle-unfixable",
      { kind: "result", outcome: "not-reproducible" },
      "not reproducible",
      null,
      [{ op: "set", path: ["lastOutcome"], value: "not-reproducible" }],
    ],
    [
      "not_actionable",
      "reproduce",
      "handle-unfixable",
      { kind: "result", outcome: "not-actionable" },
      "not actionable",
      null,
      [{ op: "set", path: ["lastOutcome"], value: "not-actionable" }],
    ],
    ["repro_missing", "reproduce", "handle-error", { kind: "no-result" }, "no result"],
    ["repro_err", "reproduce", "handle-error", { kind: "failed" }, "repro failed"],
    ["repro_timeout", "reproduce", "handle-error", { kind: "timed-out" }, "repro timed out"],
    [
      "solved",
      "solve",
      "check-review",
      { kind: "result", outcome: "fixed" },
      "fixed & tested",
      null,
      [
        { op: "set", path: ["commitSha"], value: { root: "result", segments: ["commitSha"] } },
        { op: "set", path: ["fixSummary"], value: { root: "result", segments: ["summary"] } },
        {
          op: "set",
          path: ["verificationReport"],
          value: { root: "result", segments: ["verificationReport"] },
        },
        { op: "set", path: ["lastOutcome"], value: "fixed" },
      ],
    ],
    [
      "cannot_fix",
      "solve",
      "handle-unfixable",
      { kind: "result", outcome: "cannot-fix" },
      "cannot fix",
      null,
      [{ op: "set", path: ["lastOutcome"], value: "cannot-fix" }],
    ],
    ["solve_missing", "solve", "handle-error", { kind: "no-result" }, "no result"],
    ["solve_err", "solve", "handle-error", { kind: "failed" }, "solve failed"],
    ["solve_timeout", "solve", "handle-error", { kind: "timed-out" }, "solve timed out"],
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
      [{ op: "set", path: ["reviewSummary"], value: { root: "result", segments: ["summary"] } }],
    ],
    [
      "review_changes",
      "review",
      "check-review-retry",
      { kind: "result", outcome: "changes-required" },
      "changes requested",
      null,
      [{ op: "set", path: ["reviewFeedback"], value: { root: "result", segments: ["feedback"] } }],
    ],
    ["review_missing", "review", "handle-error", { kind: "no-result" }, "no result"],
    ["review_err", "review", "handle-error", { kind: "failed" }, "review failed"],
    ["review_timeout", "review", "handle-error", { kind: "timed-out" }, "review timed out"],
    [
      "retry_solve",
      "check-review-retry",
      "solve",
      { kind: "always" },
      "fix review feedback",
      { eq: [{ root: "context", segments: ["reviewAttempted"] }, false] },
      [{ op: "set", path: ["reviewAttempted"], value: true }],
    ],
    ["review_exhausted", "check-review-retry", "handle-error", { kind: "always" }, "review limit"],
    [
      "deliver_local",
      "choose-delivery",
      "check-triage",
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
    ["deliver_default", "choose-delivery", "check-triage", { kind: "always" }, "default"],
    [
      "pr_opened",
      "create-pr",
      "check-merge",
      { kind: "result", outcome: "pr-created" },
      "PR created",
      null,
      [
        { op: "set", path: ["prNumber"], value: { root: "result", segments: ["prNumber"] } },
        { op: "set", path: ["prUrl"], value: { root: "result", segments: ["prUrl"] } },
        { op: "set", path: ["headSha"], value: { root: "result", segments: ["headSha"] } },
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
      { eq: [{ root: "context", segments: ["deliveryMode"] }, "pr-auto-merge"] },
    ],
    ["leave_pr", "check-merge", "check-triage", { kind: "always" }, "leave PR open"],
    [
      "pr_merged",
      "merge-pr",
      "check-triage",
      { kind: "result", outcome: "merged" },
      "merged",
      null,
      [
        { op: "set", path: ["mergeCommit"], value: { root: "result", segments: ["mergeCommit"] } },
        { op: "set", path: ["lastOutcome"], value: "merged" },
      ],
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
      "do_triage",
      "check-triage",
      "triage-sentry",
      { kind: "always" },
      "update Sentry",
      { ne: [{ root: "context", segments: ["sentryTriage"] }, "none"] },
    ],
    ["skip_triage", "check-triage", "cleanup", { kind: "always" }, "skip Sentry triage"],
    ["triaged", "triage-sentry", "cleanup", { kind: "result", outcome: "triaged" }, "triaged"],
    ["triage_err", "triage-sentry", "handle-error", { kind: "failed" }, "triage failed"],
    ["triage_timeout", "triage-sentry", "handle-error", { kind: "timed-out" }, "triage timed out"],
    [
      "cleaned",
      "cleanup",
      "watch",
      { kind: "result", outcome: "cleaned" },
      "ready for next check",
      null,
      clearIssuePatches(),
    ],
    [
      "cleanup_err",
      "cleanup",
      "watch",
      { kind: "failed" },
      "cleanup warning",
      null,
      clearIssuePatches(),
    ],
    [
      "cleanup_timeout",
      "cleanup",
      "watch",
      { kind: "timed-out" },
      "cleanup timed out",
      null,
      clearIssuePatches(),
    ],
    [
      "unfixable_pause",
      "handle-unfixable",
      "needs-person",
      { kind: "always" },
      "pause for review",
      pauseOnFailure,
    ],
    ["unfixable_skip", "handle-unfixable", "cleanup", { kind: "always" }, "skip & continue"],
    [
      "error_pause",
      "handle-error",
      "needs-person",
      { kind: "always" },
      "pause for review",
      pauseOnFailure,
    ],
    ["error_skip", "handle-error", "cleanup", { kind: "always" }, "skip & continue"],
    [
      "retry_check",
      "needs-check",
      "check-issues",
      { kind: "decision", decisionId: "retry-check" },
      "recheck Sentry",
    ],
    [
      "wait_check",
      "needs-check",
      "watch",
      { kind: "decision", decisionId: "wait-next" },
      "sleep until next",
    ],
    [
      "person_retry_check",
      "needs-person",
      "check-issues",
      { kind: "decision", decisionId: "retry-check" },
      "recheck Sentry",
    ],
    [
      "person_retry_solve",
      "needs-person",
      "solve",
      { kind: "decision", decisionId: "retry-solve" },
      "retry solve",
    ],
    [
      "person_skip",
      "needs-person",
      "cleanup",
      { kind: "decision", decisionId: "skip-issue" },
      "skip issue",
    ],
    [
      "person_wait",
      "needs-person",
      "watch",
      { kind: "decision", decisionId: "wait-next" },
      "sleep until next",
    ],
  ];

  const priorityBySourceTrigger = new Map<string, number>();

  const transitions: TransitionDefinition[] = edges.map(
    ([id, from, to, trigger, _label, guard = null, contextPatch = []]) => {
      const key = `${from}:${trigger.kind}`;
      const priority = priorityBySourceTrigger.get(key) ?? 0;
      priorityBySourceTrigger.set(key, priority + 1);

      return { id: `tr_${id}`, from, to, trigger, guard, contextPatch, priority };
    },
  );

  const autoSolveCommand = (
    id: string,
    title: string,
    subtitle: string,
    operation: "check-issues" | "create-pr" | "merge-pr" | "triage-sentry" | "cleanup",
    deadlineMs: number,
  ): EditorDraft["states"][number] => {
    const effect = sentryAutoSolveEffects[operation];

    return {
      id,
      kind: "command",
      title,
      subtitle,
      action: {
        argv: [
          { literal: "omnyo" },
          { literal: "sentry" },
          { literal: "auto-solve" },
          { literal: operation },
        ],
        shell: false,
        cwd: ".",
        environmentId,
        successExitCodes: [0],
        retrySafety: "never",
      },
      deadlineMs,
      maxAttempts: 1,
      effect,
      effectTarget: "Configured Sentry plugin route & repository",
      annotations: {
        category: operation === "create-pr" || operation === "merge-pr" ? "release" : "repository",
      },
    };
  };

  const mergedInitialContext: JsonObject = {
    ...SENTRY_AUTO_SOLVE_DEFAULTS,
    runId: "",
    activeRouteId: "",
    issueKey: "",
    issueId: "",
    shortId: "",
    issueTitle: "",
    issueUrl: "",
    issueSummary: "",
    worktreePath: "",
    branch: "",
    baseBranch: "",
    baseSha: "",
    githubRepository: "",
    reproEnvironment: "",
    reproCommand: "",
    rootCause: "",
    commitSha: "",
    fixSummary: "",
    verificationReport: "",
    reviewSummary: "",
    reviewFeedback: "",
    reviewAttempted: false,
    prNumber: 0,
    prUrl: "",
    headSha: "",
    mergeCommit: "",
    lastOutcome: "",
    ...input.initialContext,
  };

  return {
    ...draft,
    initialStateId: "check-issues",
    contextSchema: {
      type: "object",
      properties: {
        deliveryMode: {
          type: "string",
          enum: ["local", "draft-pr", "pr", "pr-auto-merge"],
          readOnly: true,
        },
        targetBranch: { type: "string", maxLength: 200, readOnly: true },
        mergeMethod: { type: "string", enum: ["squash", "merge", "rebase"], readOnly: true },
        requireReproduction: { type: "boolean", readOnly: true },
        requireReview: { type: "boolean", readOnly: true },
        sentryTriage: {
          type: "string",
          enum: ["none", "comment", "resolve-next-release", "resolve"],
          readOnly: true,
        },
        severityFilter: { type: "string", enum: ["all", "error", "fatal"], readOnly: true },
        onFailure: {
          type: "string",
          enum: ["skip-and-continue", "pause-for-review"],
          readOnly: true,
        },
        dailyLimit: { type: "integer", minimum: 1, maximum: 100, readOnly: true },
        routeId: { type: "string", maxLength: 120, readOnly: true },
        runId: { type: "string", maxLength: 160 },
        activeRouteId: { type: "string", maxLength: 160 },
        issueKey: { type: "string", maxLength: 200 },
        issueId: { type: "string", maxLength: 64 },
        shortId: { type: "string", maxLength: 100 },
        issueTitle: { type: "string", maxLength: 400 },
        issueUrl: { type: "string", maxLength: 500 },
        issueSummary: { type: "string", maxLength: 8192 },
        worktreePath: { type: "string", maxLength: 1000 },
        branch: { type: "string", maxLength: 200 },
        baseBranch: { type: "string", maxLength: 200 },
        baseSha: { type: "string", maxLength: 64 },
        githubRepository: { type: "string", maxLength: 200 },
        reproEnvironment: { type: "string", maxLength: 500 },
        reproCommand: { type: "string", maxLength: 2000 },
        rootCause: { type: "string", maxLength: 4000 },
        commitSha: { type: "string", maxLength: 64 },
        fixSummary: { type: "string", maxLength: 4000 },
        verificationReport: { type: "string", maxLength: 4000 },
        reviewSummary: { type: "string", maxLength: 4000 },
        reviewFeedback: { type: "string", maxLength: 4000 },
        reviewAttempted: { type: "boolean" },
        prNumber: { type: "integer", minimum: 0 },
        prUrl: { type: "string", maxLength: 500 },
        headSha: { type: "string", maxLength: 64 },
        mergeCommit: { type: "string", maxLength: 64 },
        lastOutcome: { type: "string", maxLength: 120 },
      },
      required: [
        "deliveryMode",
        "targetBranch",
        "mergeMethod",
        "requireReproduction",
        "requireReview",
        "sentryTriage",
        "severityFilter",
        "onFailure",
        "dailyLimit",
        "routeId",
        "runId",
        "activeRouteId",
        "issueKey",
        "issueId",
        "shortId",
        "issueTitle",
        "issueUrl",
        "issueSummary",
        "worktreePath",
        "branch",
        "baseBranch",
        "baseSha",
        "githubRepository",
        "reproEnvironment",
        "reproCommand",
        "rootCause",
        "commitSha",
        "fixSummary",
        "verificationReport",
        "reviewSummary",
        "reviewFeedback",
        "reviewAttempted",
        "prNumber",
        "prUrl",
        "headSha",
        "mergeCommit",
        "lastOutcome",
      ],
      additionalProperties: false,
    },
    initialContext: mergedInitialContext,
    states: [
      {
        id: "watch",
        kind: "wait",
        title: "Watch Sentry",
        subtitle: "Scheduled checks + webhook",
        triggers: [
          { kind: "check", everyMs: checkEveryMs },
          { kind: "event", eventType: "sentry.issue-received", filter: {} },
          { kind: "event", eventType: "sentry.check-now", filter: {} },
        ],
      },
      autoSolveCommand("check-issues", "Check Sentry", "fetch next issue", "check-issues", 120_000),
      {
        id: "check-reproduce",
        kind: "choice",
        title: "Replicate?",
        subtitle: "requireReproduction",
      },
      {
        id: "reproduce",
        kind: "agent",
        title: "Replicate bug",
        subtitle: "live runtime repro",
        action: {
          prompt:
            "Replicate Sentry issue context.shortId (context.issueTitle) BEFORE editing any production fix. Work ONLY inside the isolated worktree context.worktreePath on branch context.branch (never edit the primary checkout). Inspect context.issueSummary, context.issueUrl, and code around the stacktrace. If context.worktreePath is a Node/pnpm workspace missing node_modules, bootstrap dependencies offline inside context.worktreePath first with pnpm install --frozen-lockfile --offline. Reproduce the bug on the real matching runtime before fixing: for web/UI bugs, boot the app on a free localhost port in context.worktreePath, exercise the exact failing route/action in a real headless browser (omnyo browser-automation or Playwright/Chrome), inspect DOM/console/pageerror failure, and cleanly stop temporary browser/server processes; for iOS/macOS bugs, build and run on an available booted simulator or Xcode test runner; for server/CLI bugs, execute the real server/command against a safe local repro input. Fall back to a unit test only if no live runtime environment exists on this host. Create all temporary directories, repro bundles, logs, and screenshots under /tmp outside context.worktreePath — never leave untracked or .tmp/ folders inside context.worktreePath, because untracked/unknown files block automatic worktree cleanup (do not commit the production fix here). Submit omnyo_state_machine_result with 'reproduced' ({reproEnvironment, reproCommand, rootCause}), 'not-reproducible' ({reason}), or 'not-actionable' ({reason}).",
          execution,
          permissionMode: DEFAULT_AGENT_PERMISSION_MODE,
          environmentId,
          result: {
            outcomes: [
              {
                name: "reproduced",
                fields: [
                  {
                    name: "reproEnvironment",
                    schema: { type: "string", minLength: 1, maxLength: 500 },
                    required: true,
                  },
                  {
                    name: "reproCommand",
                    schema: { type: "string", minLength: 1, maxLength: 2000 },
                    required: true,
                  },
                  {
                    name: "rootCause",
                    schema: { type: "string", minLength: 1, maxLength: 4000 },
                    required: true,
                  },
                ],
              },
              {
                name: "not-reproducible",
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
        id: "solve",
        kind: "agent",
        title: "Solve issue",
        subtitle: "fix, verify & commit",
        action: {
          prompt:
            "Implement the smallest root-cause fix for Sentry issue context.shortId inside context.worktreePath on branch context.branch. Use context.reproEnvironment, context.reproCommand, context.rootCause, and any context.reviewFeedback. Add a regression test that fails without the fix and passes with it, re-run the real runtime verification from context.reproCommand on your fixed build (and cleanly shut down any temporary server/browser), run repository checks, create all temporary directories, repro bundles, logs, and screenshots under /tmp outside context.worktreePath — never leave untracked or .tmp/ folders inside context.worktreePath, because untracked/unknown files block automatic worktree cleanup — and commit your exact changed files on branch context.branch in context.worktreePath. Do NOT push, open PRs, merge, deploy, or mutate Sentry state — downstream workflow steps handle those effects. Submit omnyo_state_machine_result with 'fixed' ({commitSha, summary, verificationReport}) or 'cannot-fix' ({reason}).",
          execution,
          permissionMode: DEFAULT_AGENT_PERMISSION_MODE,
          environmentId,
          result: {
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
          },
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
          prompt:
            "Perform a read-only independent review inside context.worktreePath of git diff context.baseSha...context.commitSha along with context.reproEnvironment and context.verificationReport for Sentry issue context.shortId. Verify the fix addresses the root cause, the regression test and live runtime evidence prove before/after behavior, and no unrelated changes, temporary files, swallowed errors, or security issues exist. Do NOT modify files or push. Submit omnyo_state_machine_result with 'approved' ({summary}) or 'changes-required' ({feedback}).",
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
        subtitle: "once per issue",
      },
      {
        id: "choose-delivery",
        kind: "choice",
        title: "Delivery mode",
        subtitle: "local / PR / auto-merge",
      },
      autoSolveCommand("create-pr", "Create PR", "push & open pull request", "create-pr", 600_000),
      {
        id: "check-merge",
        kind: "choice",
        title: "Auto-merge?",
        subtitle: "deliveryMode",
      },
      autoSolveCommand("merge-pr", "Auto-merge PR", "wait CI & merge", "merge-pr", 600_000),
      {
        id: "wait-checks",
        kind: "wait",
        title: "Wait for CI",
        subtitle: "every 2m",
        triggers: [{ kind: "check", everyMs: 120_000 }],
      },
      {
        id: "check-triage",
        kind: "choice",
        title: "Triage Sentry?",
        subtitle: "sentryTriage",
      },
      autoSolveCommand(
        "triage-sentry",
        "Triage Sentry",
        "comment / resolve",
        "triage-sentry",
        180_000,
      ),
      autoSolveCommand("cleanup", "Clean up", "release worktree & reset", "cleanup", 120_000),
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
        id: "needs-check",
        kind: "manual",
        title: "Check failed",
        subtitle: "no issue selected",
        prompt:
          "Sentry did not return an issue to solve. Check the failure details, then retry or wait for the next check.",
        decisions: [retryCheck, waitNext],
      },
      {
        id: "needs-person",
        kind: "manual",
        title: "Needs review",
        subtitle: "paused on failure",
        prompt:
          "Inspect the linked step chat, worktree (context.worktreePath), and PR (context.prUrl) before choosing how to continue the background watcher.",
        decisions: [
          { ...retryCheck },
          {
            id: "retry-solve",
            label: "Retry solve step",
            evidenceRequired: false,
            evidencePrompt: "",
          },
          {
            id: "skip-issue",
            label: "Skip issue & continue",
            evidenceRequired: false,
            evidencePrompt: "",
          },
          { ...waitNext },
        ],
      },
    ],
    transitions,
    layout: {
      initial: { x: 80, y: 0 },
      nodes: {
        "check-issues": { x: 80, y: 80 },
        watch: { x: 80, y: 340 },
        "check-reproduce": { x: 380, y: 80 },
        reproduce: { x: 680, y: 80 },
        solve: { x: 980, y: 80 },
        "check-review": { x: 1280, y: 80 },
        review: { x: 1580, y: 80 },
        "check-review-retry": { x: 1580, y: 340 },
        "choose-delivery": { x: 1280, y: 340 },
        "create-pr": { x: 980, y: 340 },
        "check-merge": { x: 680, y: 340 },
        "merge-pr": { x: 680, y: 600 },
        "wait-checks": { x: 980, y: 600 },
        "check-triage": { x: 380, y: 340 },
        "triage-sentry": { x: 380, y: 600 },
        cleanup: { x: 80, y: 600 },
        "handle-unfixable": { x: 1280, y: 600 },
        "handle-error": { x: 1580, y: 600 },
        "needs-check": { x: -520, y: 80 },
        "needs-person": { x: 1280, y: 840 },
      },
      edges: {},
      edgeLabels: Object.fromEntries(edges.map(([id, , , , label]) => [`tr_${id}`, label])),
    },
  };
}
