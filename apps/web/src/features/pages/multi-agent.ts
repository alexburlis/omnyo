import type { FeaturePageBody } from "../feature-types";

export const page: FeaturePageBody = {
  headline: "One chat builds, another reviews",
  lede: "Omnyo runs Claude Code and Codex as chats in one app, on your own Claude and ChatGPT sign-ins, and a Claude Code chat can start a Codex chat to review its work. Codex's findings come back to Claude Code when the review ends, and a child chat asks its parent, not you.",
  sections: [
    {
      heading: "Start a reviewer on another agent",
      body: "A Claude Code chat can start a Codex chat with `omnyo thread spawn` to review its work, then steer it with `omnyo thread tell`. The result comes back to the parent when the review ends.",
      bullets: [
        "Pick the agent, model and reasoning level per child",
        "Run a child on another of your machines",
        "Give it a fresh worktree on its own branch",
      ],
      visual: "multi-agent-spawn",
    },
    {
      heading: "Questions go to the parent, not you",
      body: "While its parent is live, a child never asks you. Its question arrives in the parent as a message, and the parent answers. You only hear what the chain cannot settle.",
      bullets: [],
      visual: "multi-agent-ask",
    },
    {
      heading: "Claude Code subagents stay visible",
      body: "When Claude Code hands work to its own subagents, each run is a timeline row you can expand, and the chat's status ring counts the ones still running.",
      bullets: [
        "Turn on Disable provider subagents to make every helper a full Omnyo chat",
      ],
      visual: "multi-agent-subagents",
    },
  ],
  goodToKnow: [
    {
      label: "Routing",
      value:
        "Parent and child talk automatically. Other chats only hear from each other when an agent sends a message.",
    },
    {
      label: "Depth",
      value:
        "Children can start children of their own. The sidebar nests them under their parent.",
    },
    {
      label: "Permissions",
      value:
        "A child inherits its parent's permission mode, adapted to its agent.",
    },
    {
      label: "Default agent",
      value:
        "`omnyo thread spawn` without `--provider`, a remembered project choice or a default agent set in Settings starts a Codex chat.",
    },
    {
      label: "Archive",
      value:
        "A parent is never Ready to archive while a chat it started still has work.",
    },
  ],
  faq: [
    {
      question:
        "How do I use Claude Code and Codex together without juggling terminals?",
      answer:
        "Open a chat for each agent in Omnyo, in the Mac app or in a browser on your own server. Claude Code runs on your Claude plan and Codex on your ChatGPT plan, both sit in one sidebar, and any two chats can open side by side in a split view. Or let one chat start the other with `omnyo thread spawn`, so you only talk to one. Each agent has to be signed in once on the computer that runs it.",
    },
    {
      question:
        "How do I get Codex to review the code Claude Code wrote before I merge it?",
      answer:
        "Ask your Claude Code chat to commit its work and start a Codex reviewer in the same worktree. It runs `omnyo thread spawn --provider codex` with a prompt to review the diff without editing files, then reads the findings when Codex finishes and can fix the serious ones. Codex runs as its own chat nested under the Claude Code chat, so you can open both and step in. The prompt to paste is in [Claude Code and Codex together](/guides/claude-code-and-codex-together).",
    },
    {
      question: "When are Claude Code and Codex on their own enough?",
      answer:
        "If you work in one terminal and only want an occasional second opinion, they are. OpenAI's [Codex plugin for Claude Code](https://github.com/openai/codex-plugin-cc) adds `/codex:review`, a read-only review that uses your local Codex sign-in, and `codex review --base main` does the same from Codex's own command line. Omnyo helps when you want both agents as chats you can watch side by side, either one starting the other, and children on another of your machines or in their own worktree.",
    },
    {
      question: "Can a Claude Code chat start a Codex chat?",
      answer:
        "Yes. `omnyo thread spawn --provider codex` starts it, `omnyo thread tell` messages it, and its result comes back to the parent when it finishes.",
    },
    {
      question: "Will chats message each other on their own?",
      answer:
        "Between parent and child, yes: questions go up and results come back. Other chats only hear from each other when an agent decides to send a message.",
    },
    {
      question: "Can I ask a side question without derailing the chat?",
      answer:
        "Yes. Reply in side chat opens a fork beside the main chat, and Send to main thread brings a useful answer back.",
    },
  ],
  relatedFeatures: ["goals-and-waits", "parallel-agents", "state-machines"],
  relatedGuides: [
    {
      slug: "orchestrate-coding-agents",
      label: "Orchestrate coding agents",
    },
    {
      slug: "claude-code-and-codex-together",
      label: "Claude Code and Codex together",
    },
  ],
};
