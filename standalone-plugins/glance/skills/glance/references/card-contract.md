# Glance card contract, proof, and previews

## Card behavior and presentation

The conversation owns the full recap; the card answers three questions at a
glance and nothing more. The card does not replace the answer.

- **Goal:** the original request as a plain phrase, not the chat title copied
  verbatim and not the current step. Set it on the first card. Later cards that
  omit `goal` keep the previous one; send a new goal only when the owner changes
  the request.
- **Now:** where the chat's main request stands and its impact in the fewest
  plain words a CTO can scan, for example `Checkout works on iPhone again; no
lost orders`. Say what is true now and why it matters. Report side requests in
  facts, not this row. Never include commit SHAs, file paths, HTTP status codes,
  raw log lines, gates, check counts, timestamps, commands, event IDs or
  internal version strings unless the reader must act on that exact value.
- **Next:** who acts next and what they do, for example `The owner picks the
release scope` or `The agent runs the device check`. Omit it once the chat is
  done. Tidy shows **Ready to archive** when Omnyo recommends archiving. Agents
  cannot set readiness.
- **Blocker:** only for `blocked`. Name what cannot proceed and who or what
  unblocks it once; put the concrete action in `next` without restating the
  explanation.
- **Decisions:** use Omnyo native questions through `AskUserQuestion` or
  `omnyo question command`. Glance is status-only: never duplicate a prompt,
  options or answer controls in a card. Set `needs-you` while the native form
  awaits an answer, and use `next` to name who answers it.

The open card shows up to three `facts`, plus `deliverables` and `proof`. Keep
each claim short. Avoid repeating the main rows. Commands, run results and file
paths belong in `proof` and `deliverables`, never in the rows. Write each row so
it reads well on a phone: short, concrete, no jargon, one point per row. Never
join unrelated outcomes with `·` or `and`.

The side card, title-bar popover and expanded phone card show the full
headline. Put the most useful files first. The first two appear immediately.
Additional links, evidence and command output open on demand. Use `blocked` with
a blocker when the chat ends without the requested outcome. On phones, working
and done cards start minimized. A completed card can use `sidebarSummary` for
that line. Attention statuses open on each new revision.

The card marks itself **Chat moved on** when a later turn starts without
updating it. Update the card in the same turn so that the reader never sees an
out-of-date state.

`--chat CHAT_ID` selects an explicit chat; omission uses the invoking chat.
`omnyo glance show [CHAT_ID]`, `diff [CHAT_ID]` and `list` accept `--json`. `.`
means the invoking chat; outside a thread, name a chat.

## Card fields

| Field            | Contract                                                                                                                              |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `status`         | `working`, `needs-you`, `blocked`, `done`                                                                                             |
| `phase`          | `investigate`, `build`, `test`, `ship`, `done`                                                                                        |
| `goal`           | Optional 1–120 characters, aim for ≤ 80: the Goal row, the owner's original request                                                   |
| `headline`       | 1–160 characters, aim for ≤ 90: the Now row, where the main request stands                                                            |
| `sidebarSummary` | Optional, done only: 1–64 characters; the main request's single outcome, result first, ideally at most 55                             |
| `blocker`        | Only and always for `blocked`: 1–300 characters naming the blocker and its owner                                                      |
| `facts`          | 0–8 objects, aim for ≤ 3: label 1–60, value 1–120, tone `neutral`, `positive`, `warning`, `negative`, `info`, `muted`                 |
| `deliverables`   | 0–8 objects: title 1–120, href, optional meta 1–160 and explicit project-image preview                                                |
| `proof`          | 0–10 objects: claim 1–200, kind `reproduced`, `inspected`, `hypothesis`; optional command 1–300, positive integer eventSeq, ref 1–300 |
| `next`           | Optional 1–200 characters, aim for ≤ 80: the Next row, who acts next and what they do; omit once done                                 |

Arrays default to empty. Keep each text value on one line. `reproduced` always
requires `command`; use the exact command from this chat. When repeated runs
make a command ambiguous, supply the selected completed command's `eventSeq`.
Omnyo can record shell wrappers such as `/bin/zsh -lc`; use the explicit
sequence when the recorded wrapper differs from the command text. Inspect the
selected actual command. An event sequence alone cannot replace the command. If
the exact command exceeds 300 characters or spans lines, cite an inspected
result using `kind: "inspected"` and `ref`. Never truncate the command or invent
a shorter one.

