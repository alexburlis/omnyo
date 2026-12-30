Use `--disabled` to create a paused automation. For a recurring script that needs
a specific execution machine, follow the [approval steps](script-runtime.md#request-owner-approval)
before the first run.

Schedule flags:

```text
--cron <expr>                  Recurring 5-field cron expression
--timezone <tz>                IANA timezone for --cron
--at <datetime>                One-shot run time, preferably ISO 8601
--in <duration>                One-shot delay, e.g. 30s, 5m, 2h, 1d
```

Agent mode flags:

```text
--prompt <prompt>              Prompt to run when due
--provider <id>                Provider ID
--model <model>                Model ID
--reasoning <level>            Level id the model lists, such as low, medium, or high
--service-tier <tier>          Literal tier id the provider lists, including none
--clear-service-tier           Clear the tier; cannot combine with --service-tier
--permission-mode <mode>       accept-edits, auto, or full
--target-thread <id>           Send all runs to this existing chat
--new-chat-per-run             Open a separate chat for every run
--environment <id-or-path>     Existing environment ID or unmanaged workspace path
--new-environment <kind>       Create a new environment (worktree)
--base-branch <branch>         Base branch for new managed worktrees
```

An agent schedule created in a chat defaults to that chat, even across
multiple one-time schedules. You can omit the workspace or supply the current
environment ID. To use another workspace, choose an existing chat there with
`--target-thread` alone. A path or new worktree requires `--new-chat-per-run`
when scheduling from a chat. Never combine that flag with `--target-thread`.
Outside a chat, pass `--target-thread` to reuse one conversation. Otherwise
each run starts a new chat. Existing schedules keep their saved behavior.

When `--permission-mode` is omitted, the plugin chooses Approve for me
(`auto`) when the provider supports it and otherwise uses Full Access
(`full`).

Script mode flags:

```text
--script <inline>              Inline script content
--script-file <path>           Copy script content from a file on a host
--host <name-or-id>            Host that owns --script-file (default: thread host or server)
--interpreter <name>           bash, sh, node, or python3
--timeout <duration>           Bare number of milliseconds or a duration with a
                               unit (90s, 5m); default 120000, max 3600000
--env-json <json>              Script variables as a string-to-string JSON object
--working-directory <value>    automation-storage, project, or an absolute path on the execution machine
```
