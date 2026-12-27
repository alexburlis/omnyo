Schedule work once or on a repeat, and let Omnyo run it while you do something else. An automation can start an agent thread with a prompt, or run a stored script on a selected machine.

## What you get

- A Workflows dashboard in the sidebar. Create, edit, pause, resume, and run scheduled automations. Open state machines and review installed workflow packages in the same dashboard.
- Two schedule types. Use a cron expression with a timezone for repeating work. Use a date, or a delay such as `2h`, for one-shot work.
- Agent mode. Pick the provider, model, reasoning level, and permission mode. Start a new thread, re-prompt an existing thread, or create a new worktree for each run.
- Script mode. Store a bash, sh, node, or python3 script. Each run records stdout, stderr, and the exit code. A script that prints nothing is recorded as a silent tick.
- Failure notices. A scheduled automation retries a failed run with backoff and pauses itself after 3 failures in a row; transient provider failures keep retrying without pausing. The first failure in a row and the pause each queue a web and desktop notification through Push notifications, so a broken automation does not fail silently. Notices for runs older than a day are not sent.

## For agents

Agents get the `automations` skill and the `omnyo automation` command: `create`, `request-approval`, `list`, `show`, `update`, `pause`, `resume`, `run`, `runs`, and `delete`. All commands accept `--json`. Threads that an automation starts cannot create automations.

For a recurring script on a specific machine, create it paused with `--disabled`. From the same chat, use `omnyo automation request-approval <automationId> --project <id> --machine <host-id>`. The owner can approve it in the chat or Inbox to run it now and enable the schedule.

Unassigned scripts use the configured machine or the Omnyo server. New standard-project scripts use that host's project source when available; Personal and projects without one run in the plugin's shared script storage. Existing scripts run there until changed. A script can instead select an absolute path on the execution machine, and its detail view shows the resolved directory. Agent runs use the providers you already have installed.

## Credits

Maintained and extended by Omnyo, based on the [automations plugin in bb](https://github.com/get-bb/bb/tree/main/plugins/automations). Thank you to Michael Yong and the bb contributors for the original work. The upstream code is [MIT licensed](https://github.com/get-bb/bb/blob/main/LICENSE), copyright (c) 2026 Michael Yong.
