import type { ShotName } from "./shots";

export const STORY_LINES = [
  "Claude Code in one terminal.",
  "Codex in another.",
  "A dev server in a third.",
  "One of them is waiting on you.",
] as const;

export const WINDOWS: readonly {
  title: string;
  lines: readonly string[];
  wait?: string;
}[] = [
  {
    title: "claude — harbor-ledger",
    lines: [
      "› add a CSV export to invoices",
      "Reading InvoiceTable.tsx",
      "Editing export.ts…",
    ],
  },
  {
    title: "codex — review",
    lines: ["› review feat/csv-export"],
    wait: "Waiting for you · 18 min",
  },
  {
    title: "codex — harbor-ledger",
    lines: [
      "› cover European date formats",
      "Plan: 9 test cases",
      "✓ dd.mm.yyyy",
    ],
  },
  {
    title: "codex — atlas-notes",
    lines: ["› triage new issues", "Reading 23 issues…"],
  },
  {
    title: "npm run dev — harbor-ledger",
    lines: ["$ npm run dev", "Port 5174 is in use", "Trying another one…"],
  },
  {
    title: "git — harbor-ledger",
    lines: ["$ git status", "On branch feat/csv-export", "4 files changed"],
  },
  {
    title: "notes.md",
    lines: [
      "- which tab was the review?",
      "- restart the preview",
      "- triage before standup",
    ],
  },
];

export const PAGE_TITLE =
  "Omnyo: open-source Claude Code GUI for agents and teams";

export const PAGE_DESCRIPTION =
  "Omnyo is a free, open-source Claude Code GUI for Mac. It runs Claude Code and Codex, shows which agent needs you, and holds your team's chat and task board.";

export const SHARE_IMAGE = {
  path: "/og-home.jpg",
  width: 2400,
  height: 1260,
  alt: "The Omnyo logo above the words: A Claude Code GUI that shows which agent needs you. Below, the Omnyo inbox with two chats under 'Needs you'.",
};

export const HERO = {
  eyebrow: "Free and open-source",
  title: ["A Claude Code GUI", "that shows which", "agent needs you"],
  sub: "Omnyo runs the real Claude Code and Codex on the sign-ins you already have, and sorts every session by what it needs from you. Your team's chat and task board are in the same app, on a machine you own.",
  checks: [
    "Every command an agent runs shows in the chat, with its output",
    "Your existing chats come over in one click",
    "Free and open-source under the MIT licence",
  ],
  note: "Used alone, it needs no account. Apple Silicon, macOS 13 or later.",
  trust:
    "Open-source under the MIT licence. 7,100+ commits since February 2026.",
} as const;

export const STORY_TITLE = [
  ["Trade", "a", "row", "of", "terminal", "tabs"],
  ["for", "one", "list", "of", "every", "chat"],
] as const;

export type StepVisual = { shot: ShotName; alt: string };

export const STEPS = [
  {
    id: "import",
    label: "Import",
    problem:
      "A terminal tab for every agent, plus a window for everything else.",
    title: "Bring in the chats you already have.",
    detail:
      "Import your recent Claude Code and Codex chats in one click. Each one continues where it was, and your original history is not changed.",
    visual: {
      shot: "chat-import",
      alt: "The import list with recent Claude Code and Codex chats.",
    },
  },
  {
    id: "answer",
    label: "Answer",
    problem: "An agent sits idle for hours because nobody saw its question.",
    title: "Answer the one that is waiting.",
    detail:
      "The inbox lists every chat by what it needs from you: working, waiting or done. A question from an agent sits at the top with its answer options, so you click one and go back to your own work.",
    visual: {
      shot: "inbox-who-needs-you",
      alt: "The inbox with a question from a Codex review and its answer options.",
    },
  },
  {
    id: "check",
    label: "Check",
    problem: "Work an agent called done goes out unchecked.",
    title: "Check what the agent really did.",
    detail:
      "Each file edit and each command is in the chat as it ran. Open a test run and you read the command, the exit code and the output yourself.",
    visual: {
      shot: "chat-tool-call-expanded",
      alt: "A test command opened in the chat, with its exit code and output.",
    },
  },
  {
    id: "team",
    label: "Team",
    problem:
      "The team's conversation about the work happens where the agents cannot take part.",
    title: "Put the work where your team sees it.",
    detail:
      "A task on the board stays linked to the agent chat that works on it, and the team talks about it in a channel of the same app.",
    visual: {
      shot: "task-board",
      alt: "The task board with columns from Backlog to Done.",
    },
  },
] as const satisfies readonly {
  id: string;
  label: string;
  problem: string;
  title: string;
  detail: string;
  visual: StepVisual;
}[];

