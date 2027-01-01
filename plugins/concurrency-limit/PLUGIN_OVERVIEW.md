Limit how many chats run at once. When a machine is busy, Omnyo can run waiting chats on another machine you trust.

## Set limits

In **Plugins → Installed plugins → Concurrency Limit**, choose Auto (one chat per processor) or a fixed limit. Zero pauses new turns. The global default is unlimited.

Every five seconds, Omnyo checks health even with overflow off. One-minute load at processor count halves either host limit. At 1.5× or critical memory pressure, starts pause. Running turns and compaction continue. Queued turns retry as capacity returns.

## Choose trusted destinations

1. Under **Trusted destinations**, enable sending from an origin machine and select destinations you trust with the project and setup. New machines start unselected.
2. Leave **Include local edits** off to send only the Git base commit. Turn it on only if all destinations (including future ones) may receive staged, unstaged, deleted and eligible untracked files.
3. Turn on **Start waiting chats on a free machine** (off pauses overflow and keeps choices). Block incoming chats per host under **Host limits**.

Legacy settings keep old filters and send committed files only. **Use per-machine rules** clears implicit routes.

## Existing chats

**Move waiting follow-ups and retries** shares visible text, workspace IDs, plan, recent Git hints and selected choices with trusted destinations. Each chat keeps its ID and starts a fresh session. **Include older chats** covers chats without a machine choice. Pins stay put.

Running turns finish in place. A single queued text follow-up or retry can move from a personal workspace or the default project folder. Git checkouts must be clean unless local edits are enabled. Attachments, background work, pending interactions, and chats over 1 MiB or 10,000 messages stay put. Provider sessions and credentials stay on the original machine.

## Where a chat starts

Overflow requires a healthy, connected worker. Failed setup returns the message to its original queue.

A new chat can move once when its origin is busy or incompatible. Eligible workers rank by OS, architecture and capacity. Enable locality per project to prefer registered sources first.

Under **Project needs**, leave blank for automatic matching or enter comma-separated tags (`macos`, `windows`, `linux`, `arm64`, `x64`, `xcode`, `ios-simulator`, `nvidia-gpu`, `tag:<name>`). Per-machine rules allow cross-OS by default; iOS simulator requests still require a Mac runtime.

Explicit choices, handoffs, forks, child chats and machine-bound checkouts stay put. Git chats use a [temporary copy](../environment-temporary-copy/PLUGIN_OVERVIEW.md). Outside Git, chats start in an empty workspace. Agents can reuse verified checkouts, clone authorized repositories, install dependencies or use existing access to the original machine. Original folders and nested repositories stay in place.

## For agents and scripts

Use `omnyo machine list` for host IDs. Omit a value to inspect.

```sh
omnyo concurrency-limit status [--json]
omnyo concurrency-limit global [unlimited|<limit>] [--json]
omnyo concurrency-limit host <host-id> [auto|<limit>] [--overflow on|off] [--tags a,b] [--json]
omnyo concurrency-limit overflow [on|off] [--json]
omnyo concurrency-limit origin <host-id> [on|off] [--destinations host-b,host-c] [--local-edits on|off] [--existing-chats off|automatic|include-older] [--json]
omnyo concurrency-limit needs <project-id> [<needs>|auto|any-os] [--json]
omnyo concurrency-limit locality <project-id> [on|off] [--json]
```

Changing an origin replaces legacy routing. `--destinations ""` clears destinations; `--overflow off` blocks incoming chats. Limits range from 0–10000. Use `omnyo thread start-on <thread-id> [--machine <machine>]` to inspect or move a waiting chat.

## Credits

Maintained by Omnyo, based on [bb's concurrency-limit plugin](https://github.com/get-bb/bb/tree/main/plugins/concurrency-limit) (MIT, copyright (c) 2026 Michael Yong and bb contributors).
