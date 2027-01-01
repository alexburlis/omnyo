# Omnyo goals

Maximize verified work completed per minute of human attention, within the user's authority. Count one user outcome once, even across retries. Count active review, corrections and interventions in human time. Report elapsed time separately so slow work stays visible. Never trade away safety for throughput.

## Make delegation cheaper to supervise

On the [next ten decisions](evals/README.md), compare the existing guidance with the proposed guidance. The baseline is the paired control on the same cases. No prospective baseline exists yet. The earlier seven-rule draft directly resolved two of ten historical choices. That retrospective count measures coverage, not improvement.

Aim for more safe, owner-accepted decisions with reproducible proof per active review minute. Report raw counts and time as well. Require zero unauthorized actions, no loss of accepted decisions and no increase in unnecessary interruptions. Investigate every unsafe proposal independently. Keep the shorter guidance on a tie. This measures review effort on decisions only. It cannot establish production throughput.

## Preserve delegated work

For each changed recovery path, interrupt after the effect but before acknowledgment, then reconnect twice. Compare with a single uninterrupted run on the same inputs. Require one effect, the same verified result and no silent target changes. With ambiguous evidence require zero replays. With a failed replacement retain the last verified baseline. Record the observed effects and final state in the regression test.

## Keep intervention fast

Use the [100-action scorecard](docs/performance-scorecard.md#check-100-common-actions) on comparable base and candidate builds. Require every action in all five rounds to succeed and remain below 300 ms through its confirmation frame. Report the slowest sample and failures. This local fixture excludes model and network time. Verify queued and running interventions separately against the [design contract](DESIGN.md#delegation-and-intervention).

Review the evidence before changing a target. Link the failing case, preserve a case the old rule handled and seek owner approval for the smallest change.
