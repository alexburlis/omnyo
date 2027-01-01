import type { InboxPrimary } from "@omnyo/domain";
import {
  describePendingInteractionToolUse,
  summarizePendingInteractionRequestedPermissions,
} from "@omnyo/domain/core-ui";

export type ApprovalKind = "file" | "scope" | "tool" | "proposal";

export const searchChange = {
  path: "src/search.ts",
  patch: "@@ -8 +8 @@\n-const delayMs = 500;\n+const delayMs = 150;",
};

const iconPermissions = {
  network: { enabled: true },
  fileSystem: { read: ["./assets"], write: ["./previews"] },
};

const [network, read, write] =
  summarizePendingInteractionRequestedPermissions(iconPermissions);

const issue = describePendingInteractionToolUse({
  kind: "approval",
  reason: "Create a GitHub issue?",
  availableDecisions: ["allow_once", "allow_for_session", "deny"],
  subject: {
    kind: "tool_use",
    itemId: "issue_preview",
    tool: "mcp__github__create_issue",
    presentation: {
      icon: { glyph: "Globe" },
      label: { pending: "Creating issue", completed: "Created issue" },
      title: "demo-studio/player",
      detail: "Captions disappear in full screen",
    },
  },
});

export const buildWatch = {
  kind: "accept-proposal",
  proposalKind: "watch",
  label: "Watch this build for 30 minutes?",
  waitId: "sample_build_watch",
  checks: ["Check the web build", "Check the smoke tests"],
} satisfies InboxPrimary;

type EvidenceRow = readonly [label: string, value: string, format?: "code"];

export const evidenceRows: Record<
  Exclude<ApprovalKind, "file">,
  EvidenceRow[]
> = {
  scope: [
    [read!, iconPermissions.fileSystem.read.join(", "), "code"],
    [write!, iconPermissions.fileSystem.write.join(", "), "code"],
    [network!, "Download missing icons"],
  ],
  tool: [
    ["Tool", issue.tool, "code"],
    ["Repository", issue.headline!],
    ["Title", issue.detail!],
  ],
  proposal: [
    ["Schedule", "Every 5 minutes for up to 30 minutes"],
    ["Checks", buildWatch.checks.join(" · ")],
    ["Notify", "When a check fails or both pass"],
  ],
};

function record(kind: Exclude<ApprovalKind, "file">, question: string) {
  const lines = evidenceRows[kind].map(
    ([label, value]) => "- **" + label + "** — " + value,
  );

  return question + "\n\n" + lines.join("\n");
}

const fileQuestion = "Shorten the search delay?";

const scopeQuestion = "Allow folder and network access?";

export const approvals: Record<
  ApprovalKind,
  {
    title: string;
    prompt: string;
    context: string;
    question: string;
    record: string;
  }
> = {
  file: {
    title: "Search delay",
    prompt: "Search feels slow after I stop typing. What’s causing it?",
    context:
      "Search waits half a second before it starts. I can reduce that delay to 150 ms with a one-line edit.",
    question: fileQuestion,
    record:
      fileQuestion +
      "\n\n`" +
      searchChange.path +
      "`\n\n```diff\n" +
      searchChange.patch +
      "\n```",
  },
  scope: {
    title: "Icon previews",
    prompt: "Preview the updated icons without changing the originals.",
    context:
      "Two icons are missing locally. I need to download them and save the previews in a separate folder.",
    question: scopeQuestion,
    record: record("scope", scopeQuestion),
  },
  tool: {
    title: "Report missing captions",
    prompt: "Can you file a bug for the full-screen caption issue?",
    context:
      "I reproduced the issue in the preview player. The report includes the steps and browser version. It leaves out the recording.",
    question: issue.title,
    record: record("tool", issue.title),
  },
  proposal: {
    title: "Watch the build",
    prompt: "Let me know when the preview build is ready to review.",
    context:
      "The build is running. I can check its status and the smoke tests for the next half hour.",
    question: buildWatch.label,
    record: record("proposal", buildWatch.label),
  },
};
