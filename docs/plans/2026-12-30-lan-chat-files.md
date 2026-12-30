# LAN transfers and portable chat files

Implementation proposal · 30 December 2026 · Desktop first · No deployment in this change

## What the user can count on

Drop a 4 GiB recording from Mac A into a chat executing on Mac B. Omnyo shows the destination, progress and connection. Press Send once. The agent gets a readable file on B only after verification. Later, move that chat to C. Omnyo shows the missing bytes, prepares them on C and checks the move is still valid. The agent gets C's file reference. A can be asleep, the original recording can be gone and B's working copy can be different. The file that follows is the **original attachment snapshot**. Edits and agent outputs follow only when explicitly attached as new versions.

For v1 one machine is the coordinator H. A, B or C can be H. If A is H, ingest locally and send to B over LAN. If C is H, prepare a verified working copy locally. If B is H, A uploads once to B, which later serves C. If all three are workers, use A → H → B and later H → C. Each network leg independently prefers LAN for enrolled machines. Controller-only desktops on A (no local enrolled daemon) stream through the authenticated desktop main process over the active server session. Direct LAN legs stay off the public relay, while H sees and stores the file and opting into **Use relay** sends remaining ranges through Omnyo Connect. Show both legs when relevant. Opening a chat window on C does not move execution or copy files to C.

**Decision proposed for v1.** Keep one durable, project-scoped snapshot at H for every managed chat file. Keep verified execution copies as disposable caches. This costs storage and sometimes a second LAN hop. It avoids keeping laptops awake, peer discovery among workers, a global blob index and multi-source repair. No promise of availability with H offline. A successful move does not require the source laptop for the file, but existing workspace and move eligibility checks can still require it.

- Portable by default for cross-Mac desktop drops to a known chat. Keep ordinary project uploads working. Local absolute paths stay local by default. Offer **Make portable** for an explicitly selected local file with destination, bytes and storage explained. A path in history never authorizes reading it.
- Track managed files in the active conversation since the last explicit context clear, plus eligible queued inputs. Automatic compaction alone does not detach them. Carry historical references as a bounded attachment list, without re-sending old prompts, image pixels or instructions. Show unavailable legacy references separately. Never silently omit a required file.
- A manual move that cannot prepare its files stays on the current host with Retry or Cancel. An automatic move skips the unsuitable target without consuming the request. Reuse an existing eligible route only. No new permission to move active, pinned, restricted or shared work.
- Explicit file copy outside chat has its own destination and lifecycle. No automatic chat attachment, durable archive, directory sync, folder traversal or arbitrary machine file access. No VPN, public listener for the main API, account changes, new provider spend, WebRTC, new relay service or third-party storage.

### First-release decisions at a glance

| User action                                                             | Outcome                                                                                    |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Open B's chat on C                                                      | Read the conversation. C gets no execution copy.                                           |
| Move an eligible chat to C with a text follow-up                        | Transfer missing active snapshots, verify, then run on C.                                  |
| Drop a file on the same Mac that executes the chat                      | Use the existing local path. Choose Make portable to preserve a snapshot for a later move. |
| Move a waiting first message with a required machine path               | Keep it on its host until the owner converts or removes the dependency.                    |
| Move an existing chat whose queued follow-up itself contains a new file | Preserve the draft. The user can move with a text follow-up and attach on C.               |
| Change a working copy on B                                              | Original stays portable. Attach the edited revision to preserve it.                        |
| Move after clearing context                                             | Keep earlier history subject to retention. Do not send its files into the new context.     |

## Baseline and integration map

Inspected against origin/main at `5ee2998ff5`. These are current boundaries, not promises of released functionality.

