---
name: omnyo-cli
description: "Inspect or manage Omnyo state with the Omnyo CLI; use for Omnyo commands and configuration."
---

# Omnyo CLI

Use omnyo for Omnyo state and actions. Inspect context when the target project, host,
workspace, or execution selection is not already established.

## Start with context

```sh
omnyo status --json
```

Use JSON when command output controls later work. Use human output for quick
inspection.

Run `omnyo --version` for the CLI version. Use `omnyo --help` or `omnyo help [command]`
for help. Run omnyo guide for the system overview. Run omnyo guide <chapter> for one
area. Use omnyo <group> --help for current flags and defaults, or
`omnyo guide commands <group>` for every command in a group with its options on
one page.

## Diagnose a failed command

- For a missing file, confirm the machine, checkout and working directory.
  List the relevant outputs and verify the requested target before opening it.
- For a missing executable, check installed tools and the project’s own scripts
  before proposing an installation. For an unknown option, use help on the
  machine running the command.
- For an explicit access denial, preserve the checkpoint and name the missing
  access. Wait for a verified change before retrying that step.
- A client timeout can leave the original command running or already finished.
  Inspect the job status first. Collect the saved result by terminal ID if it
  finished. If it is running, verify the existing return route. If a lane is
  occupied, save your checkpoint and leave the other job alone.

## Recover a running command

After a restart, check the existing job with the available status tool.
If it reports the live terminal, its exit wait and the destination, confirm
that route directly. Reuse it. Those details satisfy the recovery check.
Use logs or CLI commands only to resolve missing or conflicting evidence.

For CLI recovery, read `omnyo wait list --self --json` and verify the terminal
before starting work again. Reuse an existing exit wait.
When a legacy command started but
its wait registration failed, attach the missing event with
`omnyo wait --self --event terminal-exit:<terminal-id> --for <reason> --resume <next-step>`.
For a source chat, read `omnyo callback waiting --self --json` and reuse its
recorded marker. Explicit-wait chats use handles and `yieldUntil`.

## Errors and JSON

- Read the whole error before you run `--help`. A failed invocation prints the
  nearest command or option, the usage line, the valid options, and, for a
  missing project, thread, machine, or environment, the exact flag to add with
  the current ID filled in.
- With `--json`, a failure prints
  `{"ok": false, "error": {"code", "message", "hint"}}` on stdout and the
  readable message on stderr, and exits non-zero. Parse stdout only; `2>&1`
  mixes the message into the JSON.
- Output shapes differ by command: `omnyo thread list --json` is a bare array,
  `omnyo thread show --json` nests under `.thread`, `omnyo terminal list --json`
  wraps in `.sessions`. `omnyo guide json` lists each shape, and the help of the
  most-parsed commands ends with its JSON shape.
- Pass long or multi-line text from a file: `omnyo thread tell <id>
--message-file <path>`, `omnyo thread spawn --prompt-file <path>`, with `-` for
  stdin. Inside double quotes the shell runs `backticks` and `$(...)` before
  Omnyo sees the text, which silently corrupts Markdown and can execute commands.
- Timeouts take seconds or a duration with a unit (`90s`, `20m`, `4h`).
- Examples here use POSIX shell syntax. On a Windows machine the agent shell
  is usually PowerShell: read an environment variable as `$env:NAME`
  (`"$env:OMNYO_THREAD_ID"`), separate commands with `;` instead of `&&`, and
  continue a line with a backtick instead of a backslash.

A standalone CLI uses the saved `serverUrl` in `OMNYO_DATA_DIR/config.json` or
`~/.omnyo/config.json`; without a saved selection it targets http://127.0.0.1:38886.
`OMNYO_SERVER_URL` overrides that selection. Explicit repository development defaults
also take precedence over saved config. Invalid overrides or saved config fail
visibly. `OMNYO_HOST_DAEMON_PORT` retains its separate override and defaults.

## Read only the relevant reference

The references below cover CLI operations. A structured tool that verifies
the same state directly needs no additional CLI lookup.
If the base directory is on another machine, get the plugin's `omnyo-cli` ID
with `omnyo skill list --environment <id> --json`. Read the relevant file with
`omnyo skill show <skill-id> --environment <id> --path references/<file>.md`.

- Read references/operations.md for machine and environment provisioning,
  server moves, provider controls, thread context and options, native builds,
  browser control, web updates or usage privacy.
- Read references/command-index.md to find the exact core command path. Use
  live help for current flags and defaults.
- Read references/thread-command-index.md for thread commands and subcommands.
- Read references/configuration.md for settings, agent instructions, skills,
  remote clients, server maintenance, and environment setup scripts.
