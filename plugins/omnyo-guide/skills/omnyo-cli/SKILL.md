---
name: omnyo-cli
description: "Inspect or manage Omnyo state with the Omnyo CLI; use for Omnyo commands and configuration."
---

# Omnyo CLI

If the target is unclear, run `omnyo status --json`. Resolve IDs before changes.
Specify the project for cross-project commands and the machine or environment
when ambiguous. Use paths and help on the machine that runs the command.

## Recover without repeating work

- **Explicit access denial** — Save the checkpoint and report the missing access. Retry
  that step only after verifying an access change. Never try another route.
- **Timeout or restart** — Use the available status tool first, before
  opening files or reading CLI references. Check the original job. If it
  finished, collect the saved result and exit status by terminal ID. Return
  the result in the requested format. For CLI output use
  `omnyo terminal output <id> --json` and check for truncation.
- **Still running** — When status gives the live terminal, exit wait and
  destination, confirm and reuse that route directly. Use logs or CLI
  references only to resolve missing or conflicting evidence. Do not start
  a second job or wait. On a busy lane, save your checkpoint and leave the
  other job alone. If quota runs out, save progress and stay within the
  approved allowance.
- **Missing input or tool** — Verify the checkout and working directory. List
  available outputs, executables or project scripts before regenerating or
  installing anything. For unknown flags, read the error and local `--help`.

## Use the CLI safely

Parse `--json` from stdout only. Check exit status and confirm the affected
state. Use file or stdin options for multiline text. Keep credentials out of
commands, machine inputs and public shares. Browser sessions share sign-ins.
Use `--yes` only for confirmed actions. Before a server move, run the check
and show the checklist. Moving, abandoning a move or unlocking an old copy
requires explicit confirmation in this conversation.
Check live work before marking your machine away. Doing so stops this thread.

## Read the relevant reference

Use the skill base directory. For a remote skill, find the installed ID with
`omnyo skill list --environment <id> --json`, then use
`omnyo skill show <skill-id> --environment <id> --path references/<file>.md`.
A structured tool that verifies the same state needs no extra CLI lookup.

- Before waiting or managing terminals, messages or queues, read references/thread-operation.md.
  Check `omnyo wait list --self --json` and reuse existing waits. Explicit
  waits use handles and `yieldUntil`. Attach only a missing exit wait to
  an existing command. Reuse the source marker from
  `omnyo callback waiting --self --json`.
- For stopped threads, plans and goals, read references/failure-recovery.md.
- Before spawning, forking, creating projects or environments, selecting
  machines or moving servers, read references/thread-creation.md.
- For machines, environment retirement, providers, browsers, native builds,
  updates or usage privacy, read references/operations.md.
- For JSON shapes, shell syntax, server selection, logs and common checks,
  read references/cli-usage.md. It also covers `omnyo explore`.
- Find core and thread commands in references/command-index.md and
  references/thread-command-index.md. Use live help for flags and defaults.
- For setup, instructions and skills, read references/configuration.md.
  For settings keys, read references/app-settings.md.
- For plugin commands and configuration, read references/plugins.md and
  the owning plugin’s skill.
- For palette and favicon commands, read references/theme-commands.md.
  Before editing theme CSS, read references/theming.md.

Report the verified result and the stable ID or URL needed next.