| Code                                                                                                                                                                                                        | Current behavior                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Implementation consequence                                                                                                                                                                                                                                 |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/app/src/components/promptbox/PromptBoxInternal.tsx`, `useAttachmentHistory.ts`, `apps/desktop/src/preload.ts`, `desktop-native-files.ts`                                                              | Native drop classifies up to 64 files/directories per IPC call via main-process `stat`. Same known host (`localHostId === targetHostId`) can use a native path. Controller-only desktops have `localHostId === null`. Other files use uploads.                                                                                                                                                                                                                                                                                               | Branch at attachment selection. Preserve order, aliases, preview, undo, paste and local fast path. Mint opaque main-process selection handles for reads. Directory text is never a request to copy a tree.                                                 |
| `usePendingAttachmentUploads.ts`, `useComposerAttachmentUploads.ts`, `packages/sdk/src/areas/projects.ts`                                                                                                   | Queue supports wait, cancel, retry, restore and refresh-blocking. SDK builds multipart bodies and rejects empty or > 35 MiB files.                                                                                                                                                                                                                                                                                                                                                                                                           | Use a separate streaming operation before SDK buffering. Progress must cover both hops without letting paused transfers block app refresh forever.                                                                                                         |
| `apps/server/src/services/projects/attachments.ts`, `attachment-maintenance.ts`, `packages/db/src/data/project-attachments.ts`, `shared-thread-attachments.ts`, `packages/domain/src/project-attachment.ts` | Relative paths live in `<dataDir>/attachments/<projectId>`, pruned after 7-day grace once backfill completes. Cross-project copy buffers into RAM. `listSharedThreadAttachments` serves non-cleared project attachments to team thread viewers.                                                                                                                                                                                                                                                                                              | Keep managed snapshots in a separate root so legacy backfill/prune and `listSharedThreadAttachments` cannot adopt or expose them. Enforce `ownerUserId` even in `PERSONAL_PROJECT_ID`. Never RAM-buffer cross-project copies.                              |
| `apps/host-daemon/src/command-handlers/prompt-attachments.ts`, `server-client.ts`, `runtime-manager.ts`, `shared-agent-execution.ts`, `thread-storage-orphans.ts`                                           | Prompt staging fetches relative uploads into memory under 35 MiB into `<threadStorageRootPath>/<threadId>/Attachments/`. Owner runs get write access to `threadStorageRootPath`. Shared runs fork it to `sandbox.sandbox.homePath`. Orphan sweep deletes unknown thread-ID dirs under `thread-storage/`.                                                                                                                                                                                                                                     | Add file-backed streaming materialization. Isolate H's canonical snapshots outside agent-writable `threadStorageRootPath`, keep pre-thread staging outside `thread-storage/` (same filesystem), and respect shared-run sandbox storage.                    |
| `packages/host-daemon-contract/src/commands.ts`, `apps/server/src/services/hosts/daemon-file-stream.ts`                                                                                                     | Reads support revision-checked 256 KiB chunks and HTTP ranges. The daemon write handler (`file-write.ts`) buffers and limits writes to 25 MiB.                                                                                                                                                                                                                                                                                                                                                                                               | Reuse read guards and revision semantics. Keep editor write limits. Stream binary data independently of the command socket.                                                                                                                                |
| `packages/process-utils/src/file-transfer/`                                                                                                                                                                 | Verified writer checks a stream and removes partials on error. Replacement can read the entire existing file.                                                                                                                                                                                                                                                                                                                                                                                                                                | Reuse checks and safe publication where applicable. A resumable writer must retain acknowledged prefixes and never buffer the old file.                                                                                                                    |
| `thread-start-move.ts`, `automatic-overflow.ts`, `existing-overflow.ts`, `dispatch-attempt.ts`, `thread-provisioning-environment.ts`, `thread-lifecycle.ts`, `routes/threads/actions.ts`                    | Waiting starts reject machine-local attachments. Existing moves (even manual) require an explicit `concurrency-limit` overflow route (`existingChats !== "off"`) and one waiting text-only follow-up. `offerExistingMove` uses an in-memory 30 s WeakMap popped eagerly by `takeExistingMove`. `commitMove` holds `withEvaluationLock`. `failThreadProvisioning` can revert `environmentId` on pre-invocation failure. `dispatchThreadStartFromRequest` rechecks `historyTransfer`. `actions.ts` forwards `payload.initiator` from the body. | Do not broaden automatic eligibility. Never hold `withEvaluationLock` over I/O. Harden `start-machine` caller identity. Replace eager-pop/30 s proposal hazards so waits cannot fall back to B. Revalidate placements in `dispatchThreadStartFromRequest`. |
| `plugins/provider-codex/src/session-params.ts`, `plugins/provider-claude-code/src/bridge/bridge.ts`, `packages/provider-bridge-acp-next/src/bridge/bridge.ts`                                               | Codex and Claude emit textual path references for `localFile`. ACP-next emits `resource_link` for `localFile` but reads `localImage` into memory and base64-encodes it inline.                                                                                                                                                                                                                                                                                                                                                               | A file copy need not enlarge model history by the file size. Normalize oversized images to `localFile`/managed-file references across all providers so no bridge base64-buffers them.                                                                      |

## 1. Route and trust

1. Extend the hosted session handshake in `apps/server/src/internal/session.ts` and the daemon contract with optional, independently negotiated LAN, resumable transfer and portable-reference versions. Support mixed versions by omission. Never advertise the restricted LAN listener in existing `MACHINE_DIRECT_ORIGIN` headers or main-server `/health` (older daemons send WebSockets and all `/internal/*` RPCs there). Never infer support from runtime version alone. Keep manual HTTPS configuration precedence, existing Connect handoff holds/retirement/revocation semantics, and refuse/invalidate routes during `serverMove` or host removal/suspension.
2. Run a separate HTTPS listener at H, limited to selected LAN interfaces while enabled. Keep the main server on its default loopback binding (do not widen `OMNYO_SERVER_BIND_HOST` or expose the main API on LAN). Allow only the dedicated LAN probe, scoped transfer operations, `isSharedRunProviderRequest` pairs, and (for non-shared-run pool requests only) `POST /api/v1/plugins/account-pool/http/v1/responses/history` so `machine-auth-proxy.ts` history patches work. No catch-all reverse proxy, arbitrary URL fetching, redirects, file paths in URLs, public app API or unauthenticated WebSocket upgrades.
3. Send candidates over the authenticated enrollment session, including host and coordinator identity, session generation, expiry, destination address, port and coordinator-owned TLS CA/SPKI/certificate identity persisted in H's data dir. Bind the offer to the trusted enrollment, with a challenge and single-use receipt. Authenticate the coordinator key independently of the candidate address, and pin TLS identity on every subsequent transfer/provider connection via a scoped `https.Agent`/`checkServerIdentity` (so dynamic LAN IPs and roaming/DHCP swaps fail the TLS handshake before any credential or body leaves). Trust only enrollment-bound identity material, never first contact with a LAN address. Rotate through the authenticated channel. No OS trust-store edits or global TLS exceptions. See [TLS service identity](https://www.rfc-editor.org/rfc/rfc9525.html).
4. Filter candidates to directly attached networks and permitted interfaces. Exclude loopback, public, multicast, unspecified, link-local (`169.254.0.0/16`, `fe80::/10`), irrelevant VPN/tunnel interfaces (`utun*`, `wg*`, `100.64.0.0/10` unless permitted) and macOS peer/virtual interfaces (`awdl*`, `llw*`, `bridge*`). Skip ambiguous scopes. Do not scan subnets. Use the existing short probe budget (1.5 s), bounded parallelism and cooldown. Probe again on reconnect, wake, interface change or explicit retry. Cancel stale attempts. Session change, disabled access, server move or key mismatch invalidates the route and grants immediately. A failed authentication never downgrades to plaintext. Use a fresh authorized Connect session if policy permits.
5. Extend `MachineRoutes` with purpose-specific selection (`control`, `transfer`, `provider`). The same route currently feeds `server-client.ts`, `server-connection.ts` and `machine-auth-proxy.ts`. Keep control traffic on Connect for the new restricted route. Preserve existing manual routes. Do not switch a broad internal client to a listener that only serves transfers. On a linked-worker desktop, the main process hands an opaque selection handle (bound to drop/picker event and frame/server/navigation generation) to its local trusted service. On a controller-only desktop (no local enrolled daemon), the main process streams directly to H over the active authenticated server session (using LAN only if user-session LAN routes are explicitly supported). No secrets or arbitrary read-by-path IPC in the renderer. Browsers and mobile keep existing uploads.
6. Label the actual route per leg. Connect can coordinate even when file payload on Connect is zero. For large drops default to waiting for LAN if a leg fails. Offer **Use relay** only if authorized, size-compatible and within existing service limits (Connect tunnel 16 MiB default per-request body limit, stream/user buffer ceilings and monthly `EgressCounter` caps). Show remaining bytes and that Connect will carry them before approval. Never silently start a multi-gigabyte internet transfer. Standard uploads keep their existing behavior. A transfer policy applies independently from provider routing.
7. For eligible provider requests reuse the existing pool and run authorization. Keep Connect headers off LAN. Retry via Connect only before writing a non-idempotent request, never after an ambiguous write. Preserve streaming replies, history optimization and account affinity. Check limits per endpoint. Currently the tunnel allows 16 MiB by default (`MAX_HTTP_STREAM_BODY_BYTES`, including `/v1/messages`, `/v1/images/*` and chunk fallbacks), 128 MiB on Codex responses, 32 MiB for history patches and 256 MiB on compact. History optimization eligibility ends at 64 MiB (`MAX_HISTORY_PATCH_BYTES` 16 MiB). Provider and decoder limits still apply. A known oversize fallback must fail early with a specific explanation. [HTTP retry semantics](https://www.rfc-editor.org/rfc/rfc9110.html#section-9.2.2).

## 2. File identity, persistence and ownership

Extend existing project attachment inventory and thread associations where their invariants fit. Keep relative project uploads and host paths readable. Add a versioned managed reference distinct from a string path. Use the following logical records. Validate the existing database schema before selecting migrations.

| Record    | Minimum durable fields and rules                                                                                                                                                                                                        |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Snapshot  | Opaque ID, project, owner scope, display name, size, MIME hint, digest, storage key, status. Unique immutable version per attachment. A digest is an integrity check, never authority or a global lookup.                               |
| Binding   | Draft ID or thread ID, message or request ID, ordinal, snapshot ID, context epoch and retention state. Unique per request and ordinal. Each draft gets its own binding even when content repeats.                                       |
| Transfer  | ID, snapshot or explicit copy ID, source revision, target host, direction, expected bytes, durable offset, state, expiry, current attempt and request idempotency key. Keep credentials out of rows.                                    |
| Placement | Thread, host, storage generation, snapshot, verified digest, byte count and last verified state. A placement is a hint until the daemon confirms the file.                                                                              |
| Move      | Reuse existing move identity and queue claim. Bind preparation to source host, target, request, thread sequence, attachment set version, context epoch and permission generation. Expire uncommitted preparations. No second scheduler. |

Use additive migrations and capability negotiation. Old clients see a descriptive unavailable item if supported. Otherwise prevent unsupported editing or dispatch of managed messages. Never serialize the object as a fake path or silently drop it on draft save. Keep existing logs and immutable events unchanged. Resolve references to native paths at the final daemon boundary only. Do not add absolute source paths to new portable history, notifications, telemetry, public shares or portable tokens.

### Lifecycle

- A draft upload creates a private reservation. Persist its ID before transfer. Link snapshots to the message transactionally on Send using a client-generated per-submission `requestId` (covering inline sends, queued messages and thread creation). On retry with the same `(threadId, requestId)` and matching payload, return the existing committed outcome and link idempotently instead of failing with a generic `turn_request_id_conflict`, while rejecting mismatched payloads with 409. A second intentional send uses a fresh `requestId` and new binding. Undo detaches the draft only. Redo reuses verified data while retained.
- Store H's canonical managed snapshots and resumable partials in a dedicated root outside `<dataDir>/attachments/<projectId>` (so legacy `attachment-maintenance.ts` backfill/prune cannot adopt or delete them), enforcing `ownerUserId` on every lookup including inside `PERSONAL_PROJECT_ID`. On worker daemons, stage in-flight/pre-thread partials outside `<dataDir>/thread-storage/` on the same filesystem (so `thread-storage-orphans.ts` cannot delete them) before atomic promotion into an opaque per-snapshot directory with sanitized leaf name and private permissions. Never use an existing checkout path as staging. Prevent symlink traversal, path escapes, reserved names, device files and case or Unicode collisions. Keep original display text separate from the storage name.
- H retains sent snapshots under the project's existing retention and deletion rules while referenced. A cleared context hides old files from future execution. Archive, removal from a draft, context clear and permanent deletion are different operations. Do not delete the user's original. Refuse copying protected or non-exportable items. Keep managed snapshots owner-only in v1. Exclude them from `listSharedThreadAttachments` (team `resource_grants` thread viewers gain no implicit access) and `/preview-content/`. Owner-only forks do not implicitly copy bytes or broaden move rights, and exports gain no file access by default.
- Protect live transfers, committed references and in-flight moves from cleanup. Use existing cleanup facilities. Expire abandoned partials after a proposed 24 hours of inactivity and unbound drafts after a bounded server-side lease TTL (renewed while a live client draft is active, with visible expiry, since drafts are client-persisted). Bind a new chat submission to the owner, project and draft key until a thread ID exists. Recheck references under lock immediately before unlinking. Invalidate lost or evicted placements and fetch again. Remove obsolete worker caches on normal retention, revoke access immediately and queue offline cleanup for reconnect. Never claim immediate erasure on a disconnected machine.

## 3. Transfer contract and crash recovery

Use a single ordered byte stream per leg. Initiating `Make portable`, user-triggered transfers or relay opt-in requires a human owner caller surface (rejecting `machine-gate`, `thread` agent callers and `daemon-run` credentials, mirroring `routes/grants.ts`). For each daemon-to-H leg, require the enrolled host key, an active session and a short-lived grant from H bound to the owner, project, thread or draft, hosts, transfer, direction, byte ceiling and expiry. Check revocation, `serverMove` and host `removing`/`suspending` on every operation and before publication. Grant renewal rechecks authorization. A remote party cannot select a local source path. For `Make portable`, active desktop selections use opaque main-process handles. Lost selections require re-selection. Converting an already-attached local path on another enrolled worker requires explicit owner approval and a bounded single-file ingest matching the recorded attachment only. An owner-selected explicit copy checks source and destination confinement independently.

| Operation            | Behavior on success                                                                                                                                                                                                                  | Conflict or retry                                                                                                                                                                                                        |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Begin                | Reserve capacity on H and destination including temporary space (advisory against external writes, so handle `ENOSPC` cleanly). Capture source file identity, size and revision. Return transfer ID, chunk limit and durable offset. | Same request and parameters return existing state. A changed destination, revision or scope needs a new attempt. Fail early for unsupported hosts or insufficient space.                                                 |
| Write or fetch range | Receiver accepts the next binary range with exact length and chunk digest. Apply backpressure. Record contiguous durable bytes only after disk write and checkpoint, plus `(lastChunkOffset, lastChunkLength, lastChunkDigest)`.     | Immediate matching duplicate acknowledges in O(1) without appending. Earlier committed offsets return status conflict. Reject gaps, conflicting overlap, invalid bounds and excess size. Query state after a lost reply. |
| Status or resume     | Verify grant and source revision, reconcile disk against the last durable checkpoint and continue at that offset.                                                                                                                    | Truncate uncommitted tail. If shorter or damaged, reset to a proven boundary or restart with explanation. No trust in client offsets.                                                                                    |
| Finish               | Check exact size and full SHA-256 against source. Flush (`fsync` file, atomic same-FS rename, best-effort parent dir `fsync`) and mark verified. Acknowledge only after storage and record agree.                                    | If renamed but unrecorded, revalidate owned output on restart. If recorded but missing, invalidate. Repeat finish returns the same result. Mismatch removes or quarantines only owned partials.                          |
| Cancel               | Stop both legs, release reservations and clear unbound staging.                                                                                                                                                                      | Serialize cancel with finish and Send. A committed message keeps its file. A late chunk cannot reopen a closed transfer.                                                                                                 |

Use an initial 1 MiB maximum body for the new chunk endpoint, capped further by negotiated transport limits. Keep existing 256 KiB read RPCs unchanged. Bound concurrent streams with the existing attachment queue and receiver backpressure. Start with one in-flight write per transfer. Tune using throughput and memory evidence. No per-chunk database catalog. Because Node's `crypto.Hash` is non-serializable, keep an in-memory running SHA-256 while the process and file handle remain open, and fall back to streaming prefix rehash on restart, crash recovery or source re-selection. Distinguish fast received progress from `fsync`ed durable checkpoints (flushing every N MiB, on pause and on Finish so APFS `fsync` does not stall every 1 MiB chunk). On resume compare the source and receiver prefix digests before appending. Bound per-chunk network and source read timeouts (protecting against macOS sleep half-open sockets and stalled iCloud Drive dataless placeholders). Verify source metadata before and after the read. Never combine versions.

H owns the snapshot after Finish. B pulls it with a read-only grant. When H executes locally (`B = H`), keep H's canonical snapshot root strictly outside agent-writable `threadStorageRootPath` (since owner runs have write access there) and materialize an isolated working copy via an APFS copy-on-write clone where supported (`COPYFILE_FICLONE`) with safe copy fallback — never a writable hard link or direct path into canonical storage. On user-requested standalone copies default to create-only publication, refuse existing targets unless explicitly authorized and rechecked. Do not silently overwrite an edited destination. No implicit project retention for standalone copies.

### Error handling

Expose typed failures for unavailable route, unsupported peer, denied access, permission expiry, changed source, insufficient space, digest mismatch, missing snapshot and stale move. Give the user a specific action. Retry transient errors with bounded backoff while active. Pause on offline or policy decisions. Recheck on reconnect and ignore completions from a previous attempt. Avoid retry loops on corruption, permanent access denials or disk exhaustion. Keep progress and errors scoped to the file, with batch summary and a single cancellation control.

## 4. Composer to agent

1. Capture the selected file handle, draft key, project, target host, order and local host at drop. Recheck after asynchronous classification. A native file must originate from the trusted desktop selection. Do not persist a capability to reopen an arbitrary path. When selection permission is lost after restart, request re-selection and verify the source.
2. Keep the existing local path shortcut on the execution host. For supported remote drops use the managed transfer path. For legacy uploads retain the 35 MiB validation and errors. If the target is unknown, reserve only a project-scoped draft at H with clear disclosure or defer until a host is selected. Never guess a machine. In v1 reject unsupported large browser, mobile and mixed-version drops before reading the whole file.
3. Reuse the pending attachment queue. Each item reports preparing, uploading, staging, verifying, ready, waiting, cancelled or failed. Show destination, transferred bytes, total and per-leg route, with keyboard-accessible cancel and retry. Avoid announcing every progress tick. Preserve aliases, image anchors, user order and duplicate display names across retries.
4. Send captures the exact draft, pending set and a per-submission `requestId` once. Keep the message recoverable until all required files are ready. Failed, removed or cancelled dependencies stop dispatch and restore the draft. Do not quietly send a partial prompt. Let users explicitly remove a failed item and send again. Switching chats or projects never redirects a completion or RAM-buffers a cross-project copy (`copyProjectAttachments` stays legacy-only). Changing target invalidates worker reservations and reuses a complete H snapshot only after reauthorization.
5. The coordinator persists managed IDs and validates ownership at message admission. On the daemon, resolve to a verified readable path within the thread's allowed storage (`sandbox.sandbox.homePath` for sandboxed shared runs, isolated working copy for owner runs). Make it accessible to the actual execution sandbox. Preserve normal image handling only for supported image inputs within existing bounds. Normalize oversized images and videos to `localFile`/managed-file references with an explicit label so no bridge (including `provider-bridge-acp-next`, which base64-encodes `localImage` in memory) puts raw bytes into a model request or triggers an unrequested paid transformation.
6. Timeline entries reference the committed snapshot and display original metadata. Gate preview and download through owner-only managed attachment authorization in v1 (excluded from `listSharedThreadAttachments`). Always set `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store` and `Content-Disposition: attachment` for scriptable types (HTML, SVG, JS). Use ranges and bounded thumbnails. Private previews must not become public share URLs. For legacy files retain current behavior. A user can reattach a changed working file as a separate version.

## 5. Moving to a third machine

**Reusable rule.** A chat move changes where the next turn executes. The portable attachment identity stays constant, its local pathname changes, and no existing source data is deleted by the move.

1. **Check eligibility first.** Preserve existing waiting-start, overflow, claim, pin, machine health, permissions, source grant, environment and provider rules (existing-chat moves — even manual — currently require an explicit `concurrency-limit` overflow route with `existingChats !== "off"`, `personal-workspace` or default `project-checkout`, no `claudeProfileBinding`/fork/lifecycle-owner/plugin-home/pending-interaction, and one waiting follow-up). Harden `POST /threads/:id/start-machine` so `initiator` comes from authenticated caller context. Reject agent impersonation and preserve authorized plugin flows. In v1 both manual and automatic existing-chat moves keep the text-only follow-up rule. Prior managed attachments travel via the active inventory. If the follow-up itself contains an attachment, keep the draft on B and explain that the user can attach it after moving with an eligible text follow-up. New managed references in waiting first starts need explicit schema support while keeping `local_attachment` refusals for machine-local paths. Do not interpret mentions, historical file names or pasted paths as permissions. Keep the existing history budget and refusal if it is exceeded.
2. **Freeze the set.** Collect authorized managed bindings for the active context and eligible queue in message order. Deduplicate transfer by snapshot ID within this authorization scope. Include original project uploads via their existing authorized inventory where still available. Validate legacy links before claiming portability. Enumerate unresolved local inputs and offer Make portable or removal by the owner. Block a required local-only queued input. Old local paths in history stay informational with an unavailable label. Never scan text for files.
3. **Preview.** Show C, exact missing count and bytes, route, nonportable items and space requirements. An explicit transfer grant for a workspace is not file authorization. Skip automatic moves that need new consent, relay policy changes or missing files. If moving a draft, keep draft ownership and switch its target independently from the queued or committed conversation.
4. **Prepare outside transactions.** Associate a bounded preparation (with progress-refreshed lifetime longer than the current 30 s WeakMap TTL) with the proposal and queue version. Verify C's cached copies against digest, access and storage generation. Check H's durable snapshots. Stage missing files H → C through the same receiver. If H has lost a canonical managed snapshot referenced in active context, fail closed and offer explicit recovery (reattachment or explicit user skip of an optional historical item, never silently omit a required file or substitute a same-named file). Stage in a private host directory outside `<dataDir>/thread-storage/` (on the same filesystem so `thread-storage-orphans.ts` cannot delete it) and promote atomically into the thread storage root once provisioned. Never hold a SQLite transaction, `withEvaluationLock`, live provider turn or global scheduler slot over network I/O.
5. **Commit at admission.** For waiting starts gate `commitMove` on a valid preparation. For existing chats `offerExistingMove` is provisional and must not be lost by `takeExistingMove`'s eager WeakMap pop before dispatch hooks, readiness checks or `reattemptDispatchForThreadChange` complete (so a transient readiness wait cannot silently fall back to B). Include the managed attachment set version in `existingCandidate`'s concurrency key and require the prepared set in the `dispatch-attempt.ts` transaction alongside `moveStillCurrent`, before consuming claimed rows. Compare source, target, queue identity, sequence, set version, rights, session, health and placement receipts. Reject stale or incomplete attempts. Only one concurrent move may win. Persist the winning move generation and portable IDs in the startup record so crash recovery does not depend on in-memory proposals, and revalidate placements + permissions again inside `dispatchThreadStartFromRequest` (`thread-lifecycle.ts`) alongside `historyTransfer` right before flipping `startupContext.kind` to `"dispatched"`.
6. **Start once.** On C, revalidate the staged set after provisioning and immediately before provider invocation. Expose a bounded, agent-only inventory of structured IDs, safe display names and C-local references. Use a thread-local manifest for long lists. Escape untrusted names, preserve old conversation text unchanged and mark previous paths as historical. Do not replay old tools or resend historical images. Keep the move reference-only instruction and provider context limits intact.
7. **Recover.** Before admission, release only the matching reservation or claim and keep the original queued request available on B. A manual move failure must not trigger an unintended send on B. After admission but before `dispatchThreadStartFromRequest` flips to `"dispatched"`, if staging disappears either perform a bounded rehydration from H while `starting` or fail provisioning cleanly (consistent with `failThreadProvisioning` conditionally restoring `environmentId` to origin and settling in `error`, never auto-dispatching on B). After `"dispatched"`, if provider acceptance is ambiguous, reconcile via existing `unconfirmed-turn-requests.ts` and daemon reconnect state. Never start B as a speculative retry. A second move C → B follows the same checks and re-verifies B's cached digest (since B's agent had write access to `threadStorageRootPath`). Delete only unreferenced staging after the safe recovery window.

### Implementation checkpoints for lifecycle and storage

- Extend the existing provision request in `thread-startup-store.ts` alongside `historyTransfer`. In `thread-lifecycle.ts`, check the file preparation generation with the current transfer route, target environment and client request at command admission. Keep the existing request and queue linkage. Re-resolve native paths on each retry. A durable manifest carries IDs, never paths obtained from an earlier machine.
- Test both outcomes. Restore the source only when the original environment still matches, is ready and has no teardown pending. Otherwise leave the request stopped for recovery. Never replay a turn because its workspace was restored.
- Preserve the seven-day grace period for unreferenced legacy project uploads in `packages/db/src/data/project-attachments.ts`. A partial upload timeout never shortens that grace period. A thread storage orphan sweep can remove directories without a live thread record. Keep unbound drafts and pre-provision partials outside that tree. Honor coordinator move freezes and include durable snapshots and their inventory in supported backup and server migration manifests, or block the operation with a missing-data warning before switching. Never migrate ephemeral grants. Reconcile placements after a restore.

### Example trace

| Event                                | Authoritative state                                       | What the user sees                                                     |
| ------------------------------------ | --------------------------------------------------------- | ---------------------------------------------------------------------- |
| Drop 4 GiB on A, target B = H        | Private draft, no send                                    | Sending to B                                                           |
| Disconnect after 1.5 GiB is durable  | Prefix of 1,610,612,736 bytes                             | Waiting for LAN. Retry resumes at that byte.                           |
| Finish and press Send twice          | One verified snapshot and one request for that submission | One message. A may now go offline.                                     |
| Request B → C, C lacks space         | B remains current. No queue consumption.                  | Required bytes and destination free space.                             |
| Retry, C disconnects near completion | Same snapshot and a resumable partial                     | Move pending. No agent on C.                                           |
| Reconnect and verify                 | One winning admission. The daemon checks the file again.  | C starts with a local reference.                                       |
| Return to B after editing C's copy   | Original digest on B or fresh download from H             | Original attachment. Attach the edited copy separately to carry edits. |

## 6. Reproducible simulation

The following model exercises ordering decisions only. Run its single JavaScript block with Node through the repository build queue. It uses no files, network, providers or timers. B/0 means the move did not commit, C/0 means admitted but execution is paused, C/1 means one follow-up started. Each row gives the ordered fault injection and expected result. The send event binds the original attachment. Start refers only to the later follow-up. Copy and verify are abstract receiver states. The model deliberately does not implement I/O, a real journal, recovery after a process crash or access control. Those require the tests below.

```js
// Abstract transfer and admission model. One unit represents one chunk.
function trace(events) {
  let durable = 0,
    target = 0,
    snapshot = false,
    bound = false;
  let live = true,
    valid = true,
    source = true,
    online = true,
    room = true;
  let version = 0,
    proposal = -1,
    host = "B",
    starts = 0,
    blocked = false;
  for (const event of events.split(" ")) {
    switch (event) {
      case "put":
        if (live && source && online) durable = Math.max(durable, 1);
        break;
      case "end":
        if (live && source && online && durable === 1) durable = 2;
        break;
      case "finish":
        if (live && source && durable === 2) snapshot = true;
        break;
      case "change":
        source = false;
        break;
      case "send":
        if (snapshot && live) bound = true;
        break;
      case "cancel":
        if (!bound) {
          live = false;
          snapshot = false;
          durable = 0;
        }
        break;
      case "offline":
        online = false;
        break;
      case "online":
        online = true;
        break;
      case "full":
        room = false;
        break;
      case "space":
        room = true;
        break;
      case "local":
        blocked = true;
        break;
      case "prepare":
        if (host === "B" && bound && valid && !blocked) proposal = version;
        break;
      case "copy":
        if (proposal === version && online && room && valid && snapshot)
          target = 1;
        break;
      case "verify":
        if (target === 1 && valid && online && snapshot) target = 2;
        break;
      case "evict":
        target = 0;
        break;
      case "lost":
        snapshot = false;
        break;
      case "edit":
        version++;
        break;
      case "revoke":
        valid = false;
        version++;
        break;
      case "commit":
        if (
          proposal === version &&
          valid &&
          online &&
          snapshot &&
          target === 2 &&
          host === "B" &&
          !blocked
        ) {
          host = "C";
          version++;
        }
        break;
      case "start":
        if (host === "C" && valid && online && target === 2 && !starts)
          starts++;
        break;
      default:
        throw Error(event);
    }
    if (starts > 1 || (starts && host !== "C")) throw Error("unsafe start");
  }
  return host + "/" + starts;
}
const send = "put end finish send ";
const prep = send + "prepare copy verify ";
const cases = [
  ["normal", prep + "commit start", "C/1"],
  [
    "duplicate replies",
    "put put end finish finish send send prepare copy verify commit commit start start",
    "C/1",
  ],
  ["gap", "end finish send prepare copy verify commit start", "B/0"],
  [
    "source replaced",
    "put change end finish send prepare copy verify commit start",
    "B/0",
  ],
  ["original gone", send + "change prepare copy verify commit start", "C/1"],
  [
    "cancel wins",
    "put cancel end finish send prepare copy verify commit start",
    "B/0",
  ],
  ["send wins", send + "cancel prepare copy verify commit start", "C/1"],
  ["disk full", send + "full prepare copy verify commit start", "B/0"],
  [
    "disk recovered",
    send + "full prepare copy space copy verify commit start",
    "C/1",
  ],
  [
    "lost acknowledgement",
    "put offline end online put end finish send prepare copy verify commit start",
    "C/1",
  ],
  ["link down", send + "prepare copy offline verify commit start", "B/0"],
  ["resume", send + "prepare copy offline online verify commit start", "C/1"],
  ["local dependency", send + "local prepare copy verify commit start", "B/0"],
  ["no verification", send + "prepare copy commit start", "B/0"],
  ["evicted before", prep + "evict commit start", "B/0"],
  ["evicted after", prep + "commit evict start", "C/0"],
  ["snapshot missing", prep + "lost commit start", "B/0"],
  ["stale queue", prep + "edit commit start", "B/0"],
  ["rights lost", prep + "revoke commit start", "B/0"],
  ["rights lost late", prep + "commit revoke start", "C/0"],
  ["worker offline late", prep + "commit offline start online start", "C/1"],
];
for (const [label, events, expected] of cases) {
  if (trace(events) !== expected) throw Error(label + ": " + trace(events));
}
console.log(cases.length + " scenario checks passed");
```

**Simulation result, 30 December 2026.** All 21 traces passed under Node through the build queue. Eleven ended on B with no start, two ended on C paused and eight ended on C with one start. The model tests decisions, not transfer performance. The 31 integration rows below remain implementation acceptance tests.

Reproduce from the repository root after the queue status and formatting checks. The command extracts only this document's JavaScript block.

````sh
node scripts/build-queue.mjs --dev-wait --execution-timeout-ms 30000 --label lan-plan-model -- \
  timeout -k 30 15 node -e "$(sed -n '/^```js$/,/^```$/p' docs/plans/2026-12-30-lan-chat-files.md | sed '1d;$d')"
````

### Additional scenario walkthroughs and required integration tests

Each row is a design prediction and a future test oracle. Run with synthetic data. Inject faults at the stated boundary and inspect the database, files, grants, wire bytes and provider calls as appropriate.

| ID  | Setup and action                                                                                                                                                                                                                                 | Observable outcome                                                                                                                                                                                |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1  | Ethernet A, Wi-Fi B, same reachable subnet. Then isolate clients on the access point.                                                                                                                                                            | First send has zero Connect payload. Second selects permitted fallback or waits. No repeated prompts or scan.                                                                                     |
| R2  | Two NICs, stale DHCP address now owned by a different machine, wrong certificate or redirected probe                                                                                                                                             | No body or credential leaves for that address. Other eligible route remains usable.                                                                                                               |
| R3  | Deny local network access, close firewall, sleep, wake on VPN or change networks during probe                                                                                                                                                    | Late probe cannot win. Recheck eligibility on change. Report actual fallback and preserve manual settings.                                                                                        |
| R4  | Old daemon, disabled LAN, held handoff, retired session, `serverMove`, host removal or re-enrollment                                                                                                                                             | Restricted LAN never uses `MACHINE_DIRECT_ORIGIN` so old daemons keep Connect control. No new grants on obsolete/moving sessions. Unsupported large transfers fail visibly before upload.         |
| R5  | Provider fails before body, after first byte, after response headers or during streaming                                                                                                                                                         | Only first case may retry automatically. No duplicated generation, tool action or charge.                                                                                                         |
| R6  | Compare `/v1/messages` (16 MiB), responses (128 MiB), compact (256 MiB), history patch (32/16 MiB) and chunk fallback across tunnel thresholds with a local mock                                                                                 | The selected route, `responses/history` LAN allowlist and exact endpoint limit explain success or refusal. No live model or paid request.                                                         |
| R7  | A → H direct and H → B unavailable, then consent to relay second leg                                                                                                                                                                             | First leg never repeats. Only the remaining authorized ranges cross Connect. Refusal leaves the draft recoverable.                                                                                |
| F1  | 0 bytes, 1 byte, chunk minus one, exact chunk, chunk plus one, 25 and 35 MiB boundaries, 150 MiB and 10 GiB                                                                                                                                      | Keep existing empty attachment rejection. Explicit copy can create an empty file. No truncation, integer wrap, full-file buffering or accidental legacy cap changes.                              |
| F2  | Drop identical names, duplicate bytes, Unicode equivalents, long names, case variants, files without extensions                                                                                                                                  | Distinct ordered bindings and safe unique storage. No unintended overwrites or digest-based disclosure.                                                                                           |
| F3  | Directory, link escaping root, destination swapped during write, inaccessible selection, cloud placeholder unavailable                                                                                                                           | Never recursively ingest or write outside allowed storage. Report item and recovery action. Do not remove the original.                                                                           |
| F4  | Modify, truncate, replace with same-length content or unlink the source between chunks                                                                                                                                                           | Detect revision or digest mismatch. A matching verified snapshot is unaffected. Re-selection cannot continue a different version.                                                                 |
| F5  | Replay a chunk, inject overlapping, out-of-order, short, corrupt or oversized bodies, send duplicate Finish                                                                                                                                      | Reject invalid data without advancing the prefix. One published file. Repeated acknowledgements never append.                                                                                     |
| F6  | Kill receiver before flush, after flush, after checkpoint, after rename and before final acknowledgement                                                                                                                                         | Reconcile each boundary. No advertised offset beyond persisted data. Rehash final file. Exactly one binding after retry.                                                                          |
| F7  | Source application restarts without a readable selection, disk fills after reservation or quota changes while paused                                                                                                                             | Preserve verified bytes, request re-selection or space, then resume after reauthorization. No infinite retries.                                                                                   |
| F8  | Concurrent files with slow disk and saturated network, then cancel one                                                                                                                                                                           | Memory tracks bounded chunks and streams. Control channel remains responsive. Other files finish. Reservations release once.                                                                      |
| F9  | Another account, team thread viewer (`listSharedThreadAttachments`), agent/thread caller (`OMNYO_CLI`/`daemon-run`), wrong project/host or expired credential requests read, preview, `Make portable`, `start-machine`, status, finish or resume | No content, names or digest oracle. Agent callers and team viewers denied. HTML/SVG never rendered inline. Audit a redacted denial. Revocation stops further chunks and publication.              |
| U1  | Mixed local and remote items, paste, file picker, native drop, duplicate names, undo and redo during upload                                                                                                                                      | Preserve ordering, captions and image anchors. No stale item returns to a different draft.                                                                                                        |
| U2  | Send twice while transferring. One file fails. Retry then restore after app restart.                                                                                                                                                             | No partial or duplicate turn. Preserve draft and successful items. Resume or ask for missing input.                                                                                               |
| U3  | Change chat, project, provider or selected target while native resolution or completion is pending                                                                                                                                               | Reject stale result. No spill into another draft. New target receives bytes only after a fresh decision.                                                                                          |
| U4  | Large movie, oversized image, supported image and filename containing instruction-like text                                                                                                                                                      | Normal image semantics where supported. Others become file references. Never interpret names as commands or inject media into prior history.                                                      |
| U5  | Open a public link, fork, archive, clear context or delete while a transfer is active                                                                                                                                                            | No implicit access grant. Clear excludes old files from the next move. Cleanup respects other live bindings and cancels revoked work.                                                             |
| M1  | A offline after Send. B = H. Move B → C twice, then return to B.                                                                                                                                                                                 | The original is available on C. Duplicate request is idempotent. Return reuses only a verified copy.                                                                                              |
| M2  | A, B and C are workers. B offline but H has the snapshot. Source workspace check requires B.                                                                                                                                                     | File is recoverable. Existing workspace gate still blocks movement. Explain the actual blocker.                                                                                                   |
| M3  | Queue contains legacy absolute path, portable file, relative upload, missing historical file and cleared item                                                                                                                                    | Local required input blocks. Legacy uploads require ownership. Historical unportable items are identified. Cleared items stay out.                                                                |
| M4  | Pinned, active, forked or unauthorized chat. Oversized reference history. Non-text automatic follow-up.                                                                                                                                          | Existing refusal wins before transfer. No broadening of automatic execution rights.                                                                                                               |
| M5  | Two destinations race, user edits queue, withdraws permission, changes provider, clears context, or hits a transient readiness/hook wait after `takeExistingMove` (> 30 s staging)                                                               | At most one valid claim commits. Transient readiness waits never lose the move or silently dispatch on B. Recheck at admission and `dispatchThreadStartFromRequest`.                              |
| M6  | H restarts between offer and admission, then between admission and invocation, or orphan sweep runs during pre-commit staging                                                                                                                    | Pre-commit staging survives `thread-storage-orphans.ts`. Pre-invocation failure aligns with `failThreadProvisioning` without auto-starting B. Post-dispatch never reruns an ambiguous invocation. |
| M7  | C contains an unrelated file at the same path or an edited cached copy. Existing placement points to old storage generation.                                                                                                                     | Revalidate and stage independently. No path substitution, wrong file, overwrite or automatic reverse sync.                                                                                        |
| M8  | C sandbox cannot read the final file, or H loses the only snapshot                                                                                                                                                                               | Fail closed with named item and repair path. Do not start a blind turn or rely on text history.                                                                                                   |
| M9  | Cleanup races an active move, then a different thread detaches its last binding                                                                                                                                                                  | Pins prevent premature deletion. Eventual cleanup removes only unreferenced owned bytes.                                                                                                          |
| M10 | User drops a large file into a brand new chat without a chosen machine, then the scheduler changes host                                                                                                                                          | No premature worker grant. Snapshot stays scoped to draft. Resolve only on the admitted host.                                                                                                     |

## 7. Implementation order and exit criteria

1. **Contracts and ownership.** Add optional capabilities, managed reference types, additive persistence, expiry and authorization checks. Test old data, downgrade, denial, same-host paths and project access. Keep flags off.
2. **Restricted LAN route.** Add separate listener, native trust setup and route state. Extend machine access, session, proxy and route tests. Demonstrate authenticated local mock provider requests in both eligible and blocked networks. Preserve manual routing and normal Connect control traffic.
3. **Binary service.** Implement Begin, Status, range read/write, Finish and Cancel, standalone file copy and disk recovery. Test boundaries and failure injection under F1–F9. Confirm existing editor and attachment limits do not change.
4. **Portable drop.** Integrate desktop, SDK, attachment queue, timeline and daemon materialization. Bind at Send. Test U1–U5 across desktop startup, drafts, undo, multiple files and remote execution. Gate rollout on move awareness so a managed reference cannot strand a chat.
5. **Machine moves.** Extend eligibility explanations, move preview, staged readiness, transactional admission, daemon revalidation and retention. Add cases to `thread-start-move.test.ts` and dispatch recovery suites. Prove M1–M10. Do not enable automatic relocation of new categories of queued input.
6. **Release rehearsal.** With approved machines and isolated synthetic fixtures, record topology, OS/build, versions, free space and existing load. Baseline direct throughput. Stream a deterministic 10 GiB binary each direction, disconnect after a durable checkpoint, reconnect, then move to C with A asleep. Compare SHA-256 on all copies, range logs, retry bytes, peak memory, remaining disk, elapsed time, Connect payload counters and turn count. Recheck under a blocked LAN with permitted relay and with relay declined. Verify no file body appears in model input, logs, metrics or public share. Confirm no leaked handles, partials past expiry, grants or permanently held claims. No performance promise before measurements.
7. **Rollout and rollback.** Run affected tests and both overlay checks through the build queue. Verify keyboard interaction, focus, clipping and cancel controls if UI changes. Canary in an approved public build with matching versions. Log only coarse route, outcome, byte counts, latency and failure stage. Separate controls for new transfers, LAN routing and move preparation. Disable new admissions first, drain or pause transfers and preserve the reader and snapshot store for existing messages. Never disable a required file check to make rollback succeed.

### Scope and sizing

The earlier 7–13 engineering days covered LAN, transfers and desktop drops. Treat it as preliminary. Reserve an additional 3–6 days for portable inventory, move admission, recovery and three-machine testing assuming existing enrollment, queue and storage facilities fit. Re-estimate after the first real interrupted transfer and move. This estimate excludes independent worker-to-worker networking, folder sync, mobile ingestion, background file replication, restoring arbitrary provider sessions and cross-network NAT traversal. Keep one coordinator, one snapshot per managed version, one ordered stream per leg and the current scheduler until measurements justify additional complexity.
