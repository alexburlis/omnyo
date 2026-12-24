---
name: wait-sources
description: "Wait on an outside event with omnyo wait --event: a URL answering (http), Mac memory and disk availability (mac-capacity), a file existing on a machine (file) or a shell command succeeding (command); or build a new event source for something else."
---

# Wait on outside events

Check `omnyo wait status --self --json` first. In explicit-wait chats,
owner-only sources below still require owner action. Agent subscriptions
cannot bypass approval. For an eligible source, use
`omnyo wait subscribe --self --event <key> --by <time> --json` and pass its
handle to `yieldUntil` when blocked. The registration examples below apply
to the owner and legacy chats.

Use these keys with `omnyo wait --event <key>` when Omnyo itself can check the
event. Prefer a callback, a sub-chat or `--chat` when another Omnyo chat or job
will report the result. Run `omnyo wait sources` for every installed family and
its health.

| Key                                        | Fires when                                                | Approval |
| ------------------------------------------ | --------------------------------------------------------- | -------- |
| `http:<url>`                               | The URL answers with a 2xx status                         | Owner    |
| `http:<url>#<text>`                        | It answers 2xx and the first 256 KB contain `<text>`      | Owner    |
| `file:<hostId>:<absolute path>`            | The file or folder exists on that machine                 | Owner    |
| `mac-capacity:<hostId>:<percent>:</path>`  | macOS pressure is normal and available space meets the minimum | Owner    |
| `command:<hostId>:<shell command>`         | The command exits 0 on that machine; stdout is the result | Owner    |
| `git-contains:<hostId>:<sha>@<ref>:<repo>` | `<ref>` in `<repo>` on that machine contains `<sha>`      | Owner    |

If you are the owner, you can run `omnyo wait check <key>`. It validates the key and runs one
check: `Fires now`, `Not yet`, or the error.

```sh
omnyo wait check "file:host_j3eq7xguuw:/tmp/build-done"
omnyo wait --self --key build-done --for "The build writes /tmp/build-done" \
  --event "file:host_j3eq7xguuw:/tmp/build-done"
```

## Mac capacity

When a job is blocked before submission, use one event instead of repeated
model checks. Substitute the exact host, existing absolute workspace path
and required integer free percentage (1 to 99). For example,

```sh
omnyo wait --self --key mac-ready --for "Mac ready to retry testing with at least 3% available" \
  --event "mac-capacity:host_j3eq7xguuw:3:/Users" --by 2h \
  --resume "Recheck admission and the queue before submitting once"
```

After approval Omnyo checks memory pressure and available disk space
every minute. The same macOS estimate as the queue includes reclaimable
space. Exactly 3% satisfies a 3% minimum. A missing measurement is an error. The wake
is advisory. Keep all admission checks, reservations and execution limits.
If the job already has a completion route, use that route alone.

## Rules

- **Owner approval.** Your wait on any of these keys becomes a
  proposal. The owner sees the exact target and accepts it from the
  Inbox; nothing runs before that. Only the owner can dry-run these keys. Say in
  your final message what the wait will run and why.
- **Not yet versus a problem.** A non-2xx answer, a connection error, a
  missing file, a non-zero exit and a disconnected machine all mean "not yet":
  the chat keeps waiting until the deadline. An unknown machine, a malformed
  key, a command that is not found (exit 126 or 127) or one that runs past 20
  seconds is a problem; after three in a row the owner sees "Can't check".
- **Cadence.** Omnyo checks `http`, `file`, `mac-capacity` and `git-contains` keys every minute and `command`
  keys every two minutes while a wait is pending.
- **Commands.** One line, at most 400 characters, run in the machine's home
  directory by its default shell. Keep them read-only and quick, such as
  `test -f`, `curl -fsS`, or `gh run view <id> --json status -q .status | grep -q completed`.
  They get the machine's environment without Omnyo's variables.
- **URLs.** Use http or https without credentials in the URL. The text after
  the first `#` is what to look for; Omnyo never sends a URL fragment.
- **Machine ids.** `omnyo machine list` shows them. The id goes before the first
  colon; the path or command follows it.

## Build a source for something else

When no family fits, such as a ticket tracker, a deploy service or a queue,
make a plugin that registers its own family:

1. Run `omnyo plugin new <name> --event-source`. The scaffold registers one
   family with `api.experimental_eventSources.register`, and has tests and a
   skill.
2. Edit `validate`, `describe` and `poll.check` in `server.ts`. Return
   `{ target, result }` for fired targets and `{ target, problem }` for targets
   that cannot be checked; throw only when the whole source cannot check.
3. Run the plugin's tests, then `omnyo plugin install .`.
4. Run `omnyo wait sources` and `omnyo wait check <family>:<target>`.

The omnyo-plugin-authoring skill has the full contract in its
backend-event-sources.md reference: backoff, proofs, owner approval, push
sources and machine access.
