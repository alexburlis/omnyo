import { useState, type ReactNode } from "react";
import type { PendingInteraction } from "@omnyo/domain";
import type { Question } from "@omnyo/shared-ui/question-form-state";
import { ThreadQuestionFormHost } from "@/components/thread/user-questions/ThreadQuestionFormHost";
import {
  conversationRow,
  fileChangeRow,
} from "@/test/fixtures/thread-timeline-rows";
import { StoryCard, StoryRow } from "../../../../.ladle/story-card";
import { selectDecisionBackgroundMessages } from "./decision-background";
import type { DecisionContextSource } from "./DecisionContextPane";
import { DecisionMinimizedBar } from "./DecisionMinimizedBar";
import { DecisionView } from "./DecisionView";
import type { NeedsYouTriageController } from "./needs-you-triage";
import type {
  ApprovalDecisionRequest,
  DecisionRequest,
  PlanReviewDecisionRequest,
  ProseAskDecisionRequest,
  QuestionDecisionRequest,
} from "./useThreadDecisionRequest";

export default {
  title: "thread/Decision View",
};

const THREAD_ID = "thr_story_decision";

const THREAD_TITLE = "Exhaustive Decision Screen redesign";

const PROVIDER = "Claude Code";

const ASKED_AT = Date.now() - 4 * 60_000;

const layoutQuestion: Question = {
  id: "layout",
  prompt: "Which layout should the settings page use?",
  shortLabel: "Settings layout",
  multiSelect: false,
  allowFreeText: true,
  additiveNotes: true,
  options: [
    {
      value: "tabs",
      label: "Tabs across the top",
      description: "Keeps every section one click away; fits up to six areas.",
      recommended: true,
    },
    {
      value: "sidebar",
      label: "Sidebar navigation",
      description: "Scales to many sections and leaves room for search.",
    },
    {
      value: "single",
      label: "One long page",
      description: "No navigation at all; anchors jump between sections.",
    },
  ],
};

const previewQuestion: Question = {
  ...layoutQuestion,
  context:
    "Compare the two implementations below. Both remove the extra stacked chrome and share `--card-edge` borders.\n\n```diff\n--- a/src/header.tsx\n+++ b/src/header.tsx\n@@ -12,4 +12,2 @@\n-  <ThreadDetailHeader />\n-  <PromptBand />\n+  <DecisionHeader height={40} />\n```",
  options: [
    {
      value: "tabs",
      label: "Tabs across the top",
      description: "Every section one click away.",
      recommended: true,
      preview:
        '```tsx\n<Tabs defaultValue="general">\n  <Tab value="general">General</Tab>\n  <Tab value="agents">Agents</Tab>\n  <Tab value="machines">Machines</Tab>\n</Tabs>\n```',
    },
    {
      value: "sidebar",
      label: "Sidebar navigation",
      description: "Scales to many sections.",
      preview:
        "--- a/src/settings.tsx\n+++ b/src/settings.tsx\n@@ -4,3 +4,5 @@\n export function Settings() {\n-  return <Tabs />;\n+  return (\n+    <SidebarLayout searchable />\n+  );\n }",
    },
  ],
};

const multiQuestions: Question[] = [
  {
    ...layoutQuestion,
    context:
      "The settings page now has **nine** sections. Tabs stop fitting at about six on a 13-inch screen, so the choice decides whether search is needed.",
  },
  {
    id: "search",
    prompt: "Should settings get a search field?",
    shortLabel: "Search",
    multiSelect: false,
    allowFreeText: true,
    additiveNotes: true,
    options: [
      { value: "yes", label: "Yes, above the navigation" },
      { value: "no", label: "No, not yet" },
    ],
  },
  {
    id: "extras",
    prompt: "Anything I should keep exactly as it is?",
    shortLabel: "Keep as is",
    multiSelect: false,
    allowFreeText: true,
    optional: true,
    options: [],
  },
];

const providerQuestion: Question = {
  id: "q0",
  prompt: "The migration touches 41 files. Should I split it into two PRs?",
  shortLabel: "Question 1",
  multiSelect: false,
  allowFreeText: true,
  options: [
    { value: "split", label: "Split into two PRs" },
    { value: "one", label: "Keep one PR" },
  ],
};