export const PROMISES = [
  {
    title: "The real Claude Code and Codex",
    body: "Omnyo drives the command-line tools on your machine, on the sign-in each one already has. It runs no AI service and resells no tokens.",
  },
  {
    title: "No seats to count",
    body: "Free and MIT-licensed. On your own server there is no limit on users, messages or history.",
  },
  {
    title: "One server to look after",
    body: "It runs on a machine that stays on, keeps its data in one folder and updates itself. There is no separate database to run.",
  },
  {
    title: "Your old chats stay as they were",
    body: "Importing copies your chats in. The original Claude Code and Codex history is not changed.",
  },
] as const;

export type ChapterVisual =
  | { kind: "shot"; shot: ShotName; alt: string }
  | { kind: "art"; id: string };

export const FEATURES_TITLE =
  "Everything you do around the agents happens in the same app.";

export const CHAPTERS = [
  {
    feature: "Inbox",
    title: "Ten agents moving, and you can say where each one stands.",
    sub: "One list of every chat, with the ones that need you on top.",
    points: [
      {
        name: "Coding agents",
        text: "Claude Code and Codex are built in, and five more agents run when you switch them on.",
      },
      {
        name: "Parallel agents",
        text: "give a chat its own Git worktree and branch when you want one.",
      },
      {
        name: "Agents that work together",
        text: "one chat starts another on a different agent, for example Codex to review what Claude Code wrote, and hears back when it finishes.",
      },
      {
        name: "Notifications",
        text: "an alert when a chat finishes, needs you or fails.",
      },
    ],
    link: { href: "/features/inbox", label: "More on the inbox" },
    visual: {
      kind: "shot",
      shot: "chat-tool-calls",
      alt: "A Claude Code chat with its edits and test runs.",
    },
  },
  {
    feature: "Team chat",
    title: "Your team talks where the agents work.",
    sub: "Channels, direct messages and threads for the people, next to the chats of the agents they are talking about.",
    points: [
      { text: "Search and file sharing across the team's channels." },
      {
        text: "Bring over the workspace of the chat tool your team uses today.",
      },
    ],
    visual: {
      kind: "shot",
      shot: "team-chat-channel",
      alt: "A team channel with seven messages between two people.",
    },
  },
  {
    feature: "Kanban board",
    title: "Every task knows which agent is on it.",
    sub: "Plan the work on a board, hand a task to an agent from there, and open its chat from the card.",
    points: [
      { text: "Subtasks, priorities, due dates and comments on every task." },
      { text: "Assign a task to a teammate or to an agent." },
    ],
    visual: {
      kind: "shot",
      shot: "task-board",
      alt: "A board with five columns and eleven tasks.",
    },
  },
  {
    feature: "GitHub and Sentry",
    title:
      "An issue, a pull request or an error becomes an agent's job in one click.",
    points: [
      {
        text: "Browse the issues and pull requests of every project repository, and hand one to an agent.",
      },
      {
        text: "Each chat shows its branch, its changes, its commits and its pull request.",
      },
      {
        text: "Open a Sentry issue and start a Solve chat from it, or let Sentry Auto-Solve start one for you.",
      },
      {
        text: "Company automations open pull requests as the Omnyo bot, through a GitHub App on your organization, so no pull request hangs on one person's login.",
      },
    ],
    link: {
      href: "/features/integrations",
      label: "More on GitHub and Sentry",
    },
    visual: { kind: "art", id: "github" },
  },
  {
    feature: "Canvas",
    title: "Ask for a dashboard and it appears beside the chat.",
    sub: "You can open a board next to any chat, and each project has a dashboard. The agents fill them with designs and with dashboards that stay live.",
    points: [
      { text: "Share a whole canvas or one item on it with a teammate." },
      {
        name: "Stats",
        text: "running agents, token totals, throughput and model speed across every chat and machine, on one page.",
      },
      {
        name: "Usage and accounts",
        text: "the allowance of each Claude and Codex account, and the order in which chats use them.",
      },
    ],
    link: { href: "/features/canvas", label: "More on the canvas" },
    visual: {
      kind: "shot",
      shot: "canvas-dashboard",
      alt: "A project canvas with a dashboard an agent built.",
    },
  },
  {
    feature: "Automations",
    title: "Agents that start when something happens.",
    sub: "Run a prompt or a script on a schedule, or wake a chat when a URL answers, a file appears or a command succeeds.",
    points: [
      {
        name: "Workflows",
        text: "several agents working through the same steps, on any agent provider.",
      },
      {
        name: "State machines",
        text: "loops of waits, agent steps, commands and approvals, with templates such as Sentry Auto-Solve.",
      },
      {
        name: "Goals and waits",
        text: "a chat keeps working until its goal is met.",
      },
      {
        name: "Shared skills, workflows and integrations",
        text: "set up tools and connections once for the whole team, not on every machine.",
      },
    ],
    link: { href: "/features/automations", label: "More on automations" },
    visual: {
      kind: "shot",
      shot: "state-machine",
      alt: "A state machine with its steps and an approval.",
    },
  },
] as const satisfies readonly {
  feature: string;
  title: string;
  sub?: string;
  points: readonly { name?: string; text: string }[];
  link?: { href: string; label: string };
  visual: ChapterVisual;
}[];

