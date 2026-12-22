Use the chat provider’s native goal to work toward a checkable result. In a
Codex or Claude Code chat, send `/goal All date parser tests pass` or
`Create a goal: All date parser tests pass` as a standalone message.
Use `/goal` for current state and `/goal clear` to remove it. Codex also
accepts `/goal pause` and `/goal resume`.

The composer shows the objective, provider, reported state and current chat
activity when available. Open the row for Codex time and tokens or Claude
Code’s iteration count and last reason. A clear removes the row. Codex
completion also hides it. Claude Code runs its own evaluator. Omnyo creates
no judge or continuation for new chat goals.

Use `omnyo pursue status` for this chat. `omnyo pursue list` lists saved
plan goals, existing Pursue goals and loops.

## Loops

A loop is an Omnyo check wait. Omnyo wakes the chat with the prompt; a check that runs
`omnyo wait rearm` because nothing changed stays silent, and one that reports
something ends the wait, after which Goals opens the next.

See README.md for design notes and the failure modes they guard against.