function questionRequest(
  questions: Question[],
  overrides: Partial<QuestionDecisionRequest> = {},
): QuestionDecisionRequest {
  return {
    kind: "question",
    key: `story:${questions.map((question) => question.id).join(",")}`,
    source: "native",
    optional: false,
    questions,
    askedAt: ASKED_AT,
    draftKey: `story-decision:${questions[0]?.id ?? "empty"}`,
    cancelLabel: questions.length > 1 ? "Skip all" : "Skip",
    interactionId: null,
    busy: false,
    cancelDisabled: false,
    error: null,
    submit: () => new Promise((resolve) => setTimeout(resolve, 400)),
    cancel: async () => {},
    ...overrides,
  };
}

const commandApprovalInteraction: PendingInteraction = {
  id: "pi_story_cmd",
  threadId: THREAD_ID,
  turnId: "turn_1",
  providerId: "claude-code",
  providerThreadId: "prov_1",
  providerRequestId: "req_1",
  status: "pending",
  statusReason: null,
  createdAt: ASKED_AT,
  resolvedAt: null,
  resolution: null,
  payload: {
    kind: "approval",
    reason: "Run release check and inspect diff before tagging",
    availableDecisions: ["allow_once", "allow_for_session", "deny"],
    subject: {
      kind: "command",
      itemId: "item_cmd_1",
      command:
        'pnpm --filter @omnyo/app test -- --run && cat <<\'EOF\' > /tmp/check.json\n{"release": "2.14.0", "dryRun": true}\nEOF',
      cwd: "/Users/alex/worktrees/omnyo/alex--exhaustive-decision-screen",
      actions: [],
      sessionGrant: null,
    },
  },
};

const fileChangeApprovalInteraction: PendingInteraction = {
  id: "pi_story_file",
  threadId: THREAD_ID,
  turnId: "turn_2",
  providerId: "claude-code",
  providerThreadId: "prov_1",
  providerRequestId: "req_2",
  status: "pending",
  statusReason: null,
  createdAt: ASKED_AT,
  resolvedAt: null,
  resolution: null,
  payload: {
    kind: "approval",
    reason: "Apply DecisionView header takeover and diff highlighting",
    availableDecisions: ["allow_once", "allow_for_session", "deny"],
    subject: {
      kind: "file_change",
      itemId: "item_file_1",
      writeScope:
        "/Users/alex/worktrees/omnyo/alex--exhaustive-decision-screen",
      sessionGrant: null,
    },
  },
};

const planApprovalInteraction: PendingInteraction = {
  id: "pi_story_plan",
  threadId: THREAD_ID,
  turnId: "turn_3",
  providerId: "claude-code",
  providerThreadId: "prov_1",
  providerRequestId: "req_3",
  status: "pending",
  statusReason: null,
  createdAt: ASKED_AT,
  resolvedAt: null,
  resolution: null,
  payload: {
    kind: "approval",
    reason: "Ready to implement the Decision Screen?",
    availableDecisions: ["allow_once", "allow_for_session", "deny"],
    subject: {
      kind: "plan",
      itemId: "item_plan_1",
      plan: "## Goal\nReplace the stacked 321 px chrome with a single **40 px** fullscreen Decision header.\n\n### Changes\n1. Route `DecisionView` into `SecondaryPanelLayout.mainTakeover`.\n2. Highlight shell commands and unified diffs with semantic colors:\n\n```diff\n--- a/apps/app/src/components/ui/markdown-code-highlight.css\n+++ b/apps/app/src/components/ui/markdown-code-highlight.css\n@@ -14,2 +14,4 @@\n .omnyo-code-highlight .sh__line--diff-add {\n   background: color-mix(in srgb, var(--diff-added) 14%, transparent);\n+  --sh-identifier: var(--diff-added);\n+  box-shadow: inset 2px 0 0 var(--diff-added);\n }\n```\n\n3. Collapse duplicate pre-ask prose permanently with a **Show raw** toggle.",
      planFilePath: "docs/plans/decision-screen.md",
    },
  },
};