Use HTTPS links or plain absolute or workspace-relative paths for
deliverables. Strip the `file://` prefix from a local path. Keep loopback HTTP
previews in Dev servers and link a saved file separately when available.

## Visual deliverables

After uploading a capture to project attachments, add a deliverable `preview`
with `kind: "project-image"`, `projectId`, project-relative `path`, `mimeType`
and `alt`. The main `href` still opens the deliverable. PNG, JPEG and WebP
previews are limited to 4 MB. Optional `visualRequestId` and `role: "before" |
"result"` pair actual captures. Never store image bytes or a browser host's local
file path. The Cards view shows at most two visual references per chat; images
load when visible. Image reads do not acknowledge unread cards or answer native
questions. Saving retains each preview for the card's owning thread until the
image's last owning thread is deleted. A retention failure keeps the previous
card intact.

## Honest status and proof

Use `needs-you` only for one real user answer or approval. Do not invent
approval needs for authorized work. Use `blocked` only for a concrete external
gate, and name who can unblock it. Use `done` only when the whole requested
outcome is delivered and required verification is complete. Only the user can
accept a narrower finish line. A partial trial, refusal, stopped run or
delegated handoff does not complete a larger request. Keep unmet outcomes
working or blocked by their actual required gate.

A reproduced entry links only to one exact normalized completed command in this
chat, or its explicit event sequence. The server matches command headers in the
latest 500 completed events through one compact lookup; ambiguous/missing
evidence remains **Not linked**. Read the actual linked command, status and exit
code. Linking execution does not prove the claim. Never claim success from a
failed run or from evidence for another product, device or surface. New linked
proofs retain at most 3,000 characters of already-redacted command output,
including truncation markers, within 50 revisions plus the seen baseline. Older
snapshots may lack excerpts; say so when the missing output matters.

Never include credentials, private raw history, provider environment values or
other people's private data in the card. Use useful artifact links and concise
facts. Preserve the existing user-facing evidence and proof boundaries.

Example status while a native question is pending:

```json
{
  "status": "needs-you",
  "phase": "ship",
  "goal": "Ship the new onboarding to testers",
  "headline": "The tested build is ready; it waits for your release choice",
  "facts": [{ "label": "Checks", "value": "Focused checks passed", "tone": "positive" }],
  "next": "The owner answers the release question below"
}
```

Example finished card:

```json
{
  "status": "done",
  "phase": "done",
  "goal": "Fix checkout on iPhone",
  "headline": "Checkout works on iPhone again; no orders were lost",
  "sidebarSummary": "iPhone checkout fixed; no lost orders"
}
```

The Next row shows **Ready to archive** only when the Tidy plugin is installed
and Omnyo's current work summary recommends archiving. Core combines a
source-bound completion assessment with current obligations. The assessment can
use an explicit agent report without prediction allowance. A done card or a
stopped turn does not set readiness.

`ask` is rejected on new card writes. Existing stored decision payloads are
read as status without changing their original revisions.

## Completed sidebar previews

For done cards, supply `sidebarSummary` through `glance_set` or the same CLI
JSON. It also replaces the headline on the minimized chat card and the Inbox
line. Write the single outcome of the chat's main request, ideally at most 55
characters, at most 64, result first. Leave out side requests handled in the
same chat. Never join unrelated outcomes with `·` or `and`. Skip “Implemented”,
“Successfully”, repeated chat titles, versions, IDs and prose about checks
unless they are the outcome. Good: `iPhone checkout fixed; no lost orders`,
`Sidebar rename works on desktop and mobile`. Bad: `Pricing page live · search
fixed on 2.4.1`, `1,293 native tests passed · draft updated`. Keep necessary
limits, such as `emulator`, when they change the claim. Older cards without
this field show a word-boundary headline excerpt of at most 64 characters with
an ellipsis when shortened. Other statuses keep their current preview and
attention prefixes.

Card loading uses a direct `card.read` RPC as the chat route opens. The composer
shares that read; history/cursor capture remains separate. `card.get` and CLI
show retain captured cursors. Cards are not marked seen until matching history arrives.