- Read references/thread-creation.md before you spawn or fork threads, create
  projects, select machines, move the server, or create environments.
- Read references/thread-operation.md before you end a turn on a wait, and
  for `omnyo wait`, the Inbox, messages, queues, interactions, panes, terminals,
  inspection, and long-running commands.
- Read references/failure-recovery.md when a thread fails, stops, or needs plan
  or goal recovery.
- Read references/theme-commands.md for palette and favicon commands. Read
  references/theming.md before you create or edit theme CSS.
- Read references/plugins.md for plugin discovery, install, build, update,
  configuration, runtime, and contributed commands.
- Read references/app-settings.md for complete app setting keys and effects.
- Run `omnyo explore` to browse the public Explore catalog of prompts, workflows,
  plugins and guides, `omnyo explore prompt/<slug> --text` for a prompt's exact
  text. It reads omnyohq.com directly, needs no running server, and sends no
  Omnyo thread or automation headers. Use `omnyo explore skills [--query <text>]
[--json]` for public source skills with publisher, license, reviewed revision,
  and source links; browsing does not install or execute them.

- Use `omnyo explore marketplace [--type skill|workflow|connector] [--query <text>]
[--category <category>] [--publisher <publisher>] [--json]` to browse skills,
  workflows and connectors together. Category and publisher values match exactly.
  Results link to source or setup details; the command installs nothing.

## Command habits

- Resolve names and IDs with a list or show command before mutation.
- Pass an explicit project when a command can act across projects.
- Pass an environment or machine selector when the default host is uncertain.
- Keep machine inputs free of secrets. Use plugin settings for credentials.
- Before moving a server, run the move check and show the checklist. A move
  stops all work. Never move a server, abandon a move or unlock an old copy
  without explicit confirmation in this conversation.
- Marking the machine hosting your thread away stops the thread. Check live
  threads and terminals before suspension.
- Browser tabs share signed-in sessions. Keep connection credentials on the
  browser host and out of chat and public port shares.
- Query provider models on the machine that will run the thread.
- Prefer non-interactive commands and machine-readable output for automation.
- Pass `--yes` for a confirmed destructive command in a non-interactive shell.
- Treat plugin commands as normal top-level commands after installation.

- Inspect real status, logs, API results, or diffs instead of assumptions.
- For launcher startup errors and console output, read `logs/server-stdio.log`
  or `logs/host-daemon-stdio.log` under the selected Omnyo data directory. These
  append across restarts; `omnyo-app`, `omnyo-server`, and `omnyo-host-daemon` capture
  service output there instead of forwarding it to their terminal.
- Keep file paths on the machine that owns the selected workspace.

## Common checks

```sh
omnyo project list --json
omnyo machine list --json
omnyo environment providers --json
omnyo provider list --environment "$OMNYO_ENVIRONMENT_ID" --json
omnyo thread show "$OMNYO_THREAD_ID" --json
omnyo thread context --self --json
omnyo environment status "$OMNYO_ENVIRONMENT_ID" --json
omnyo plugin list --json
omnyo skill list --environment "$OMNYO_ENVIRONMENT_ID" --json
```

## Completion

Confirm the command result and any affected thread, environment, plugin, or
remote service. Report the stable ID or URL that the user needs next.

`omnyo environment show <id>` reports core-owned lifecycle, retirement deadline and teardown attempts. Archive/delete of the last live thread starts the provider grace; unarchive cancels pending retirement. Once the grace passes and the workspace is destroyed, sends to the thread fail until `omnyo thread restore-environment <id>` asks the environment provider to restore it and reattaches it to an unarchived thread, without starting a turn; providers decide what restoring means (a worktree returns on the branch it held), some cannot restore, and uncommitted changes in the removed workspace are gone. Teardown errors remain visible and retry automatically. `omnyo environment delete <id>` requests cleanup immediately, including under a never-retire policy; destroyed is recorded after cleanup completes. Removal waits for live or stopping runtimes. Project source deletion remains available during project deletion, including removal of the last source, so providers can finish cleanup.

## Plugin configuration

Use `omnyo plugin config <id>` to inspect the plugin’s configuration and
`omnyo plugin config <id> set <key> <value>` to change it. Read the plugin’s own
skill for its commands, configuration meanings, and operating constraints.
Discover contributed command paths through `omnyo plugin list`, the generated
`plugin-commands` skill, or `omnyo plugin run <id> --help`.

Keep this skill and its references focused on core Omnyo commands. Plugin-specific
behavior belongs in the owning plugin’s `skills/` directory, including built-in
plugins; do not add plugin command manuals here.
