---
name: concurrency-limit
description: "Inspect or change global and per-host limits on concurrently running Omnyo threads and overflow of new chats, follow-ups and retries."
---

# Concurrency limits

Use `omnyo concurrency-limit status --json` to inspect current limits, each
machine's detected system and tools, and overflow.

```sh
omnyo concurrency-limit status [--json]
omnyo concurrency-limit global [unlimited|<limit>] [--json]
omnyo concurrency-limit host <host-id> [auto|<limit>] [--overflow on|off] [--tags a,b] [--json]
omnyo concurrency-limit overflow [on|off] [--json]
omnyo concurrency-limit origin <host-id> [on|off] [--destinations host-b,host-c] [--local-edits on|off] [--existing-chats off|automatic|include-older] [--json]
omnyo concurrency-limit needs <project-id> [<needs>|auto|any-os] [--json]
omnyo concurrency-limit locality <project-id> [on|off] [--json]
```

Automatic host limits allow one thread per available processor. Standalone
compaction in an existing chat can start at capacity. A thread that
Omnyo is compacting automatically before its prompt cache expires does not count
against a limit. Resolve the host with `omnyo machine list` before changing a
host limit. Omit the value to inspect it.
Change limits only for the requested scope and verify the resulting status.

Before changing overflow, inspect the saved origins. When absent, legacy
rules apply. The first origin change disables all implicit routes. Configure
only requested origins and destinations. `--destinations` replaces the entire
list and `--destinations ""` clears it. An enabled origin sends new chats only
to selected, eligible hosts. Global overflow must be on and the destination
must accept incoming chats. Disable an origin or global overflow to pause
without losing selections.

Existing chats default to off. With permission to share visible conversation
text with the selected destinations, use automatic for recorded unpinned chats
or include-older to also allow unknown historical machine choices. Running
turns stay in place. A single waiting text follow-up or retry can continue in
a fresh agent session under the same chat ID. Keep local edit consent separate.

Git starts use a temporary copy of the base commit. Enable `--local-edits on`
only with permission to send staged and unstaged changes, deletions and
eligible untracked files to every selected destination. This also applies
when adding a destination to an existing rule.

Per-machine routing prefers the original machine until it fills up or comes
under sustained load. Omnyo checks available capacity and required tools and
prefers the same system and architecture. Needs are comma-separated from
`macos`, `windows`, `linux`, `arm64`, `x64`, `xcode`, `ios-simulator`,
`nvidia-gpu` and `tag:<name>`. Use `auto` to clear explicit requirements.
Legacy routing still applies source and first-message filters.

Locality is an opt-in preference for registered project sources among
eligible destinations. Verify the actual checkout, commit, inputs and tools.
It neither grants access nor changes project needs. Git copies remain isolated.
Choose the actual Git-root project for an automatic committed-file copy.

For a default project folder outside Git, automatic overflow starts the
agent on the receiver without transferring files. Use the supplied
`omnyo run --no-request-access` command for steps on the original machine,
or work in a verified local checkout.

Pinned chats, forks, child chats and custom checkouts stay on their machine. Use `omnyo thread start-on <thread-id>` to inspect targets
and reasons. Add `--machine <machine>` for a requested manual move. For a temporary Git copy, use
`omnyo temporary-copy run` for authorized steps on the original machine.
