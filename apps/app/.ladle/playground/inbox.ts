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

export type Setup = {
  project: string;
  machine: string;
  branch: string;
  model: string;
  fast: boolean;
  permissions: string;
  mode: string;
  files: string[];
};

export type Chat = {
  history?: boolean;
  setup?: Setup;
  queue?: string[];
  expanded?: boolean;
  progress?: { paused: boolean; checked: boolean[] };
  archivedWith?: number;
  attachments?: string[];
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
  "Studio",
];

export function initialFlow(phase: Phase, summary: string): Flow {
  return {
    phase,
    summary,
    messages:
      phase === "Needs you" ? [{ from: "assistant", text: summary }] : [],
  };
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
    { context, ...options }: Partial<Flow> & { context?: string } = {},
    archived = false,
  ) {
    rows.push({
      id: rows.length + 1,
      project,
      title,
      time,
      prompt,
      reply: phase === "Needs you" ? (context ?? "") : summary,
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
    "Should I add a regression test and prepare a fix?",
    "Investigate the new crash in the draft editor.",
    {
      bot: true,
      context:
        "I found 12 crashes when reopening a draft. The editor tries to restore the cursor before the text loads.",
    },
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
    { context: "The upload retry currently skips files over 100 MB." },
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

// INVARIANT: Keep the same IDs in the inbox, activity list, and simulated history.
export function workspaceChats(example: string): Chat[] {
  const rows = inboxChats();

  if (example === "first") return [];
  const pilot = rows[1]!;

  if (example === "long-title") pilot.title = "RecordingOverlay".repeat(12);
  pilot.prompt =
    "Can we reuse the recording controls from Knock Twice for the desktop overlay?";
  pilot.reply =
    "Yes. The overlay fits in a single row. The timer has a fixed width so the controls stay put as the numbers change.";

  if (example === "working")
    pilot.flow = initialFlow("Working", "Checking the recording overlay.");
  const tiles = rows[2]!;
  tiles.flow = { ...tiles.flow!, unread: true };

  for (const [title, description] of [
    ["Map legend contrast", "Checked the labels against both map styles."],
    ["Earlier tile survey", "Compared vector and raster tiles."],
  ] as const) {
    rows.push({
      ...tiles,
      id: rows.length + 1,
      parent: tiles.id,
      history: rows.length === 17,
      time: rows.length === 17 ? "1d" : "6h",
      title,
      prompt: title,
      reply: description,
      flow: initialFlow("Results", description),
    });
  }

  return example === "empty-archive"
    ? rows.filter((row) => !row.archived)
    : rows;
}

export const sampleRunMs = 8000;

export function startConversation(
  rows: Chat[],
  text: string,
  setup: Setup,
  now: number,
) {
  const id = Math.max(18, ...rows.map((row) => row.id)) + 1;

  const chat: Chat = {
    id,
    project: setup.project,
    title: text.trim().slice(0, 45),
    time: "now",
    tone: "active",
    prompt: text,
    reply: "",
    draft: "",
    sent: [],
    attachments: setup.files,
    setup: { ...setup, files: [] },
    flow: {
      ...initialFlow("Working", "Working on your message."),
      finishAt: now + sampleRunMs,
    },
  };

  return [chat, ...rows];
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
  | "stop"
  | "finish"
  | "ask"
  | "wait"
  | "fail"
  | "resume"
  | "shelf"
  | "read"
  | "archive"
  | { send: string; decline?: boolean; quickReply?: boolean };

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

  if (event === "archive") {
    const closing = !chat.archived;

    return rows.map((row) => {
      if (
        !row.flow ||
        (row.id !== id &&
          !(closing
            ? row.parent === id && !row.archived
            : row.archivedWith === id))
      )
        return row;

      return {
        ...row,
        archived: closing,
        archivedWith: closing && row.id !== id ? id : undefined,
        flow: {
          ...row.flow,
          finishAt:
            !closing && row.flow.phase === "Working"
              ? now + sampleRunMs
              : undefined,
        },
      };
    });
  }

  if (chat.archived) return rows;

  if (event === "stop") {
    return replace({
      draft: [...(chat.queue ?? []), chat.draft].filter(Boolean).join("\n\n"),
      queue: [],
      flow: {
        ...flow,
        phase: "Results",
        finishAt: undefined,
        summary: "Stopped. Unsent replies are back in the editor.",
      },
    });
  }

  if (event === "finish" && chat.queue?.length) {
    const [queued, ...rest] = chat.queue;

    const updated = advance(
      replace({ queue: rest }),
      id,
      { send: queued! },
      selected,
      now,
    );

    return updated.map((row) =>
      row.id === id ? { ...row, draft: chat.draft } : row,
    );
  }

  const message = typeof event === "object" ? event.send.trim() : "";

  if (typeof event === "object" && !message) return rows;

  const sentDraft =
    typeof event === "object" &&
    !event.quickReply &&
    message === chat.draft.trim();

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
    finishAt: phase === "Working" ? now + sampleRunMs : undefined,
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
      queue: phase === "Working" ? chat.queue : [],
      draft:
        phase !== "Working" && chat.queue?.length
          ? [...chat.queue, chat.draft].filter(Boolean).join("\n\n")
          : sentDraft
            ? ""
            : chat.draft,
      setup:
        sentDraft && chat.setup ? { ...chat.setup, files: [] } : chat.setup,
    },
    ...rows.filter((row) => row.id !== id),
  ];
}