export const MACHINES = {
  feature: "Shared machines",
  sub: "Any computer can host the server, and every enrolled machine runs agents. The one that sits idle most of the day is a good start.",
  points: [
    {
      name: "Self-hosting",
      text: "the server runs on a machine your team owns. Chats stay there, and prompts go to the AI provider you choose.",
    },
    {
      name: "Shared machines",
      text: "a teammate runs agents on a shared company machine without getting its owner's credentials.",
    },
    {
      name: "User permissions",
      text: "invite teammates and decide what each one can reach. A new chat or canvas is private to its creator until it is shared.",
    },
    {
      name: "Storage cleanup",
      text: "see what agents left on disk and in memory on each machine, and let old chat files be archived or deleted automatically.",
    },
    {
      name: "Remote and mobile",
      text: "follow and answer chats from a phone or any browser.",
    },
    {
      name: "RunShelf sandboxes",
      text: "agents call one tool to run light Windows, Linux, Mac, iOS and Android sandboxes and all major browsers.",
    },
  ],
} as const;

export const NUMBERS_TITLE = "Omnyo is built with Omnyo.";

export const NUMBERS_SUB =
  "These are the founder's own numbers, from one person's use, read on 4 December 2026.";

export const NUMBERS = [
  {
    prefix: "",
    value: "13",
    unit: "",
    caption: "agents running at once on the day we counted",
  },
  {
    prefix: "",
    value: "4,900",
    unit: "+",
    caption: "agent chats since September 2026",
  },
  { prefix: "", value: "1.1", unit: "million+", caption: "tool calls" },
  { prefix: "", value: "7,000", unit: "+", caption: "hours of agent work" },
  {
    prefix: "≤",
    value: "85",
    unit: "ms",
    caption: "to switch between chats",
  },
] as const;

export const NUMBERS_NOTE =
  "The 85 ms timing is from one M4 Pro Mac in October 2026, with no agent attached.";