const backgroundRows = [
  conversationRow({
    id: "msg_earlier",
    createdAt: ASKED_AT - 9 * 60_000,
    role: "assistant",
    text: "I mapped every settings section. There are nine today: General, Agents, Machines, Projects, Plugins, Skills, Team, Updates and Archive.",
  }),
  conversationRow({
    id: "msg_latest",
    createdAt: ASKED_AT - 30_000,
    role: "assistant",
    text: "Two layouts fit what we have:\n\n- **Tabs** keep each section one click away, but nine tabs overflow on a 13-inch screen.\n- **A sidebar** scales further and leaves room for search, at the cost of horizontal space.\n\nI can build either in about the same time.",
  }),
];

const fileChangeRows = [
  fileChangeRow({
    id: "work_file_1",
    callId: "item_file_1",
    createdAt: ASKED_AT - 5_000,
    approvalStatus: "waiting_for_approval",
    path: "apps/app/src/components/ui/markdown-code-highlight.css",
    kind: "update",
    diff: "@@ -14,3 +14,5 @@\n .omnyo-code-highlight .sh__line--diff-add {\n   background: color-mix(in srgb, var(--diff-added) 14%, transparent);\n+  --sh-identifier: var(--diff-added);\n+  box-shadow: inset 2px 0 0 var(--diff-added);\n }\n",
  }),
  fileChangeRow({
    id: "work_file_2",
    callId: "item_file_1",
    createdAt: ASKED_AT - 4_000,
    approvalStatus: "waiting_for_approval",
    path: "apps/app/src/components/secondary-panel/SecondaryPanelLayout.tsx",
    kind: "update",
    diff: "@@ -41,2 +41,6 @@\n   main: ReactNode;\n+  mainTakeover?: ReactNode;\n }\n",
  }),
];

const backgroundContext: DecisionContextSource = {
  background: selectDecisionBackgroundMessages(backgroundRows, {
    askedAt: ASKED_AT,
  }),
  timeline: null,
  onOpenInChat: () => {},
};

const fileDiffContext: DecisionContextSource = {
  background: selectDecisionBackgroundMessages(backgroundRows, {
    askedAt: ASKED_AT,
  }),
  timeline: {
    timelineRows: fileChangeRows,
    projectId: "proj_story",
    workspaceRootPath:
      "/Users/alex/worktrees/omnyo/alex--exhaustive-decision-screen",
  },
  onOpenInChat: () => {},
};

const sampleTriage: NeedsYouTriageController = {
  active: true,
  index: 1,
  total: 5,
  prevTarget: {
    projectId: "proj_story",
    threadId: "thr_prev",
    title: "Migrate OAuth token store",
  },
  nextTarget: {
    projectId: "proj_story",
    threadId: "thr_next",
    title: "Review Sentry alert rules",
  },
  goToAdjacent: () => {},
  advanceAfterResolve: () => {},
  exitTriage: () => {},
};

function promptPreviewFor(decision: DecisionRequest): string {
  switch (decision.kind) {
    case "question":
      return decision.questions[0]?.prompt ?? "";
    case "plan_review":
      return decision.title;
    case "approval":
      return decision.payload.reason ?? "Approval needed";
    case "proposal":
      return decision.proposal.label;
    case "prose_ask":
      return decision.needsYou.text;
  }
}

function Stage({
  width,
  height,
  decision,
  context,
  triage = null,
  initiallyMinimized = false,
}: {
  width: number;
  height: number;
  decision: DecisionRequest;
  context?: DecisionContextSource;
  triage?: NeedsYouTriageController | null;
  initiallyMinimized?: boolean;
}) {
  const [minimized, setMinimized] = useState(initiallyMinimized);

  return (
    <div
      className="relative overflow-hidden rounded-xl border border-border-hairline bg-background"
      style={{ width, height }}
    >
      {minimized ? (
        <div className="absolute inset-x-0 bottom-0 px-4 pb-2">
          <DecisionMinimizedBar
            threadId={THREAD_ID}
            prompt={promptPreviewFor(decision)}
            providerName={PROVIDER}
            askedAt={decision.askedAt}
            onAnswer={() => setMinimized(false)}
          />
        </div>
      ) : (
        <ThreadQuestionFormHost active submitHint="⌘↩">
          <DecisionView
            request={decision}
            threadId={THREAD_ID}
            threadTitle={THREAD_TITLE}
            providerName={PROVIDER}
            context={context}
            triage={triage}
            onMinimize={() => setMinimized(true)}
          />
        </ThreadQuestionFormHost>
      )}
    </div>
  );
}

