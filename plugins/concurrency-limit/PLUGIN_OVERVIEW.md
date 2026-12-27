Limit how many chats can run at once. When a machine is busy, Omnyo can start a new chat on another machine you trust.

## Set limits

Open **Plugins → Installed plugins → Concurrency Limit**. Auto allows one thread per available processor on each host. Set a fixed limit or clear the field to restore Auto. The overall limit starts at unlimited. A limit of 0 pauses ordinary starts in that scope.

New turns wait when a limit is reached. Active turns continue. Standalone and automatic compaction can run at capacity.

## Choose trusted destinations

1. Under **Trusted destinations**, enable sending from the machine where you normally start chats. Select each machine you trust to receive the project and run setup. New machines start unselected.
2. Leave **Include local edits** off for a copy of the Git base commit. Turn it on only if all selected destinations, including ones you add later, can receive staged and unstaged changes, deletions and eligible untracked files from this origin.
3. Turn on **Start waiting chats on a free machine**. Turn it off to pause all overflow and keep your choices. To block incoming chats on one machine, turn off its switch under **Host limits**.

Legacy settings keep the old filters and copy committed files only. **Use per-machine rules** clears implicit routes. Choose destinations for each origin.

## Existing chats

Turn on **Move waiting follow-ups and retries** separately for each origin. This shares visible conversation text with trusted destinations and starts a fresh agent session in the same chat. Only enable **Include older chats** if those machines may receive history from chats whose original machine choice was never recorded. Known pins stay in place.

Running turns finish on their current machine. A single queued text follow-up or retry can move between turns from a personal workspace or the default Git checkout. Local attachments, active background work, pending interactions, and conversations over 1 MiB or 10,000 messages stay on the original machine. With local edits off, a Git checkout must be clean. The destination uses a temporary copy. Provider session files and credentials stay on the original machine.

## Where a chat starts

A new chat can move once before its first turn if the original machine is full, overloaded or incompatible. The overall limit applies. Omnyo checks resources, requirements, model and permissions. It prefers a matching system and architecture, then the same system, then spare capacity. If none qualifies, Omnyo waits and checks again.

Under **Project needs**, leave the field blank for automatic matching or enter comma-separated requirements. Use `macos`, `windows`, `linux`, `arm64`, `x64`, `xcode`, `ios-simulator`, `nvidia-gpu` or `tag:<name>`. With per-machine rules, a project can run across systems by default. Asking to run an iOS simulator requires a Mac with a usable runtime. Mentioning iOS alone doesn't restrict the destination.

Pick a machine explicitly to keep the chat there. Forks, child chats and chats tied to a machine’s checkout stay put. A moved Git chat gets a [temporary copy](../environment-temporary-copy/PLUGIN_OVERVIEW.md) even on a machine that already has the project. Later steps that need the original machine can run there with `omnyo temporary-copy run`.

## For agents and scripts

Use `omnyo machine list` to find the host IDs. Omit a value to inspect the setting.

```sh
omnyo concurrency-limit status [--json]
omnyo concurrency-limit global [unlimited|<limit>] [--json]
omnyo concurrency-limit host <host-id> [auto|<limit>] [--overflow on|off] [--tags a,b] [--json]
omnyo concurrency-limit overflow [on|off] [--json]
omnyo concurrency-limit origin <host-id> [on|off] [--destinations host-b,host-c] [--local-edits on|off] [--existing-chats off|automatic|include-older] [--json]
omnyo concurrency-limit needs <project-id> [<needs>|auto|any-os] [--json]
```

Changing an origin replaces legacy routing. `--destinations` replaces its list. Pass `--destinations ""` to clear it. A host can refuse all incoming chats with `--overflow off`.

Limits range from 0 to 10000. Use `omnyo thread start-on <thread-id>` to inspect available destinations for a waiting chat and add `--machine <machine>` to move it manually.

## Credits

Maintained and extended by Omnyo, based on the [concurrency-limit plugin in bb](https://github.com/get-bb/bb/tree/main/plugins/concurrency-limit). Thank you to Michael Yong and the bb contributors for the original work. The upstream code is [MIT licensed](https://github.com/get-bb/bb/blob/main/LICENSE), copyright (c) 2026 Michael Yong.
