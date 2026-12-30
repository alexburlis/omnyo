Limit how many chats run at once. When a machine is busy, Omnyo can run waiting chats on another machine you trust.

## Set limits

Open **Plugins → Installed plugins → Concurrency Limit**. Auto allows up to one chat per available processor on each host. Set a fixed maximum or clear it for Auto. The overall limit starts unlimited. Setting a limit to 0 pauses new turns until you change it.

Omnyo checks machine health every five seconds, even with overflow off. High load or memory pressure can temporarily lower both automatic and fixed host limits. A one-minute load average at or above the processor count halves the limit, and at 1.5 times that count new turns pause. Critical memory pressure also pauses new turns. Running turns and compaction continue. Omnyo rechecks queued messages as capacity returns.

## Choose trusted destinations

1. Under **Trusted destinations**, enable sending from an origin machine and select destinations you trust with the project and setup. New machines start unselected.
2. Leave **Include local edits** off to send only the Git base commit. Turn it on only if all destinations (including future ones) may receive staged, unstaged, deleted and eligible untracked files.
3. Turn on **Start waiting chats on a free machine** (off pauses overflow and keeps choices). Block incoming chats per host under **Host limits**.

Legacy settings keep old filters and send committed files only. **Use per-machine rules** clears implicit routes.

## Existing chats

Enable **Move waiting follow-ups and retries** per origin to share visible conversation text with trusted destinations and continue in a fresh session under the same chat ID. **Include older chats** also covers chats with no recorded machine choice. Known pins stay put.

Running turns finish in place. A single queued text follow-up or retry can move from a personal workspace or the default project folder. Git checkouts must be clean unless local edits are enabled. Attachments, background work, pending interactions, and chats over 1 MiB or 10,000 messages stay put. Provider sessions and credentials stay on the original machine.

## Where a chat starts

A new chat can move once before its first turn when the origin is full, overloaded or incompatible. Omnyo checks overall limits, resources, requirements, model and permissions, preferring matching OS/arch, then OS, then spare capacity.

Under **Project needs**, leave blank for automatic matching or enter comma-separated tags (`macos`, `windows`, `linux`, `arm64`, `x64`, `xcode`, `ios-simulator`, `nvidia-gpu`, `tag:<name>`). Per-machine rules allow cross-OS by default; iOS simulator requests still require a Mac runtime.

Explicit machine choices, handoffs, forks, child chats and machine-bound checkouts stay put. Moved Git chats use a [temporary copy](../environment-temporary-copy/PLUGIN_OVERVIEW.md). For a default project folder outside Git, the agent starts in an empty workspace on the trusted machine. It can reuse a verified local checkout, clone an authorized repository, install dependencies, or run commands on the original machine using existing access. Omnyo leaves the original folder and any nested repositories in place.

## For agents and scripts

Use `omnyo machine list` for host IDs. Omit a value to inspect.

```sh
omnyo concurrency-limit status [--json]
omnyo concurrency-limit global [unlimited|<limit>] [--json]
omnyo concurrency-limit host <host-id> [auto|<limit>] [--overflow on|off] [--tags a,b] [--json]
omnyo concurrency-limit overflow [on|off] [--json]
omnyo concurrency-limit origin <host-id> [on|off] [--destinations host-b,host-c] [--local-edits on|off] [--existing-chats off|automatic|include-older] [--json]
omnyo concurrency-limit needs <project-id> [<needs>|auto|any-os] [--json]
```

Changing an origin replaces legacy routing. `--destinations ""` clears destinations; `--overflow off` blocks incoming chats. Limits range from 0–10000. Use `omnyo thread start-on <thread-id> [--machine <machine>]` to inspect or move a waiting chat.

## Credits

Maintained by Omnyo, based on [bb's concurrency-limit plugin](https://github.com/get-bb/bb/tree/main/plugins/concurrency-limit) (MIT, copyright (c) 2026 Michael Yong and bb contributors).