function Frame({
  label,
  hint,
  children,
}: {
  label: string;
  hint: string;
  children: ReactNode;
}) {
  return (
    <StoryCard className="m-0 p-4">
      <StoryRow className="grid-cols-1 gap-y-3 px-0" label={label} hint={hint}>
        {children}
      </StoryRow>
    </StoryCard>
  );
}

export function WideBackground() {
  return (
    <Frame
      label="wide pane, transcript background"
      hint="single 40px header replaces pane chrome; prompt sits in the right answer column"
    >
      <Stage
        width={1100}
        height={680}
        decision={questionRequest([layoutQuestion])}
        context={backgroundContext}
      />
    </Frame>
  );
}

export function WideCompare() {
  return (
    <Frame
      label="wide pane, code & diff option previews"
      hint="brief + option previews with syntax and diff highlighting"
    >
      <Stage
        width={1100}
        height={680}
        decision={questionRequest([previewQuestion])}
        context={backgroundContext}
      />
    </Frame>
  );
}

export function PlanReview() {
  const decision: PlanReviewDecisionRequest = {
    kind: "plan_review",
    key: "pi:story_plan",
    optional: false,
    interaction: planApprovalInteraction,
    interactionId: planApprovalInteraction.id,
    askedAt: ASKED_AT,
    title: "Ready to implement the Decision Screen?",
    plan:
      planApprovalInteraction.payload.kind === "approval" &&
      planApprovalInteraction.payload.subject.kind === "plan"
        ? planApprovalInteraction.payload.subject.plan
        : "",
    planFilePath: "docs/plans/decision-screen.md",
    availableDecisions: ["allow_once", "allow_for_session", "deny"],
    busy: false,
    loadingDecision: null,
    error: null,
    decide: async () => {},
  };

  return (
    <Frame
      label="plan review"
      hint="fullscreen plan brief on the left, numbered approval choices and optional note on the right"
    >
      <Stage
        width={1100}
        height={680}
        decision={decision}
        context={backgroundContext}
      />
    </Frame>
  );
}

export function CommandApproval() {
  const decision: ApprovalDecisionRequest = {
    kind: "approval",
    key: "pi:story_cmd",
    optional: false,
    interaction: commandApprovalInteraction,
    interactionId: commandApprovalInteraction.id,
    askedAt: ASKED_AT,
    payload:
      commandApprovalInteraction.payload.kind === "approval"
        ? commandApprovalInteraction.payload
        : ({} as never),
    subject:
      commandApprovalInteraction.payload.kind === "approval" &&
      commandApprovalInteraction.payload.subject.kind !== "plan"
        ? commandApprovalInteraction.payload.subject
        : ({} as never),
    availableDecisions: ["allow_once", "allow_for_session", "deny"],
    busy: false,
    loadingDecision: null,
    error: null,
    decide: async () => {},
  };

  return (
    <Frame
      label="command approval"
      hint="syntax-highlighted shell command + heredoc with working directory and approval choices"
    >
      <Stage
        width={1100}
        height={680}
        decision={decision}
        context={backgroundContext}
      />
    </Frame>
  );
}

export function FileChangeDiffApproval() {
  const decision: ApprovalDecisionRequest = {
    kind: "approval",
    key: "pi:story_file",
    optional: false,
    interaction: fileChangeApprovalInteraction,
    interactionId: fileChangeApprovalInteraction.id,
    askedAt: ASKED_AT,
    payload:
      fileChangeApprovalInteraction.payload.kind === "approval"
        ? fileChangeApprovalInteraction.payload
        : ({} as never),
    subject:
      fileChangeApprovalInteraction.payload.kind === "approval" &&
      fileChangeApprovalInteraction.payload.subject.kind !== "plan"
        ? fileChangeApprovalInteraction.payload.subject
        : ({} as never),
    availableDecisions: ["allow_once", "allow_for_session", "deny"],
    busy: false,
    loadingDecision: null,
    error: null,
    decide: async () => {},
  };

  return (
    <Frame
      label="file-change diff approval"
      hint="live file diffs rendered with proper added/removed colors in the left context column"
    >
      <Stage
        width={1100}
        height={680}
        decision={decision}
        context={fileDiffContext}
      />
    </Frame>
  );
}

