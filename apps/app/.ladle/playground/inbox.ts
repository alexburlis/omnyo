import type { StatusTone } from "@omnyo/shared-ui/status-dot";

export type Phase = "Needs you" | "Failed" | "Working" | "Waiting" | "Results";

export type Flow = {
  phase: Phase;
  bot?: boolean;
  unread?: boolean;
  shelf?: boolean;
  summary: string;
  messages: { from: "user" | "assistant"; text: string }[];
  finishAt?: number;
};

export type Chat = {
  id: number;
  project: string;
  title: string;
  time: string;
  tone: StatusTone;
  prompt: string;
  reply: string;
  parent?: number;
  pinned?: boolean;
  archived?: boolean;
  archiveDismissed?: boolean;
  sent: string[];
  draft: string;
  flow?: Flow;
};

export const inboxProjects = [
  "Omnyo",
  "Atlas",
  "Beacon",
  "Cedar",
  "Delta",
  "Ember",
];

export function initialFlow(phase: Phase, summary: string): Flow {
  return { phase, summary, messages: [] };
}

// INVARIANT: Fixtures start in activity order. Only conversation events move a row to the front.
export function inboxChats(): Chat[] {
  const rows: Chat[] = [];

  function add(
    project: string,
    title: string,
    time: string,
    phase: Phase,
    summary: string,
    prompt: string,
    options: Partial<Flow> = {},
    archived = false,
  ) {
    rows.push({
      id: rows.length + 1,
      project,
      title,
      time,
      prompt,
      reply: summary,
      draft: "",
      sent: [],
      tone: "neutral",
      archived,
      flow: { ...initialFlow(phase, summary), ...options },
    });
  }

  add(
    "Omnyo",
    "Omnyo Sentry Auto-Solve",
    "now",
    "Needs you",
    "I found 12 crashes when reopening a draft. The editor tries to restore the cursor before the text loads.\n\nShould I add a regression test and prepare a fix?",
    "Investigate the new crash in the draft editor.",
    { bot: true },
  );
  add(
    "Omnyo",
    "Knock Twice pilot",
    "1m",
    "Results",
    "Mapped reusable tools for the pilot.",
    "Which parts of the pilot can we reuse?",
    { unread: true },
  );
  add(
    "Atlas",
    "Offline map tiles",
    "2m",
    "Working",
    "Comparing downtown tiles at each zoom level.",
    "Which tiles take the most space?",
  );
  add(
    "Atlas",
    "Morning triage",
    "3m",
    "Working",
    "Reviewing overnight issues.",
    "Check new issues and flag regressions.",
    { bot: true },
  );
  add(
    "Cedar",
    "Morning triage",
    "3m",
    "Results",
    "No new regressions in the nightly build.",
    "Review the latest test results.",
    { bot: true, unread: true },
  );
  add(
    "Atlas",
    "Retry failed uploads",
    "5m",
    "Needs you",
    "Should retries include large files?",
    "Check retry behavior when the connection drops.",
  );
  add(
    "Beacon",
    "Speaker labels in exports",
    "9m",
    "Results",
    "Added names to transcript exports.",
    "Include the speaker for each paragraph.",
    { unread: true },
  );
  add(
    "Delta",
    "FAQ structured data",
    "18m",
    "Results",
    "Checked all six questions.",
    "Check the FAQ page against the published schema.",
  );
  add(
    "Ember",
    "Mobile build",
    "26m",
    "Waiting",
    "Waiting for the review to finish.",
    "Check the review status of build 412.",
  );
  add(
    "Beacon",
    "CI failure triage",
    "31m",
    "Failed",
    "The build log timed out. Retry the check when the runner is back.",
    "Find the first failing step.",
    { bot: true },
  );
  add(
    "Cedar",
    "Focus ring tokens",
    "42m",
    "Results",
    "Adjusted contrast on dark surfaces.",
    "Check keyboard focus on dark backgrounds.",
  );
  add(
    "Omnyo",
    "Release notes",
    "1h",
    "Results",
    "Grouped changes by platform.",
    "Draft notes for the next release.",
    { shelf: true },
  );
  add(
    "Ember",
    "Nightly check",
    "2h",
    "Results",
    "All eight checks passed.",
    "Run the nightly smoke tests.",
    { bot: true },
  );
  add(
    "Delta",
    "Weekly Content Feed",
    "3h",
    "Waiting",
    "Waiting for the weekly report.",
    "Summarize this week’s articles.",
    { bot: true },
  );
  add(
    "Beacon",
    "Model picker cleanup",
    "4h",
    "Results",
    "Removed duplicate models.",
    "Clean up duplicate entries.",
    {},
    true,
  );
  add(
    "Cedar",
    "Nightly digest",
    "5h",
    "Results",
    "Three pull requests merged.",
    "Summarize merged pull requests.",
    { bot: true },
    true,
  );

  return rows;
}