export const COMPARISON_TITLE =
  "One app, or a terminal tab for every agent and a window for everything else.";

export const COMPARISON = [
  {
    row: "Finding the agent that needs you",
    without: "You click through terminal tabs until one of them is waiting.",
    with: "It is at the top of the inbox, under 'Needs you'.",
  },
  {
    row: "Everything that belongs to one task",
    without: "A terminal, a pull request tab and an issue tab for each task.",
    with: "The chat, its branch, its pull request and its card on the board are in one place.",
  },
  {
    row: "Talking about the work",
    without:
      "The team talks in a chat tool, and the agent sits in a terminal on one laptop.",
    with: "The team's channels are in the same app as the agents' chats.",
  },
  {
    row: "A second pair of eyes",
    without: "You copy the change from one terminal into another.",
    with: "One agent starts another to review its work, from the chat.",
  },
  {
    row: "What the team's tools cost",
    without: "A chat tool and an issue tracker, each billed per person.",
    with: "Free and open-source, with no price per seat.",
  },
  {
    row: "Where the team's data lives",
    without: "On the servers of each tool's vendor.",
    with: "On a server you run.",
  },
] as const;

export const PRICING = {
  title: "Free to run on your own machines.",
  plan: "Self-hosted",
  price: "Free",
  points: [
    "The whole app on this page, under the MIT licence",
    "No limit on users, messages or history on your own server",
    "Your own Claude Code and Codex sign-ins. Omnyo sells no AI, so you pay your AI provider as you do today.",
    "A free Omnyo account for a team or for remote access: up to 5 servers and 20 machines",
  ],
  note: "There is no paid plan today. If one comes, it will cover hosting or extras, and what is open-source today stays open-source.",
} as const;

export const CTA = {
  title: "Download it, import your chats, and see which one is waiting.",
  sub: "Free and open-source. Used alone, it needs no account.",
} as const;

export const BENTO_ORDER = [
  "usage-tracking",
  "stats",
  "glance",
  "notifications",
  "goals-and-waits",
  "keyboard",
  "state-machines",
  "canvas",
  "browser",
  "voice-coding",
  "integrations",
  "parallel-agents",
  "plugins",
  "storage-cleanup",
] as const;

export const IMPORTS = [
  {
    id: "claude-code",
    name: "Claude Code",
    brand: "#D97757",
    brandText: "#C15F3C",
    chats: [
      "Add CSV export",
      "Fix invoice rounding",
      "Explain the sync worker",
    ],
  },
  {
    id: "codex",
    name: "Codex",
    brand: null,
    brandText: null,
    chats: ["Date parser tests", "Review feat/csv-export", "Triage new issues"],
  },
  {
    id: "pi",
    name: "Pi",
    brand: "#6D5DFB",
    brandText: "#5B4BF0",
    chats: [
      "Speed up note search",
      "Rename the tag model",
      "Draft the changelog",
    ],
  },
  {
    id: "cursor",
    name: "Cursor",
    brand: null,
    brandText: null,
    chats: [
      "Tidy InvoiceTable props",
      "Dark mode for settings",
      "Fix the flaky login test",
    ],
  },
  {
    id: "opencode",
    name: "opencode",
    brand: "#2563EB",
    brandText: "#2563EB",
    chats: ["Move config to TOML", "Retry failed uploads", "Audit npm scripts"],
  },
  {
    id: "grok-build",
    name: "Grok Build",
    brand: null,
    brandText: null,
    chats: [
      "Profile the slow query",
      "Write the release notes",
      "Split the API client",
    ],
  },
  {
    id: "hermes-agent",
    name: "Hermes Agent",
    brand: null,
    brandText: null,
    chats: [
      "Summarise open PRs",
      "Plan the atlas-notes beta",
      "Prune stale branches",
    ],
  },
] as const satisfies readonly {
  id: string;
  name: string;
  brand: string | null;
  brandText: string | null;
  chats: readonly [string, string, string];
}[];

