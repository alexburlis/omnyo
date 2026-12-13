Give your agents a memory that survives across threads, projects, and providers. Ask an agent to remember a useful fact or look up a previous decision.

## What you get

- Global memories for user preferences and cross-project habits.
- Project memories for commands, conventions, decisions, and verified quirks.
- A summary catalog of up to 3,900 characters. Omnyo caches it per thread. Search for current values after edits.
- A table in the plugin settings where you review, edit, and delete global and project memories.
- Kinds, tags, importance, pinning, provenance, and version history for each record.

## How it works

The agent uses the `omnyo memory` CLI. `omnyo memory search` finds summaries with keyword search. `omnyo memory get` reads one complete record. `omnyo memory add`, `omnyo memory update`, and `omnyo memory forget` change the store with version checks. `omnyo memory catalog` and `omnyo memory history` list summaries and past versions.

Project writes use the project of the current thread. Global writes must pass `--scope global`. The bundled `memory` skill teaches the agent when to search and what to save. The plugin rejects text that looks like a secret or a prompt injection.

## Private bot knowledge

When your coordinator supports private assignments, open **Bot knowledge** in
Memory settings. Choose a bot and project to see current facts and the history
of each edit. Review dependent changes before you revert. Forget removes a fact
from recall and keeps restricted history for undo. Earlier chats remain intact.

The CLI and shared catalog exclude private knowledge. A protected bot can look
up only current facts for its assignment and audience while it has access to
the supporting evidence. Installing Memory grants no project access.

## Requirements

Disable provider-native memory in Settings under Providers to avoid duplicate or conflicting stores. The CLI connects to the local Omnyo server. Some provider sandboxes ask for approval before they allow that connection.