export type InboxView = "Inbox" | "Bots" | "Chats";

export const groups = [
  "Needs you",
  "Bots",
  "Results",
  "Working",
  "Waiting",
  "Shelf",
] as const;

export type Group = (typeof groups)[number];

function groupOf({ phase, bot, shelf }: Flow): Group {
  if (phase === "Needs you" || phase === "Failed") return "Needs you";

  if (shelf) return "Shelf";

  return bot ? "Bots" : phase;
}

export function visibleRows(rows: Chat[], view: InboxView, archived: boolean) {
  return rows.filter(
    ({ flow, archived: closed }) =>
      flow &&
      !!closed === (view !== "Inbox" && archived) &&
      (view === "Inbox" || !!flow.bot === (view === "Bots")),
  );
}

export function inboxGroups(rows: Chat[]) {
  return groups
    .map((label) => ({
      label,
      rows: rows.filter((chat) => chat.flow && groupOf(chat.flow) === label),
    }))
    .filter((group) => group.rows.length);
}

export type FlowEvent =
  | "finish"
  | "ask"
  | "wait"
  | "fail"
  | "resume"
  | "shelf"
  | "read"
  | "archive"
  | { send: string; decline?: boolean };

const updates = {
  finish: ["Results", "Finished the checks. The result is ready to review."],
  ask: ["Needs you", "Should I include the edge cases in the next check?"],
  wait: ["Waiting", "Waiting for the next build to become available."],
  fail: [
    "Failed",
    "The runner disconnected. Retry to pick up where it stopped.",
  ],
  resume: ["Working", "Resumed the check."],
} as const;

export function advance(
  rows: Chat[],
  id: number,
  event: FlowEvent,
  selected: number,
  now: number,
): Chat[] {
  const chat = rows.find((row) => row.id === id);

  if (!chat?.flow) return rows;
  const flow = chat.flow;

  function replace(patch: Partial<Chat>) {
    return rows.map((row) => (row.id === id ? { ...row, ...patch } : row));
  }

  if (event === "read")
    return replace({ flow: { ...flow, unread: !flow.unread } });

  if (event === "shelf")
    return replace({ flow: { ...flow, shelf: !flow.shelf } });

  if (event === "archive")
    return replace({
      archived: !chat.archived,
      flow: {
        ...flow,
        finishAt:
          chat.archived && flow.phase === "Working" ? now + 8000 : undefined,
      },
    });

  if (chat.archived) return rows;
  const message = typeof event === "object" ? event.send.trim() : "";

  if (typeof event === "object" && !message) return rows;

  const declined = typeof event === "object" && event.decline;

  const [phase, summary] = declined
    ? (["Results", "Left unchanged at your request."] as const)
    : updates[typeof event === "object" ? "resume" : event];

  const next: Flow = {
    ...flow,
    phase,
    summary,
    shelf: false,
    unread: id !== selected && phase !== "Working",
    finishAt: phase === "Working" ? now + 8000 : undefined,
    messages: [
      ...flow.messages,
      message
        ? { from: "user", text: message }
        : { from: "assistant", text: summary },
      ...(declined ? [{ from: "assistant" as const, text: summary }] : []),
    ],
  };

  return [
    {
      ...chat,
      flow: next,
      time: "now",
      title:
        chat.title === "New chat" && message
          ? message.slice(0, 45)
          : chat.title,
      draft: message && message === chat.draft.trim() ? "" : chat.draft,
    },
    ...rows.filter((row) => row.id !== id),
  ];
}
