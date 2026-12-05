export const PAGE_TITLE =
  "Omnyo: open-source Claude Code GUI for agents and teams";

export const PAGE_DESCRIPTION =
  "Omnyo is a free, open-source Claude Code GUI for Mac. It runs Claude Code and Codex, shows which agent needs you, and holds your team's chat and task board.";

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

export const SHARE_IMAGE = {
  path: "/og-home.jpg",
  width: 2400,
  height: 1260,
  alt: "The Omnyo logo above the words: A Claude Code GUI that shows which agent needs you. Below, the Omnyo inbox with two chats under 'Needs you'.",
};
