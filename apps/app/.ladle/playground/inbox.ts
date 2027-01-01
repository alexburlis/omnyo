import type { StatusTone } from "@omnyo/shared-ui/status-dot";

import {
  decisionExamples,
  settingsQuestions,
  checkCommand,
  recoveryPlan,
  requestStates,
  type RequestStage,
  type RequestKind,
} from "./decision-examples";

import {
  extraRequests,
  finishRequest,
  requiresButton,
} from "./request-examples";

export type Phase = "Needs you" | "Failed" | "Working" | "Waiting" | "Results";

export type Flow = {
  phase: Phase;
  request?: RequestKind;
  target?: number;
  stage?: RequestStage;
  nextQuestion?: string;
  lastQuestion?: boolean;
  folded?: boolean;
  revised?: boolean;
  formValue?: string;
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

  if (
    Object.hasOwn(decisionExamples, example) ||
    Object.hasOwn(requestStates, example)
  ) {
    const requests: Chat[] = [];

    function request(
      kind: RequestKind,
      project: string,
      title: string,
      prompt: string,
      context: string,
      followUp: string,
      reply: string,
      summary: string,
      record = summary,
    ) {
      const flow = initialFlow(
        kind === "optional" ? "Working" : "Needs you",
        summary,
      );

      requests.push({
        id: rows.length + requests.length + 1,
        project,
        title,
        prompt,
        reply: context,
        time: "now",
        tone: "neutral",
        draft: "",
        sent: [],
        flow: {
          ...flow,
          request: kind,
          messages: [
            { from: "user", text: followUp },
            { from: "assistant", text: reply },
            { from: "assistant", text: record },
          ],
        },
      });
    }

    request(
      "permission",
      "Beacon",
      "Caption export tests",
      "Find out why the last caption disappears on export.",
      "The final segment has no end time. The exporter treats that as an empty line and drops it.",
      "Can we reproduce it without touching the original recording?",
      "I prepared a small fixture with three captions. The test only reads the fixture and writes to a temporary directory.",
      "Run the caption tests on Mac Pro?",
      "Run the caption tests on Mac Pro?\n\n`" + checkCommand + "`",
    );
    request(
      "choices",
      "Omnyo",
      "Settings navigation",
      "Can we make settings easier to navigate?",
      "There are nine sections now. At laptop width the last three tabs move into an overflow menu.",
      "Keep the most common settings one click away. What would work?",
      "The sidebar has room for every section. On phones it can fold into a list, so the detail view keeps the full width.",
      settingsQuestions[0]!.prompt,
      settingsQuestions.map((q) => q.prompt).join("\n\n"),
    );
    request(
      "plan",
      "Atlas",
      "Resume interrupted uploads",
      "Make long uploads survive a network drop.",
      "A 600 MB upload currently restarts from zero when the network changes. The server already tracks which chunks it received.",
      "Keep it off cellular unless I explicitly agree.",
      "I’ll leave cellular off by default. This can ship entirely in the client and reuse the existing upload endpoint.",
      "Approve the recovery plan?",
      [
        "Approve the recovery plan?",
        ...recoveryPlan.map(
          (step, i) => i + 1 + ". " + step.label + " — " + step.detail,
        ),
      ].join("\n\n"),
    );
    request(
      "optional",
      "Studio",
      "Mobile screenshots",
      "Compare the phone and desktop layouts.",
      "I captured the first three screens at both sizes. All three fit without horizontal scrolling.",
      "Make sure the keyboard doesn’t cover the reply field.",
      "I’m checking the remaining screens with the keyboard open. I can finish the report either way.",
      "Include dark mode screenshots?",
    );

    if (Object.hasOwn(requestStates, example)) {
      const sample = requests[0]!;
      const stage = example as RequestStage;
      sample.flow!.stage = stage;

      if (stage === "changed") {
        sample.flow!.revised = true;
        sample.flow!.summary = "Run the full export suite instead?";
        sample.flow!.messages.at(-1)!.text =
          "Run the full export suite instead?\n\n`pnpm test -- src/export`";
      }

      if (stage === "answered" || stage === "interrupted") {
        sample.flow!.request = undefined;
        sample.flow!.phase = "Results";
        sample.flow!.summary =
          stage === "answered"
            ? "Already answered on another device."
            : "The session ended before you answered.";
        sample.flow!.messages.push({
          from: "assistant",
          text: sample.flow!.summary,
        });
      }

      sample.draft = "Please keep the original file.";

      return [...requests, ...rows];
    }

    const extra = extraRequests(rows.length + requests.length + 1);

    // INVARIANT: Keep the original walkthrough short and give the extended examples one shared Inbox.
    return extra.some((row) => row.flow?.request === example)
      ? [...extra, ...requests, ...rows]
      : [...requests, ...rows];
  }

  return example === "empty-archive"
    ? rows.filter((row) => !row.archived)
    : rows;
}

