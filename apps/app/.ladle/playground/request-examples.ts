import { approvals, type ApprovalKind } from "./approval-samples";
import type { RequestKind } from "./decision-examples";
import type { Chat, Flow, Phase } from "./inbox";

export function isApproval(kind?: RequestKind): kind is ApprovalKind {
  return !!kind && Object.hasOwn(approvals, kind);
}

export const proposalDetails = {
  report: "The chat will wait for you to confirm the new build is available.",
  "watch-event": "The chat will resume when the next build finishes.",
  shelve: "The chat will move to the Shelf. You can bring it back from there.",
  "stop-waiting": "The current wait will end. Deny to keep waiting.",
};

export function isProposal(kind?: RequestKind) {
  return (
    kind === "proposal" || (!!kind && Object.hasOwn(proposalDetails, kind))
  );
}

export function requiresButton(kind?: RequestKind) {
  return !!kind && kind !== "plan" && kind !== "prose" && kind !== "queued";
}

export function extraRequests(start: number): Chat[] {
  const rows: Chat[] = [];

  function add(
    request: RequestKind,
    project: string,
    title: string,
    prompt: string,
    reply: string,
    summary: string,
    phase: Phase = "Needs you",
    record = summary,
  ) {
    const row: Chat = {
      id: start + rows.length,
      project,
      title,
      time: "now",
      prompt,
      reply,
      tone: "neutral",
      draft: "",
      sent: [],
      flow: {
        request,
        phase,
        summary,
        messages:
          phase === "Needs you" || request === "prose"
            ? [{ from: "assistant", text: record }]
            : [],
      },
    };

    rows.push(row);

    return row;
  }

  for (const kind of ["file", "scope", "tool", "proposal"] as const) {
    const sample = approvals[kind];
    add(
      kind,
      { file: "Omnyo", scope: "Studio", tool: "Atlas", proposal: "Beacon" }[
        kind
      ],
      sample.title,
      sample.prompt,
      sample.context,
      sample.question,
      "Needs you",
      sample.record,
    );
  }

  add(
    "manual",
    "Ember",
    "Check the beta build",
    "Watch for the new build on my phone.",
    "I can resume testing when the build is available on your device.",
    "Has the beta build appeared on your phone?",
    "Waiting",
  );
  add(
    "returned",
    "Beacon",
    "Import restored",
    "Tell me when the last export is available.",
    "The export finished. All 84 captions and their timestamps are available for comparison.",
    "Continue with the exported captions?",
  );

  const parent = add(
    "blocked",
    "Studio",
    "License review",
    "Prepare the image set for the catalog.",
    "The layout is ready. The image review needs a decision about two photos before I can finish.",
    "Waiting on Image credits",
  );

  const child = add(
    "queued",
    "Studio",
    "Image credits",
    "Check which photos can be used.",
    "Two images have no credit line. The other ten are ready.",
    "Leave out the two uncredited photos?",
  );

  child.parent = parent.id;
  parent.flow!.target = child.id;
  child.flow!.request = undefined;

  const problem = add(
    "failure",
    "Delta",
    "Preview build failed",
    "Check the preview build.",
    "The source branch was deleted. Start from the replacement branch to keep your queued messages.",
    "The original branch is unavailable.",
    "Failed",
  );

  problem.queue = [
    "Compare tablet screenshots.",
    "Check contrast in dark mode.",
  ];

  const pending = add(
    "queued",
    "Omnyo",
    "Search results",
    "Review search on narrow screens.",
    "I can show the matched text below the filename. There’s also a separate question about sorting.",
    "Show a matching line below each filename?",
  );

  pending.flow!.nextQuestion = "Sort matching files by last edit?";
  add(
    "prose",
    "Atlas",
    "Release summary",
    "Draft the announcement for our beta testers.",
    "The draft is ready. I left the closing line open so you can choose the audience.",
    "Who should receive the first draft?",
    "Results",
  );
  add(
    "form",
    "Cedar",
    "Issue routing",
    "Prepare the issue for triage.",
    "The issue is ready as a draft. Choose a destination before handing it to the team.",
    "Which team owns this issue?",
  );
  add(
    "external",
    "Ember",
    "Reconnect the calendar",
    "Check the meeting schedule.",
    "The calendar needs to be reconnected in its own app. No account is connected in this sample.",
    "Waiting for calendar sign-in",
  );
  add(
    "unsupported",
    "Delta",
    "Plugin request",
    "Check the translation queue.",
    "The translation plugin sent a request that this client cannot display.",
    "Translation plugin unavailable",
  );

  for (const kind of [
    "report",
    "watch-event",
    "shelve",
    "stop-waiting",
  ] as const) {
    const [title, question] = {
      report: ["Build reminder", "Wait for your confirmation?"],
      "watch-event": ["Build progress", "Wait for the build to finish?"],
      shelve: ["Pause this review", "Move this review to the Shelf?"],
      "stop-waiting": ["End the build wait", "Stop waiting for this build?"],
    }[kind];

    add(
      kind,
      "Ember",
      title,
      "Review the status of the latest build.",
      "The build is still in the queue. There are no changes to review yet.",
      question,
    );
  }

  return rows;
}

export function finishRequest(flow: Flow, declined: boolean): Partial<Flow> {
  if (flow.request === "stop-waiting" && declined)
    return { phase: "Waiting", summary: "Still waiting for the build." };

  if (declined) return {};

  switch (flow.request) {
    case "report":
      return {
        phase: "Waiting",
        request: "manual",
        summary: "Has the build arrived?",
      };
    case "proposal":
      return {
        phase: "Waiting",
        summary: "Watching for the checks to finish.",
      };
    case "watch-event":
      return { phase: "Waiting", summary: "Waiting for the build." };
    case "shelve":
      return { phase: "Results", shelf: true, summary: "Moved to the Shelf." };
    case "stop-waiting":
      return { phase: "Results", summary: "Stopped waiting for the build." };
    default:
      return {};
  }
}
