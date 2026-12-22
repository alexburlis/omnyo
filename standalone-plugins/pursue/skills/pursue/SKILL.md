---
name: pursue
description: "Use a native Codex or Claude Code goal, run a saved plan or schedule an Omnyo check for external state."
---

# Goals

Check `omnyo pursue status` first. Reuse an existing goal. For a new goal
in Codex use `get_goal` and `create_goal`. In Claude Code use `ProposeGoal`
when available. Report unavailable native support. Never substitute a
separate judge or loop. Only claim activation after provider confirmation.

Use the chat provider’s native goal to work toward a checkable result. In a
Codex or Claude Code chat, send `/goal All date parser tests pass` or
`Create a goal: All date parser tests pass` as a standalone message.
Use `/goal` for current state and `/goal clear` to remove it. Codex also
accepts `/goal pause` and `/goal resume`.

The composer shows the objective, provider, reported state and current chat
activity when available. Open the row for Codex time and tokens or Claude
Code’s iteration count and last reason. A clear removes the row. Codex
completion also hides it. Claude Code runs its own evaluator. Omnyo creates
no judge or continuation for new chat goals.

The CLI sends the same native command. A sent request can still be queued
or rejected. Use status to see the last state reported to Omnyo.

```sh
omnyo pursue goal "All date parser tests pass"
omnyo pursue status --json
omnyo pursue goal clear
```

Providers without an integration return an error. Native goals have no
Pursue check budget. Passing `--max` rejects the request. The list command
covers plugin-managed goals and loops. Saved plans and previously stored
Pursue goals retain their judge, limits and recovery behavior. Clear or
dismiss an existing Pursue goal before starting a native one.

## Loops

```
omnyo pursue loop 10m check whether the deploy finished    # first check in 10m; 30s minimum
omnyo pursue loop 1h ... --max 24                          # stop after 24 checks
omnyo pursue loop stop
```

A loop creates a check wait on this thread. Omnyo wakes you with the prompt.
The message starts with the wait’s marker and ID.

- **Nothing changed:** run `omnyo wait rearm <id>` and stop. The turn stays
  silent, and Omnyo checks again after twice the interval, up to a day.
- **Something changed:** report it and do not rearm. The report becomes the
  owner's Inbox card, and pursue opens the next check at the original interval.

It survives a thread restart and shows up in `omnyo pursue list`. Prefer it over
an in-session scheduler for anything that matters — an in-session job is
invisible to Omnyo and dies silently when the thread restarts. A deadline, a
cancel or archiving the chat ends the loop. Run `omnyo pursue loop stop` as soon
as the loop's work is done.

Use a loop for external state Omnyo cannot notify you about (a CI run, a deploy, a
remote queue). Do not use one to poll work the harness already reports back.

## Seeing what is running

```
omnyo pursue status          # this thread
omnyo pursue list [--json]   # saved-plan goals, earlier Pursue goals and loops
```

## Execute saved plans

On a Schema 2 draft, **Prepare for execution** asks the source chat to update only the plan. It checks the selected revision and workspace, preserves approval limits and asks for concrete steps and acceptance checks. If a decision is missing, the plan stays a draft. After the chat finishes, review the updated file before choosing **Execute**. Preparation never starts an implementation run.

With Inline UI enabled, saved plan cards ask Goals to evaluate linked content and existing ownership. **Execute** and the machine and model pickers appear only for implementation-ready plans with nonempty work, acceptance checks, and concrete steps or unchecked progress. Checked-off progress with no remaining work, drafts, legacy plans awaiting migration, ordinary documents, reports, and completed plans cannot start a new run. A complete state with unchecked progress is a visible conflict, not completion. **Completed**, **No remaining steps**, **In progress**, **Running**, **Blocked**, and **Stopped** distinguish document state from live execution. Existing runs retain **Open run**; uncertain starts retain **Check run**. A missing run record never establishes that manual work stopped. An executing document without linked ownership stays **In progress** and cannot start another run. While a run is running, waiting, blocked or starting, a bar directly above the source chat's composer shows its status and title; one click opens the executing chat. Idle, archived and deleted runs leave the bar.

The laptop icon defaults to the source chat’s machine and workspace. Choose another connected machine to use its model catalog and registered project checkout, or its personal workspace for a personal chat. The plan stays on the source machine. Keep it online so the run can read the original and update progress. Changing machines does not start a second run for the same file.

The default uses the source conversation’s provider and model, with Ultra when supported or its highest supported ordinary reasoning level. It uses standard speed. Set a fixed provider, model, reasoning level and optional service tier under Settings → Goals → Plan execution defaults. Settings changes apply to subsequent card loads; the card’s picker can override one run.

```sh
omnyo pursue plan inspect docs/plans/repair.md --json
omnyo pursue plan execute docs/plans/repair.md --json
omnyo pursue plan execute docs/plans/repair.md --selection '{"providerId":"codex","model":"verified-model-id","reasoningLevel":"ultra","serviceTier":"default"}' --json
omnyo pursue plan defaults --json
omnyo pursue plan defaults '{"kind":"current-chat-ultra"}' --json
omnyo pursue plan defaults '{"kind":"fixed","selection":{"providerId":"codex","model":"verified-model-id","reasoningLevel":"high"}}' --json
```

Resolve actual model IDs through `omnyo provider models` before supplying an explicit selection. The card uses `pursue_plan_preview`, `pursue_plan_prepare` and `pursue_plan_execute`. `pursue_plan_defaults` and `pursue_plan_save_defaults` share the settings contract.

Only linked UTF-8 Markdown plans up to 256 KiB qualify. Content identifies Schema 2 plans or legacy ExecPlan sections; a filename alone, template, fenced example or ordinary Markdown document does not qualify. Legacy plans require migration before execution. Metadata state alone cannot make a document actionable. Progress checkboxes, executable sections and acceptance checks govern remaining work; prose keywords do not. Relative paths use the source workspace and machine. Execute rereads the file and checks its selected hash and workspace. Changed files require refreshing the card. Execute returns as soon as the run's chat exists; the run's goal is set up in the background and completed by its first idle check if needed.

Repeated clicks across chats and later progress edits share the existing run for that file on the same host. Different files and checkouts remain independent. Windows drive and UNC aliases normalize separators and case; POSIX path case is preserved. Existing source-chat records are reconciled by exact file identity; conflicting owners block new launches. Stopped or blocked runs remain accessible and are never silently replaced. The hash checks the first selected revision; progress edits do not create a new execution. **Open run** returns to it. **Check run** reconciles an uncertain start through exact plugin metadata; it never blindly starts a duplicate. An unavailable provider or model remains an error, without substituting another provider.

The Execute action starts implementation. It does not approve new spend, accounts, purchases or publication. The run follows current instructions and explicit authority. If only the user can unblock it, clear the execution goal and report the exact gate before stopping.
