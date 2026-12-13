# omnyo-plugin-memory

Omnyo's official plugin for durable, progressively disclosed agent memory.

Because this memory store works across providers, we recommend turning off
provider-native memory under Settings → Providers while using it. That avoids
duplicated or conflicting memories split between Codex, Claude Code, and Omnyo.

- plugin-private SQLite storage with append-only migrations;
- global and current-project memory scopes;
- an automatically injected, 3,900-character summary catalog through
  `api.agents.contributeInstructions`;
- ordinary agent access through the `omnyo memory` CLI;
- FTS5 search followed by full-record reads;
- explicit provenance, tags, kinds, importance, pinning, and version history;
- optimistic update/forget operations and soft deletion;
- basic prompt-injection and secret-pattern rejection;
- a bundled `memory` skill that teaches agents retrieval and write policy,
- a Settings → Memory table for reviewing, editing, and deleting every stored
  global or project memory.

## Install

Install Memory from the Omnyo Official catalog:

```bash
omnyo plugin install memory
omnyo plugin list
```

## Try it

```bash
omnyo memory add \
  --scope project \
  --name turbo-validation \
  --summary "Use Turbo for builds and typechecks" \
  --details "Run pnpm exec turbo run typecheck --filter=@omnyo/<pkg>." \
  --kind procedure \
  --tag build \
  --tag testing \
  --importance 80 \
  --reason "Durable repository validation convention" \
  --json

omnyo memory search "Turbo typecheck" --scope all --json
omnyo memory get <id> --scope all --json
```

Project writes take the invoking CLI's Omnyo project context. Global writes must
explicitly pass `--scope global`. Core caches the instruction catalog per
thread. A running session may still have the old summary after a change.
Use a fresh CLI lookup for current global or project records.

## Private bot knowledge

On a coordinator with private assignment support, open **Settings → Memory →
Bot knowledge**, then select the bot and project. A verified interactive owner
can save or correct a fact, review pending proposals and inspect History.
Review keeps one private draft per owner and assignment for up to 14 days.
Continue it after a reload or discard it. It stays out of lookup and search.
The review compares the original, current and proposed values. Undo appends a
revision. It withdraws unsupported summaries and preserves independent edits.
Reject blocks the same observation. Forget blocks recall and keeps restricted
undo history. It leaves source chats and completed actions intact.

The same SQLite database holds a separate index and history for each private
assignment and audience. The CLI and ordinary catalog never include those rows.
Each private Ask starts a fresh session. Ask “Recall the build preference” to
request relevant facts. A live status question adds no prior knowledge. Open
**What reached this turn?** on a completed question to inspect what was provided.
**Wrong for this task** flags the match and keeps the fact.

Review **Save automatically** before saving a new personal bot. For existing
assignments, enable it in Knowledge to learn from verified private checks.
Remember and recall have independent switches. Protected tool calls require a
live, authorized turn and share its allowance. Private Ask keeps tools disabled.
A missing assignment resolver, unsupported plugin or unverified caller cannot
read or save bot knowledge.
Installing Memory alone grants no access and starts no automatic learning.

The default logical allowance is 32 MiB per assignment. Memory warns at 80%,
keeps the final 10% for corrections and restrictions, and sets aside undo space
when it accepts a change. The displayed SQLite footprint covers the whole plugin.
A pin cannot keep an expired or inaccessible fact in search.

## Limitations

- CLI calls require loopback access to the local server. Claude's macOS
  workspace sandbox permits this; Linux and other provider sandboxes may
  still block it.
- Retrieval is FTS5 keyword search in this first version; embeddings and
  background reflection are deliberately deferred.
- The safety scanner is a guardrail, not a substitute for avoiding sensitive
  memory content.

## Develop

```bash
pnpm exec turbo run test typecheck --filter=omnyo-plugin-memory
omnyo plugin dev ./plugins/memory
```
