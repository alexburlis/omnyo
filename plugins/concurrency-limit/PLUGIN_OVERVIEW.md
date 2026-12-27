Limit how many chats run at once. When a machine is busy, Omnyo can run waiting chats on another machine you trust.

## Set limits

Open **Plugins → Installed plugins → Concurrency Limit**. Auto allows one thread per processor on each host. Set a fixed limit or clear it for Auto. Overall limit starts unlimited; 0 pauses ordinary starts. New turns wait at capacity while active turns and compaction continue.

## Choose trusted destinations

1. Under **Trusted destinations**, enable sending from an origin machine and select destinations you trust with the project and setup. New machines start unselected.
2. Leave **Include local edits** off to send only the Git base commit. Turn it on only if all destinations (including future ones) may receive staged, unstaged, deleted and eligible untracked files.
3. Turn on **Start waiting chats on a free machine** (off pauses overflow and keeps choices). Block incoming chats per host under **Host limits**.

Legacy settings keep old filters and send committed files only. **Use per-machine rules** clears implicit routes.

## Existing chats

Enable **Move waiting follow-ups and retries** per origin to share visible conversation text with trusted destinations and continue in a fresh session under the same chat ID. **Include older chats** also covers chats with no recorded machine choice. Known pins stay put.

Running turns finish in place. Only a single queued text follow-up or retry from a personal workspace or clean default Git checkout (unless local edits are on) can move. Attachments, background work, pending interactions, and chats over 1 MiB or 10,000 messages stay put. Destinations use a temporary copy; provider sessions and credentials stay on the origin.

## Where a chat starts

A new chat can move once before its first turn when the origin is full, overloaded or incompatible. Omnyo checks overall limits, resources, requirements, model and permissions, preferring matching OS/arch, then OS, then spare capacity.

Under **Project needs**, leave blank for automatic matching or enter comma-separated tags (`macos`, `windows`, `linux`, `arm64`, `x64`, `xcode`, `ios-simulator`, `nvidia-gpu`, `tag:<name>`). Per-machine rules allow cross-OS by default; iOS simulator requests still require a Mac runtime.

Explicit machine choices, forks, child chats and machine-bound checkouts stay put. Moved Git chats use a [temporary copy](../environment-temporary-copy/PLUGIN_OVERVIEW.md); run origin-only steps via `omnyo temporary-copy run`.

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
