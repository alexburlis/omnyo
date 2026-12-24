# Plans and waits

Use **Execute** on a saved plan to start one chat. Its status follows that chat.
Omnyo waits schedule recurring checks. Use `omnyo runs loop 10m Check the build` to start one.
Use `omnyo runs status` to inspect it and `omnyo runs loop stop` to stop it.

## Upgrades

The internal plugin ID remains `pursue` so existing plan owners, permissions,
waits and settings stay linked. The plugin contributes no skill or instructions.
It never evaluates goals, starts review chats or sends automatic follow-ups.
On upgrade, active legacy checks stop without interrupting their chats.
Use `omnyo runs history --json` to inspect preserved objectives and verdicts.
A provider goal starts only through the provider's own tools or commands.

## Saved plan execution

On a Schema 2 draft, **Prepare for execution** asks the source chat to update only the plan. It checks the selected revision and workspace, preserves approval limits and asks for concrete steps and acceptance checks. If a decision is missing, the plan stays a draft. After the chat finishes, review the updated file before choosing **Execute**. Preparation never starts an implementation run.

With Inline UI enabled, saved plan cards evaluate linked content and existing ownership. **Execute** and the machine and model pickers appear only for implementation-ready plans with nonempty work, acceptance checks, and concrete steps or unchecked progress. Checked-off progress with no remaining work, drafts, legacy plans awaiting migration, ordinary documents, reports, and completed plans cannot start a new run. A complete state with unchecked progress is a visible conflict, not completion. **Completed**, **No remaining steps**, **In progress**, **Running**, **Blocked**, and **Stopped** distinguish document state from live execution. Existing runs retain **Open run**; uncertain starts retain **Check run**. A missing run record never establishes that manual work stopped. An executing document without linked ownership stays **In progress** and cannot start another run. While a run is running, waiting, blocked or starting, a bar directly above the source chat's composer shows its status and title; one click opens the executing chat. Idle, archived and deleted runs leave the bar.

The laptop icon defaults to the source chat’s machine and workspace. Choose another connected machine to use its model catalog and registered project checkout, or its personal workspace for a personal chat. The plan stays on the source machine. Keep it online so the run can read the original and update progress. Changing machines does not start a second run for the same file.

Execute returns as soon as the run's chat exists.

Settings → Plans and waits → Plan execution defaults chooses either the source chat’s model with supported Ultra reasoning at standard speed, or a fixed provider/model/reasoning/tier selection. The card can override the selection for one run. Missing catalogs and unsupported selections fail visibly.

Use `omnyo runs plan inspect <path> --json`, `omnyo runs plan execute <path> [--selection JSON] --json`, and `omnyo runs plan defaults [JSON] --json` for the same operations. Typed RPC contracts are in `plan-contract.ts`; `sdk.plugins.callRpc` exposes them to other plugins.

One plan file on one host has one recorded execution across source chats, workspace aliases and content edits. Different files and checkouts remain independent. Windows drive and UNC aliases normalize separators and case; POSIX path case is preserved. Existing records made with source-chat keys are reconciled without replacing their owner; conflicting historical owners block a new launch. Progress edits retain that run; the selected hash protects the first start. New executions are refused when the saved plan is complete, including through CLI or RPC and after a stale preview; existing runs are still reconciled. Retries reconcile existing metadata instead of replaying an ambiguous spawn. Execution preserves the source permissions and all plan approval/spending gates. Completing a planning document alone does not satisfy an implementation run.
