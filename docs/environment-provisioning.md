# Environment and thread startup ownership

An environment row exists before its provider creates the workspace. Its `status` moves from `creating` through `provisioning` (daemon attachment and setup) to `ready`, or to `error`. `environment-engine.ts` owns that walk, cancellation, cleanup, and retirement, using one operation registry. The periodic sweep resumes the same walk after a restart.

Placement validates the selected provider, reserves the environment, and asks the engine to advance it. It no longer turns provider output into another placement intent or creates a second environment after the provider returns. A provider that returns an existing project checkout preserves that checkout's identity and retires the unused reservation.

Creation adds five fields to `environments`:

- `ownerThreadId` identifies the thread preparing the row before attachment. The engine sets `threads.environmentId` and clears the owner in one transaction. Cancellation before attachment and exclusive checkout admission exercise this ownership.
- `attempt` identifies a create attempt. An explicit retry with the same provider cleans the previous attempt and reuses the row with an incremented attempt. Tests cover restart with the same path key, explicit retry on the same row, and rejecting writes from an older attempt.
- `claimPath` reserves a path before the provider mutates it. Concurrent checkout tests prove that another thread cannot claim it and that failed cleanup retains the claim until removal succeeds.
- `statusMessage` holds current progress or the terminal creation error.
- `pendingLog` buffers provider output until it is appended to the thread transcript.

There is no parallel provisioning phase, attached flag, rejected-path flag, transient-failure counter, or automatic create retry ladder. A rejected foreign path records an error and completed teardown without handing that path to removal. Creation failures are terminal. Cleanup failures still use the existing teardown status, attempt, message, and retry deadline. Setup failure can be retried on the same environment without recreating its workspace.

Cancellation waits for the active create to settle before removing its resources. After attachment, the engine cancels daemon setup. Shared environments remain until their last live thread leaves; retirement uses the provider's existing grace period. Provider ownership checks continue to protect cleanup, and pending cleanup survives provider unavailability and server restart.

## Returning to the original machine

If automatic placement fails before an agent accepts the input, the coordinator restores the original destination and saves one retry at the front of the queue. The same transaction records the retry ID and the failed workspace’s identity in the existing placement metadata. A return before reservation has no workspace dependency.

The environment engine owns cleanup. Discovery registers due work with the existing operation registry and cleanup queue. Each host can make progress independently within the global limit. A cancellation waits for the captured attempt, and a late result cannot complete a different attempt. A stalled operation keeps its slot until it settles.

The queue and the composer read the same dependency. Until cleanup settles, the returned message keeps its place without taking a start slot. The composer shows the machine, any scheduled retry time and when cleanup needs attention. Elapsed time can change the notice. It cannot authorize removal or another start. Settlement wakes normal admission, including capacity and scheduling checks.

Changing providers requires a destroyed, removed preparation with no warning, outstanding claim, resource, retirement deadline or attachment. Reservation releases its owner and inserts a fresh row in one transaction. The old row retains its provider identity. A replacement plugin cannot claim an existing provider’s reservation.

## Startup context

The thread owns its startup request in `threads.startup_context`:

- `pending` stores the environment intent and fork facts while the first message remains queued.
- `provisioning` stores the resolved request, execution options, provisioning ID, and transcript references. Admission writes it and the request events in the transaction that consumes the first queued message.
- `dispatched` records that agent start was handed to the transport. Recovery does not automatically resend an uncertain agent start; existing interruption and explicit retry behavior applies.

The provisioning stage is derived from thread and environment rows. Stage constructors, predicates, produced-workspace projections, and provider-stage bookkeeping are removed. Runtime state contains scheduling handles and the engine's active operations. Conditional writes prevent an older startup from overwriting a newer or dispatched startup. Successful startup clears the context.

The existing environment routes, SDK, and CLI expose reservations with `status: creating`. The environment provider SDK's failed-create result is now `{ status: "failed", message }`; failures are terminal. The Plugin Guide documents this contract. Daemon commands and results are unchanged; `creating` is server-owned and is not sent in daemon command payloads.

Migration `0116_majestic_swordsman.sql` transfers unfinished allocations from `environment_launches` into environment rows and moves their startup requests onto threads, then drops `environment_launches`. Existing attached resources remain authoritative. Pending starts retain their queued messages. The schema snapshot is generated by Drizzle.
