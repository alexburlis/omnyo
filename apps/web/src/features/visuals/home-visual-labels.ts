export const HOME_VISUAL_LABELS: Record<string, string> = {
  browser:
    "A chat beside Omnyo's browser panel. A bar above the page says Browser Automation is controlling this tab. The agent loads the invoices page of a local app, clicks Export CSV, sees the download confirmed and reports back in the chat.",
  canvas:
    "A chat with its Canvas board open beside it. While the agent fixes the date parser, the board updates live: the parser status runs to Done, the failing case turns into a passing one, the European bar on the test chart fills up, and the toolbar counts the updated cards.",
  github:
    "The GitHub page in Omnyo listing issues across projects. After a refresh, the issue an agent fixed shows as closed. Then Start on another issue hands it to a new agent, and the issue gets an agent badge.",
  glance:
    "A chat's Glance card updating as the agent works: Toward moves from 3 of 4 date formats passing to all 4 passing, then the status turns from Working to Done with a green result.",
  keyboard:
    "Omnyo's quick palette filtering as arch is typed: the Threads commands narrow to Archive thread and Search threads, Enter archives the chat, it leaves the sidebar and a Thread archived toast offers Undo.",
  notifications:
    "Omnyo notice cards sliding in beside the sidebar: Review: Add CSV export asks which date format to use, the recommended answer is tapped and the card confirms Sent before the next waiting chat slides in.",
  plugins:
    "Omnyo's Installed plugins page. Glance is switched on, then Omnyo Customizer starts picking: the outline follows the pointer to the Category button, a click opens Change this part of Omnyo with the button attached, and the change is typed in for an agent.",
  "state-machine":
    "A running State Machines instance moving through its loop: a new commit runs the checks, a failure goes to the fixer agent, its PR runs the checks again and success returns to waiting for commits, with the current state highlighted as it moves.",
  stats:
    "The Stats page live: agents running ticks from 5 to 6 as a subagent starts, output throughput moves with the work, and the charts of agents working in parallel and output throughput draw in.",
  storage:
    "Omnyo's Storage & retention page for one machine: thread storage by category with free disk space. Clear archived files deletes the stored files of archived threads but keeps their conversations, the archived total drops from 8.4 GB to 94 MB, free disk space rises, and a toast confirms 8.3 GB freed.",
  terminal:
    "An Omnyo chat stays visible above its composer terminal while Git shows changes in the chat's worktree.",
  usage:
    "The Account usage popover, opened from the usage rings in Omnyo's bottom bar: the Codex studio account runs down to its limit, and the next ready account, spare, starts serving while the chat keeps running.",
  voice:
    "An Omnyo chat composer while you dictate: a live waveform replaces the bottom row. You press Add to draft, the waveform pauses while it transcribes, your words land in the draft, and Send posts them to the chat.",
  waits:
    "A chat with the goal All date parser tests pass waiting for another chat, Review: Add CSV export. When that review finishes the wait ends, the tests run again and the goal check moves from 3 of 12 to 4 of 12.",
  worktrees:
    "Omnyo's new chat box with the Start in menu open. New worktree from main is picked and the chat is sent: it appears under Running in the sidebar, and its new worktree joins the list beside the worktrees of the other running chats, each on its own branch.",
};