export const GUIDE_ONLY = [
  { label: "Cursor", slug: "switch-from-cursor" },
  { label: "Conductor", slug: "switch-from-conductor" },
  { label: "Superset", slug: "switch-from-superset" },
  { label: "T3 Code", slug: "switch-from-t3-code" },
  { label: "Vibe Kanban", slug: "switch-from-vibe-kanban" },
] as const;

export const QUESTIONS = [
  {
    question: "Is there a GUI for Claude Code?",
    answer:
      "Yes. Omnyo is one: a Mac app, also open in any browser, that runs the real Claude Code command-line tool and shows its chats, edits and commands in a window. It runs Codex the same way. Some people call this a Claude Code session manager, because it lists every session and what each one needs.",
  },
  {
    question: "How do I run several Claude Code sessions at once?",
    answer:
      "Start a chat for each task. Each chat can have its own Git worktree and branch, so the agents do not change each other's files, and the inbox shows all of them in one list.",
  },
  {
    question: "How do I know when an agent is waiting for me?",
    answer:
      "The inbox puts that chat under 'Needs you', with the agent's question and its answer options. You can also get an alert in the Mac app or the browser when a chat finishes, needs you or fails.",
  },
  {
    question: "Can Claude Code and Codex work together?",
    answer:
      "Yes. A chat on one agent can start a chat on the other, send it a message and hear back when it finishes. A common use is to let Codex review what Claude Code wrote.",
  },
  {
    question: "How many sessions can I run at once?",
    answer:
      "Omnyo sets no overall limit. By default each machine runs one chat per processor at a time, and you can change that. The founder had 13 agents running at once on the day we counted. What you can run also depends on the allowance of your Claude and Codex accounts.",
  },
  {
    question:
      "Does it use the Claude and ChatGPT subscriptions I already have?",
    answer:
      "Yes. Omnyo drives the Claude Code and Codex tools installed on your machine, each on the Claude or ChatGPT sign-in it already has. Omnyo sells no AI and resells no tokens.",
  },
  {
    question: "What happens to my existing Claude Code and Codex chats?",
    answer:
      "You import the recent ones in one click and continue each where it was. The original history is not changed, so you can go back to the terminal at any time.",
  },
  {
    question: "Can I answer an agent from my phone?",
    answer:
      "Yes, in the phone's browser, through Omnyo connect or Tailscale. An iPhone app is coming soon.",
  },
  {
    question: "Can I continue a session on another computer?",
    answer:
      "Yes. The chats live on your server, so any browser that can reach it shows the same chats, and every machine you enrol can run agents.",
  },
  {
    question: "Can I run it on a spare Mac mini?",
    answer:
      "Yes. Any computer can host the server, and a machine that stays on is the right one. It keeps its data in one folder, updates itself and needs no separate database.",
  },
  {
    question: "Do I have to use git worktrees?",
    answer:
      "No. A worktree is a choice for each chat. A chat can also work in the folder you already have.",
  },
  {
    question: "Is it free, and what does a team pay?",
    answer:
      "It is free and MIT-licensed, for one person or a team, with no price per seat. There is no paid plan today. You keep paying your AI provider for Claude Code and Codex as before.",
  },
  {
    question: "Do I need an account?",
    answer:
      "Not when you use it alone on your own machines. A team, or remote access through Omnyo connect, needs a free Omnyo account. You sign in with GitHub. The free account covers up to 5 servers and 20 machines.",
  },
  {
    question: "What do I have to run and maintain to self-host it?",
    answer:
      "One server on a machine that stays on. It stores everything in one data folder, so a backup is that folder and its key, and it updates itself.",
  },
  {
    question: "Who on my team can see my chats and run agents on my machines?",
    answer:
      "A new chat is private to you until you share it. You invite teammates and decide what each one can reach, and a teammate never gets your credentials.",
  },
  {
    question: "Can I use only the parts I need?",
    answer:
      "Yes. The parts of Omnyo are plugins, and a plugin can be switched off.",
  },
] as const;
