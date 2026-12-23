import type { FeaturePageBody } from "../feature-types";

export const page: FeaturePageBody = {
  headline: "Agents that follow through on their own",
  lede: "Set a goal in Codex or Claude Code and follow its progress in chat. You can also have a chat wake up at a specific time or when something changes.",
  sections: [
    {
      heading: "See what the agent is working toward",
      body: "Send `/goal All date parser tests pass` in a Codex or Claude Code chat. The provider tracks the goal. Its status and the current activity appear above the chat input.",
      bullets: [
        "Open the goal for Codex token usage or Claude Code’s latest check",
        "Send `/goal clear` to remove it",
      ],
      visual: "goals-and-waits-judge",
    },
    {
      heading: "Loops re-check until something changes",
      body: "`omnyo runs loop` wakes the chat with a prompt at an interval of 30 seconds or more. Each quiet check doubles the wait, up to a day, and the Glance card shows the next one.",
      bullets: ["Omnyo's server owns the timer, so loops survive restarts"],
      visual: "goals-and-waits-loop",
    },
    {
      heading: "Outside checks wait for your OK",
      body: "An agent's wait on a URL or a shell command is only a proposal until you accept it in the Inbox, which shows the exact URL or command.",
      bullets: [
        "URLs and files are checked every minute",
        "Commands every two minutes, stopped after 20 seconds",
      ],
      visual: "goals-and-waits-approve",
    },
  ],
  goodToKnow: [
    {
      label: "Wait on",
      value:
        "Another chat, a time, a URL, a file, a shell command, a machine or an automation run.",
    },
    {
      label: "Agents",
      value:
        "Codex and Claude Code report goal status. Pi extensions and ACP agents can handle /goal when they advertise it. Loops work across providers.",
    },
    {
      label: "Limits",
      value:
        "A wait without a deadline ends after 7 days. Your provider sets goal limits.",
    },
    {
      label: "CLI",
      value:
        "`omnyo wait sources` lists every wait type and its health; `omnyo wait check` tries one once.",
    },
    {
      label: "Not built in",
      value: "Waiting on GitHub pull requests or CI checks.",
    },
  ],
  faq: [
    {
      question: "Who decides when a goal is complete?",
      answer:
        "The provider handles completion. Claude Code runs its own evaluator. Codex tracks the goal on the thread. Omnyo shows the reported state without starting another chat.",
    },
    {
      question: "Can an agent poll a URL or run a command without asking me?",
      answer:
        "No. An agent's wait on a URL or a command stays a proposal until you accept it in the Inbox.",
    },
    {
      question: "How is this different from Automations?",
      answer:
        "Goals and waits act on a chat that already exists. [Automations](/features/automations) start new runs once or on a schedule, and [State Machines](/features/state-machines) run a graph of steps.",
    },
  ],
  relatedFeatures: ["state-machines", "automations", "multi-agent"],
  relatedGuides: [
    {
      slug: "orchestrate-coding-agents",
      label: "Orchestrate coding agents",
    },
  ],
};