export function ProseAsk() {
  const decision: ProseAskDecisionRequest = {
    kind: "prose_ask",
    key: "prose:story",
    optional: true,
    interactionId: null,
    askedAt: ASKED_AT,
    needsYou: {
      latch: "latch_story",
      text: "Approve opening the PR against main",
      targetThreadId: THREAD_ID,
      targetProjectId: "proj_story",
      action: {
        kind: "approve",
        label: "Approve",
        exactReply: "Approved: opening the PR against main.",
      },
    },
    busy: false,
    error: null,
    sendReply: async () => {},
    dismiss: () => {},
  };

  return (
    <Frame
      label="prose ask (1-click expand)"
      hint="opened from NeedsYouLip; quick-reply option or custom reply"
    >
      <Stage
        width={1100}
        height={680}
        decision={decision}
        context={backgroundContext}
      />
    </Frame>
  );
}

export function TriageMode() {
  return (
    <Frame
      label="Needs You triage mode"
      hint="2 of 5 indicator and prev/next navigation in the 40px header"
    >
      <Stage
        width={1100}
        height={680}
        decision={questionRequest(multiQuestions)}
        context={backgroundContext}
        triage={sampleTriage}
      />
    </Frame>
  );
}

export function MultiQuestion() {
  return (
    <Frame
      label="three questions"
      hint="the header carries the stepper; the first question's own context wins over the transcript"
    >
      <Stage
        width={1100}
        height={680}
        decision={questionRequest(multiQuestions)}
        context={backgroundContext}
      />
    </Frame>
  );
}

export function NoContext() {
  return (
    <Frame
      label="no context"
      hint="nothing to show beside the answer, so one centred column"
    >
      <Stage
        width={1100}
        height={680}
        decision={questionRequest([layoutQuestion])}
      />
    </Frame>
  );
}

export function Narrow560() {
  return (
    <Frame
      label="narrow pane (560px)"
      hint="context stacks above the answer and clips with Show all"
    >
      <Stage
        width={560}
        height={820}
        decision={questionRequest(multiQuestions.slice(1))}
        context={backgroundContext}
      />
    </Frame>
  );
}

export function MinimizedBar() {
  return (
    <Frame
      label="minimized"
      hint="Esc or Chat leaves one line above the composer; Answer brings it back"
    >
      <Stage
        width={1100}
        height={240}
        decision={questionRequest([layoutQuestion])}
        context={backgroundContext}
        initiallyMinimized
      />
    </Frame>
  );
}

export function ProviderQuestion() {
  return (
    <Frame
      label="provider question"
      hint="asked through the agent's own tool; Cancel stops the turn"
    >
      <Stage
        width={1100}
        height={680}
        decision={questionRequest([providerQuestion], {
          key: "pi:story",
          source: "provider",
          cancelLabel: "Cancel",
          interactionId: "pi_story",
        })}
        context={backgroundContext}
      />
    </Frame>
  );
}

ErrorState.storyName = "Error";

export function ErrorState() {
  return (
    <Frame
      label="answer not sent"
      hint="the dot turns to the error tone and the alert sits under the answer"
    >
      <Stage
        width={1100}
        height={680}
        decision={questionRequest([layoutQuestion], {
          error: "The connection to this machine dropped. Submit it again.",
        })}
        context={backgroundContext}
      />
    </Frame>
  );
}

export function Sending() {
  return (
    <Frame
      label="sending"
      hint="the form stays visible but locked while the answer is delivered"
    >
      <Stage
        width={1100}
        height={680}
        decision={questionRequest([layoutQuestion], {
          busy: true,
          cancelDisabled: true,
        })}
        context={backgroundContext}
      />
    </Frame>
  );
}
