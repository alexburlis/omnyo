---
name: glance
description: Update or inspect the Glance live card for an Omnyo chat, which answers the chat's goal, where it stands and what is next, with visible deliverables and execution-linked proof.
---

# Glance

## Inspect first

- `glance_show` or `omnyo glance show [CHAT_ID] --json` (`.` = invoking chat) to
  inspect the current card before updating.
- `omnyo glance servers [chat] --json` for active managed previews and the most
  recently observed inactive server.
- `omnyo glance diff [CHAT_ID] --json` and `omnyo glance list --json` for
  diffs and overview.

## When and how to update

When manual card updates are enabled, call `glance_set` **before** writing your
final reply text (never in the same message as or after it) on each substantive
turn. When automatic post-turn Glance updates are active via Composer
Predictions, Omnyo updates the card automatically after each completed turn. Make
no additional model or provider call.

If a running session lacks `glance_set`, use one line of JSON (≤ 16 KiB) in a
quoted heredoc:

```sh
omnyo glance set --card-stdin <<'JSON'
{"status":"working","phase":"test","goal":"Fix checkout on iPhone","headline":"Fix is in; the focused checks are running","next":"The agent reads the check results"}
JSON
```

## The three rows

| Row  | Field      | Answers                               | Length     | Example                                         |
| ---- | ---------- | ------------------------------------- | ---------- | ----------------------------------------------- |
| Goal | `goal`     | What did the owner ask this chat for? | ≤ 80 chars | `Redesign the Glance card around goal and next` |
| Now  | `headline` | Where does that request stand?        | ≤ 90 chars | `New card is live; old chats keep working`      |
| Next | `next`     | Who acts next, and what do they do?   | ≤ 80 chars | `The owner picks the release scope`             |

- **Goal:** set on the first card; omit on later cards unless the owner changes
  the request.
- **Now:** plain CTO-scannable outcome and impact; no SHAs, file paths, HTTP
  codes, logs, gates, check counts, timestamps, commands, or event IDs unless
  the reader must act on that value.
- **Next:** omit once done. **Ready to archive** is set by Omnyo/Tidy only.
- **Blocker:** only and always for `blocked` (what cannot proceed and who
  unblocks it).
- **Decisions:** use native questions (`AskUserQuestion` /
  `omnyo question command`), never inside the card (`ask` is rejected). Set
  `needs-you` while awaiting an answer.
- Put commands, run results, and file paths in `proof` and `deliverables` — never
  in the rows. Never put credentials or private data in the card.

## Read the relevant reference

- **Full field contract, proof linking rules, visual deliverable previews,
  honest status examples, `sidebarSummary`, and card loading:** read
  [references/card-contract.md](references/card-contract.md).
- **Managed dev servers (`omnyo glance servers`, `omnyo preview register` /
  `restart`, `--remember`):** read [references/dev-servers.md](references/dev-servers.md).