export function initialWorkspaceChat(rows: Chat[], example: string) {
  if (Object.hasOwn(requestStates, example))
    return rows.find((row) => row.flow?.stage === example);

  if (example === "retry")
    return rows.find((row) => row.flow?.phase === "Failed");

  if (Object.hasOwn(decisionExamples, example))
    return rows.find((row) => row.flow?.request === example);

  return rows.find((row) => row.id === (example ? 2 : 1));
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

function groupOf({ phase, bot, shelf, request }: Flow): Group {
  if ((request === "optional" || request === "manual") && !shelf)
    return "Needs you";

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
  | "refresh"
  | "dismiss"
  | "later"
  | "keep-waiting"
  | "fold"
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

  if (event === "fold")
    return replace({
      expanded: false,
      flow: { ...flow, folded: !flow.folded },
    });

  if (event === "refresh") {
    if (!flow.stage || flow.stage === "readonly") return rows;

    if (flow.stage === "uncertain" || flow.stage === "sending") {
      const summary = "Answer confirmed. The check is running.";

      return replace({
        flow: {
          ...flow,
          phase: "Working",
          stage: undefined,
          request: undefined,
          folded: false,
          summary,
          finishAt: now + sampleRunMs,
          messages: [...flow.messages, { from: "assistant", text: summary }],
        },
      });
    }

    return replace({ flow: { ...flow, stage: undefined, folded: false } });
  }

  if (event === "dismiss" || event === "later" || event === "keep-waiting") {
    const waiting = event !== "dismiss";

    const summary =
      event === "later"
        ? "Reminder set for tomorrow."
        : waiting
          ? "Waiting for the next update."
          : "Dismissed without sending an answer.";

    return replace({
      flow: {
        ...flow,
        request: undefined,
        stage: undefined,
        folded: false,
        summary,
        phase: waiting ? "Waiting" : "Results",
        messages: [...flow.messages, { from: "assistant", text: summary }],
      },
    });
  }

  if (event === "stop") {
    return replace({
      draft: [...(chat.queue ?? []), chat.draft].filter(Boolean).join("\n\n"),
      queue: [],
      flow: {
        ...flow,
        phase: "Results",
        request: undefined,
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

  if (
    typeof event === "object" &&
    (flow.stage ||
      (event.quickReply && !flow.request && flow.phase !== "Needs you"))
  )
    return rows;

  if (flow.request === "failure" && event === "resume") return rows;

  // SAFETY: A typed follow-up cannot bypass required answers or grant permission.
  if (
    requiresButton(flow.request) &&
    typeof event === "object" &&
    !event.quickReply
  ) {
    const pending = flow.phase === "Needs you" || flow.request === "optional";
    const messages = flow.messages.slice();
    messages.splice(
      pending ? Math.max(0, messages.length - 1) : messages.length,
      0,
      { from: "user", text: message },
    );

    return replace({
      draft: sentDraft ? "" : chat.draft,
      setup:
        sentDraft && chat.setup ? { ...chat.setup, files: [] } : chat.setup,
      flow: {
        ...flow,
        messages,
      },
    });
  }

  const declined = typeof event === "object" && event.decline === true;

  const [phase, summary] = declined
    ? (["Results", "Left unchanged at your request."] as const)
    : updates[typeof event === "object" ? "resume" : event];

  const outcome = message ? finishRequest(flow, declined) : {};

  const next: Flow = {
    ...flow,
    folded: undefined,
    request: undefined,
    stage: undefined,
    revised: undefined,
    lastQuestion: undefined,
    formValue: undefined,
    phase,
    summary,
    shelf: false,
    ...outcome,
    unread: id !== selected && phase !== "Working",
    finishAt:
      (outcome.phase ?? phase) === "Working" ? now + sampleRunMs : undefined,
    messages: [
      ...flow.messages,
      message
        ? { from: "user", text: message }
        : { from: "assistant", text: summary },
      ...(declined || outcome.summary
        ? [{ from: "assistant" as const, text: outcome.summary ?? summary }]
        : []),
    ],
  };

  if (flow.nextQuestion && message) {
    next.phase = "Needs you";
    next.summary = flow.nextQuestion;
    next.nextQuestion = undefined;
    next.lastQuestion = true;
    next.finishAt = undefined;
    next.messages.push({ from: "assistant", text: next.summary });
  }

  // INVARIANT: A blocking request pauses the queue. Its answer must never contain a queued follow-up.
  const keepQueue = next.phase === "Working" || next.phase === "Needs you";

  return [
    {
      ...chat,
      flow: next,
      time: "now",
      title:
        chat.title === "New chat" && message
          ? message.slice(0, 45)
          : chat.title,
      queue: keepQueue ? chat.queue : [],
      draft:
        !keepQueue && chat.queue?.length
          ? [...chat.queue, chat.draft].filter(Boolean).join("\n\n")
          : sentDraft
            ? ""
            : chat.draft,
      setup:
        sentDraft && chat.setup ? { ...chat.setup, files: [] } : chat.setup,
    },
    ...rows
      .filter((row) => row.id !== id)
      .map((row) => {
        if (
          !message ||
          row.flow?.request !== "blocked" ||
          row.flow.target !== id ||
          next.phase === "Needs you"
        )
          return row;
        const note = "Image credits answered. Continuing the review.";

        return {
          ...row,
          flow: {
            ...row.flow,
            request: undefined,
            target: undefined,
            phase: "Working" as const,
            summary: note,
            finishAt: row.archived ? undefined : now + sampleRunMs,
            messages: [
              ...row.flow.messages,
              { from: "assistant" as const, text: note },
            ],
          },
        };
      }),
  ];
}
