# LAN chat files · backlog

[First-release plan](2026-12-30-lan-chat-files.md) · [First-release checks](2026-12-30-lan-chat-files-checks.md)

**Outside the first release.** These 43 cases capture the deferred scenarios from PR #681. They document the behavior to check if the respective feature is taken up. They do not authorize a new transfer, change existing rights or make implementing automatic moves a release prerequisite.

## When to revisit

| Deferred work                                                                   | First-release behavior                                                                                        | Revisit when                                                                                                                                                                |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Explicit relay for managed files (R7)                                           | Wait for LAN. Keep the successful leg.                                                                        | Users need off-LAN completion. Show remaining bytes and cost or quota constraints. Require owner consent per affected leg, reauthorization and transport-compatible bounds. |
| Moving portable files with queued starts or automatic overflow (G01–G36, M1–M6) | Preserve legacy moves. Refuse relocation with managed inputs, active managed context or a pending first turn. | Manual idle moves work reliably and users need a held message to follow them. Reuse verified transfers. Keep automated and explicit authority separate.                     |
| Standalone device copy (former F1 and F3 variants)                              | Chat attachments only.                                                                                        | A separate destination picker is needed. Cover empty files, create-only publication, overwrite confirmation, swapped paths and cleanup without chat retention.              |
| Convert historical local paths (former F9 and I08 variants)                     | Reattach through the desktop picker. A path in history never grants access.                                   | Owners need conversion on the source machine. Restrict it to a confirmed, single file. Deny agents, viewers and wrong-account calls.                                        |
| Draft leases, global placement tracking or replication                          | Use existing upload cleanup, one coordinator original and verified local caches.                              | Measurements show repeated upload loss or cache verification is a bottleneck. Measure before adding durable indexes or background copies.                                   |
| Worker-to-worker discovery, WAN traversal, folders and mobile intake            | Coordinator-mediated LAN streams for supported desktop clients.                                               | A separate product decision establishes the need, trust model and cost.                                                                                                     |

## Explicit relay fallback

Test a failed second leg without repeating a completed first leg. Preserve denial, exhausted quota and revoked rights as stop conditions.

| ID  | Exercise                                                             | Expected result                                                                                                    |
| --- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| R7  | A → H direct and H → B unavailable, then consent to relay second leg | First leg never repeats. Only the remaining authorized ranges cross Connect. Refusal leaves the draft recoverable. |

## Queued and automatic relocation

A manual choice in this section means picking a machine for a **waiting message**. An owner moving an empty-queue idle chat uses [the separate idle action](2026-12-30-lan-chat-files.md#5-manual-idle-moves). G29 and G31 describe the queued route only.

A pending first start follows its existing start rules. An existing chat currently needs one due, text-only follow-up held by the concurrency-limit plugin, an explicit route permitting history, a compatible workspace and eligible pin state. A machine being offline or out of slots alone does not establish that hold. Check every direction separately.

### Implementation notes for a future change

1. **Before staging.** Check caller, visibility, owner rights, queue, source workspace, history, target and file feasibility without installation or reservations. Keep the strict start contract compatible. Show why a target is unavailable. Refuse a new attachment in the held follow-up. Previous snapshots move only under a valid grant.
2. **During staging.** A provisional offer is not an admission. Review the 30-second in-memory proposal in `existing-overflow.ts` and the plugin's capacity reservation. Do not retain scarce slots or database locks over network I/O. Keep the intended target and matching queue version through waits and restarts. Avoid losing a proposal when `takeExistingMove` pops it before dispatch hooks complete.
3. **At admission.** In `dispatch-attempt.ts`, check the claim, context, history grant, source readiness, target, capacity and verified files before consuming the row. Revalidate at `dispatchThreadStartFromRequest` with `historyTransfer`. Keep file, workspace and history permissions independent. Only automatic selection can try another eligible host after a target-specific failure.
4. **On failure.** Release only the matching claim. Do not silently dispatch on B. Before provider invocation restore only a still-valid source or stop for repair. After uncertain dispatch reconcile the existing request. Recheck permissions before any retry or return trip.

### Cross-machine scenarios

| ID  | Exercise                                                                                                                                                                                              | Expected result                                                                                                                                                                                   |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M1  | File donor A offline after Send. B = H. Use a personal workspace with both routes allowed and a fresh concurrency-limit hold each way. Retry the same B → C request, then request an eligible return. | The original is available on C. Duplicate request is idempotent. Return reuses only a verified copy.                                                                                              |
| M2  | A, B and C are workers. H has the snapshot. B goes offline or away before the plugin hold or while a source check still needs B.                                                                      | File is recoverable. A host wait can preclude the hold, even for personal workspaces. Source checks can independently block a project copy.                                                       |
| M3  | Queue contains legacy absolute path, portable file, relative upload, missing historical file and cleared item                                                                                         | Local required input blocks. Legacy uploads require ownership. Historical unportable items are identified. Cleared items stay out.                                                                |
| M4  | Pinned, active, forked or unauthorized chat. Oversized reference history. Non-text automatic follow-up.                                                                                               | Existing refusal wins before transfer. No broadening of automatic execution rights.                                                                                                               |
| M5  | Two destinations race, user edits queue, withdraws permission, changes provider, clears context, or hits a transient readiness/hook wait after `takeExistingMove` (> 30 s staging)                    | At most one valid claim commits. Transient readiness waits never lose the move or silently dispatch on B. Recheck at admission and `dispatchThreadStartFromRequest`.                              |
| M6  | H restarts between offer and admission, then between admission and invocation, or orphan sweep runs during pre-commit staging                                                                         | Pre-commit staging survives `thread-storage-orphans.ts`. Pre-invocation failure aligns with `failThreadProvisioning` without auto-starting B. Post-dispatch never reruns an ambiguous invocation. |

### Refusal reference

Keep the 15 existing start-machine codes stable. A new chat here means a pending start. An existing chat means one waiting follow-up. Access checks may stop a request even earlier. Return the first safe, actionable reason without disclosing inaccessible files or machines.

| Code                 | When it occurs                                                                                                                                                                                                  | Recovery                                                                                                          |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `thread_not_found`   | Thread or owner no longer resolves.                                                                                                                                                                             | Refresh. Do not expose hidden thread or host details.                                                             |
| `not_waiting`        | No valid pending startup context, wrong state, archived or deleted start, or plugin acting before a scheduled first message is due.                                                                             | Wait for the proper state where applicable. Never resume archived or deleted work automatically.                  |
| `no_waiting_start`   | New chat has no queued row with a start origin.                                                                                                                                                                 | Refresh the queue. Do not invent a first prompt.                                                                  |
| `start_claimed`      | First row is claimed, or any row is claimed when committing a new start.                                                                                                                                        | Follow the winning attempt. Never clear another claim.                                                            |
| `machine_changed`    | Stale expected origin for a new chat, changed startup context, queue, model, mode, session options, routing policy, local edits policy or existing candidate key during preparation.                            | Discard stale preparation. Re-read state and confirm the intended target before retrying.                         |
| `same_machine`       | New start points to its current host. Existing same-host requests fail candidacy instead.                                                                                                                       | No transfer or retry.                                                                                             |
| `not_movable`        | Unsupported start, workspace, existing candidate, source status or history. Includes existing same-host and stale-origin checks.                                                                                | Show the specific safe reason from the decision table below. Avoid a generic instruction to retry.                |
| `local_attachment`   | A live queued item for a new chat contains a machine-local file or image, including a later queued item.                                                                                                        | Offer reattachment or removal. Re-evaluate the whole queue. Existing non-text follow-ups fail candidacy earlier.  |
| `pinned`             | Plugin tries to move a pinned new chat, an already automatically routed start or one with a specified clone path.                                                                                               | Respect placement. A person may retarget an otherwise eligible new start. Existing pins are separate.             |
| `target_unavailable` | Missing owner execution rights on either end, disabled route, missing hook, stale health, disconnected, inactive, unavailable or nonpersistent destination. Listing also uses a generic failure on probe error. | Distinguish access and policy from temporary health. Wait only for recoverable state.                             |
| `permission_ceiling` | Destination cannot run the requested permission mode.                                                                                                                                                           | Choose a compatible target. Never escalate or downgrade silently.                                                 |
| `agent_not_ready`    | Provider preflight fails, required profile cannot resolve or a provider API check returns an actionable error.                                                                                                  | Surface setup or readiness. A list result can be optimistic. Do not install or sign in just to list targets.      |
| `model_unavailable`  | Catalog load error, missing selected model or incompatible session options on C.                                                                                                                                | Recheck the catalog or select a compatible machine. Do not substitute models.                                     |
| `no_checkout`        | Required source path, folder identity, temporary-copy support or environment provider is missing.                                                                                                               | Repair the registered source or choose a supported environment. Copying attachments cannot repair code placement. |
| `placement_refused`  | Provider selection fails validation. Similar later provisioning errors can arise if grants or source identity change.                                                                                           | Refresh the placement and permissions. Do not reuse stale grants.                                                 |

### Eligibility and race cases

For each disqualifier, vary one input on a passing fixture. Assert phase, reason, queue ownership, bytes transferred and provider starts. Restore the input and run the positive control. Keep the existing service and plugin regression suites in place. These rows describe future queued integration, including pre-existing restrictions that still apply today.

| ID  | Exercise                                                                                                                                                                                                                                                      | Expected result                                                                                                                                                                                                                                                                                                                                  |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| G01 | Pending provider start on an existing machine versus shared environment, new machine provisioning, fork, injected provider input or unsupported provider                                                                                                      | Only the eligible provider start proceeds. A stale origin, same host, missing startup record and missing first row produce distinct outcomes.                                                                                                                                                                                                    |
| G02 | Person versus plugin on pinned, already routed, clone-path and future-scheduled first starts                                                                                                                                                                  | Preserve plugin restrictions. A manual selection never advances the send time. A successful manual initial selection sets a machine pin that can also prevent later existing-chat moves.                                                                                                                                                         |
| G03 | Pending personal workspace, default project checkout, custom checkout, new Git worktree with and without target checkout, or adopted folder                                                                                                                   | Personal workspace keeps its type. Default checkout requires the explicit route that supplies local-edit policy. The manual pending route uses legacy selection and cannot assume that policy. An eligible new worktree can use a target checkout on the legacy path, otherwise it needs a temporary copy. Reject adopted and unsupported forms. |
| G04 | Existing chat idle or errored versus active, starting, archived, deleted, shelved, hidden, quiet, child, lifecycle-owned, plugin home, plugin-origin, fork, handoff, imported native session or bound Claude profile                                          | Only an otherwise eligible visible independent idle or errored chat proceeds. Existing chats accept a person or the concurrency-limit plugin. No transfer starts for a rejected chat.                                                                                                                                                            |
| G05 | No environment, missing path, teardown pending, wrong registered path, worktree, temporary copy or other nondefault environment on an existing chat                                                                                                           | Require a ready personal workspace or exact registered default checkout. Exercise both a first move and a second hop. Never infer eligibility from the presence of files.                                                                                                                                                                        |
| G06 | Missing, disabled, malformed or legacy-only overflow policy, missing hook, destination opts out, wrong direction, or new-chat-only grant                                                                                                                      | Existing chats require an explicit enabled source → destination rule with existing chats allowed, even for manual picks. A → B never implies B → A or B → C. Verify revocation again before history is delivered.                                                                                                                                |
| G07 | Existing pin metadata true, false, absent or corrupt under automatic and include-older policies                                                                                                                                                               | True or corrupt blocks manual and automatic moves. False can pass. Absent needs include-older. Never override an explicit pin just because older chats are allowed.                                                                                                                                                                              |
| G08 | Startup in progress, explicit claim, update-related background work, paused auto-send or unresolved turn-bound interaction                                                                                                                                    | Do not move or consume the message. Re-evaluate only after the actual blocker clears. Never answer a pending interaction to unblock movement.                                                                                                                                                                                                    |
| G09 | Zero or multiple queued rows including claimed rows, row with start origin, sender thread, requesting initiator, system notice, protection scope or digest, failure, continuation or future send time                                                         | Require exactly one ordinary due follow-up. No moving a subset. Preserve scheduling, failure and protection state.                                                                                                                                                                                                                               |
| G10 | Empty input, mixed blocks, mentions, attachments, wrong waiting plugin, mismatched claim token, explicit or immediate dispatch, saved provisioning context, on-behalf-of request, compact-first, Send now or a multi-row drain                                | Require nonempty text blocks without mentions waiting on concurrency-limit. Consume the proposal only on a matching single-row normal drain. Never send the original on B just because the proposal became inapplicable.                                                                                                                         |
| G11 | Empty or cleared history, 9,999, 10,000 and 10,001 visible rows, serialized role/text JSON one byte below, exactly at and one byte over 1 MiB, including multibyte and escaped text                                                                           | Reject empty, paginated or over-budget history. The exact byte boundary can pass when the row page is complete. Count UTF-8 bytes of the actual serialized payload. Never silently truncate.                                                                                                                                                     |
| G12 | Git source clean, dirty or unreadable with local edits excluded or allowed. Non-Git folder source removed, replaced or moved during a copy                                                                                                                    | For existing Git checkouts with edits excluded, dirty or unverifiable blocks. Permission to include edits still requires valid copy inputs and grants. Non-Git folder identity matters. A workspace placeholder does not transfer folder contents.                                                                                               |
| G13 | Shared use permission without ownership, disabled execution, machine removal, suspended host, ephemeral target, stale health, missing provider, profile mismatch, lower mode ceiling, model missing from the primary list but present in selected-only models | Verify owner-only execution on both machines, active persistent available destination and explicit-route health. Allow a matching selected-only catalog entry if settings match. Check profile and catalog again after a change.                                                                                                                 |
| G14 | Automatic routing only. Origin can still admit, global or per-host slots full, CPU or memory facts missing, pressure high, stale ping, missing tool, OS or tag, request to use local hardware, cooldown, reservation or move already in flight                | Distinguish staying local by design from waiting for capacity. Observe the plugin's explicit and legacy paths separately. Keep legacy attempt limits. Ranking and automatic eligibility do not grant manual access.                                                                                                                              |
| G15 | Listing succeeds, then the source goes away, a host or server update drains, readiness starts provisioning, a dispatch hook defers, or permissions change                                                                                                     | A source may still be needed for workspace or dispatch checks even when H has every file. Display a wait or actionable refusal. Re-evaluate the exact attempt without repeated probes, new capacity reservations or speculative sends.                                                                                                           |
| G16 | Two windows choose different machines, same target twice, later queue row gains a local image, target options change or a claim arrives between listing and commit                                                                                            | Revalidate every live row and the complete attachment inventory in the commit transaction. At most one winner. A stale completion cannot consume or release a newer claim.                                                                                                                                                                       |
| G17 | Proposal crosses 30 seconds or plugin reservation expires during a large transfer. Coordinator restarts before claim or after claim but before admission                                                                                                      | Preserve a durable, bounded preparation and recheck capacity. Do not lose intent on an eager read, reserve a slot indefinitely or extend permissions by renewing progress. Cancel or expire without a silent local send.                                                                                                                         |
| G18 | All files ready, then context is cleared, owner access revoked, target session changes or storage disappears just before dispatch                                                                                                                             | Revalidate the exact set, grant generation, target and bytes at admission and command start. Never invoke the provider with a stale path or an obsolete grant.                                                                                                                                                                                   |
| G19 | Provisioning fails with a valid source, then with the source deleted. Repeat with a lost reply after provider dispatch                                                                                                                                        | Before dispatch, restore only a matching viable source or stop for repair. After possible acceptance reconcile the same request. Never issue a second turn on either machine.                                                                                                                                                                    |
| G20 | LAN blocked with authorized fallback, relay denied, quota exhausted, or H offline. Repeat with a fully verified target cache                                                                                                                                  | Absence of LAN alone is not a permanent chat restriction. Wait for a permitted path only when bytes are needed. A valid cache can avoid payload transfer, never the coordinator's authorization and inventory checks.                                                                                                                            |
| G21 | Prior managed file, new attachment on the follow-up, missing optional legacy reference, required snapshot lost, old client unable to decode the new reference or unfinished draft                                                                             | Carry eligible earlier files. Preserve the text-only follow-up gate. Label unavailable legacy history. Stop for required loss or incompatible reader. Never silently omit, auto-convert, or send an unfinished draft.                                                                                                                            |
| G22 | C has an authorized verified snapshot but no permission to read B's workspace, or the reverse. Repeat with a revoked public link, fork or different project                                                                                                   | File authority, history authority and code placement are independent. Require all applicable grants. No new access through a cache hit, path, digest or old share.                                                                                                                                                                               |
| G23 | Direct API call on archived, deleted, stopping, inaccessible or bot-managed chat. Unknown or invalid request body. List succeeds and the thread becomes read-only before the click.                                                                           | Enforce public ownership, request schema, writability and ordinary-thread dispatch checks at their respective boundaries. Surface transport or access errors separately. Never let a forged initiator bypass them.                                                                                                                               |
| G24 | Explicit temporary-copy route. Non-Git folder receiver lacks agent workspace support. For Git, use the wrong repository root, an unavailable selected revision, an old peer or missing required setup shell.                                                  | Report workspace setup failure before invoking the provider. Require both endpoints to support the requested snapshot. A setup hook requires Bash or Git Bash on Windows. Do not copy a non-Git project folder implicitly.                                                                                                                       |
| G25 | Include local edits during a merge, rebase or conflict, with sparse, skipped, unmerged, intent-to-add or nested repository entries, or edits against a different selected base.                                                                               | Preserve source checkout and staging index. Reject unreproducible state. Test a clean control and a supported modified tree. Never auto-stash, reset, change base or weaken the edits policy. Ignored untracked files stay behind.                                                                                                               |
| G26 | Snapshot includes symlinks, submodules, ambiguous case or normalized paths, unsafe path components, denied private files, suspected credentials in local changes or duplicate or locally changed lifecycle hooks.                                             | Apply existing workspace validation to the relevant base, index and working trees. Preserve denial even when attachments are ready. Use inert fixtures. Report a safe category without copying file contents into diagnostics.                                                                                                                   |
| G27 | Source revision, index or working tree changes mid-copy, pack or chunk integrity fails, setup fails, permissions change or the destination fails to verify the trees.                                                                                         | Discard invalid owned staging. Leave source files and any pre-existing checkout untouched. Require a fresh stable snapshot before retry. Separate workspace traffic and failures from attachment progress and relay accounting.                                                                                                                  |
| G28 | Large draft or file outlives its lease, recovery sees a stale claim token, or promotion and cleanup run together. User cancels after proposal but before the last receipt.                                                                                    | Reject partial claim records, refresh authorization and reconcile with the recorded attempt. Do not attach stale bytes. Cancel cannot erase a sent attachment or trigger a provider call. Late receipts cannot revive an expired move.                                                                                                           |
| G29 | Same personal chat in four states. No queue, message held by concurrency-limit, host-offline wait and host-away wait. Try both manual and automatic selection.                                                                                                | Only the qualifying plugin hold permits an existing-chat move. A free origin can run immediately without ever producing that hold. Disconnecting B does not unlock manual migration.                                                                                                                                                             |
| G30 | Begin with the valid hold, then disconnect B or mark it away. Separately disconnect C or mark it away after selection. Repeat with a personal workspace and a project checkout.                                                                               | Suspend and retain the intended move if B cannot satisfy current source checks. Never start on an unavailable C. Check C separately at final admission. Do not equate offline file donor A with offline execution origin B.                                                                                                                      |
| G31 | Clear context before selection, after proposal and after claim. Also remove all eligible history through redaction, or grow it beyond budget before commit.                                                                                                   | No history means no existing-chat move. Keep the queue on hold, do not replay history or fall through to ordinary local dispatch. A later eligible post-clear history can qualify without old files.                                                                                                                                             |
| G32 | C lacks space or declines an unsupported transfer. D is authorized and has capacity. Repeat with a missing original at H, revoked history permission, relay consent required or explicit manual choice of C.                                                  | Only an automatic target-specific failure may try another fully eligible destination. Never reuse C's grant or relay consent. Source-wide, user-decision and manual failures cannot redirect the request.                                                                                                                                        |
| G33 | Plugin marks a provisional move, then staging fails, times out or is cancelled. Retry after the normal reservation lifetime or restart.                                                                                                                       | Release the matching reservation and clear stale moved state. No permanent exclusion or duplicate slot. Reconcile intent with the queue before selecting another destination.                                                                                                                                                                    |
| G34 | Toggle existing-chat permission to off while keeping first-start permission on. Repeat with include-older narrowed to automatic for an older chat, including a restart during provisioning.                                                                   | Recheck the history-specific grant and pin metadata at recovery and delivery. A valid new-start route alone cannot carry earlier history.                                                                                                                                                                                                        |
| G35 | Source clean at first probe, then dirty after a long stage. Repeat with unsupported agent CLI and already ineligible history or files.                                                                                                                        | Recheck source readiness just before admission and validate the captured trees at provisioning. Avoid setup side effects for a move that cannot qualify. Do not change the local-edits policy.                                                                                                                                                   |
| G36 | Double click, lose the first acknowledgement, resend after restart, replay an ID with a changed target, then submit an intentional later return.                                                                                                              | Identical retries return one recorded attempt. Reject a mismatched request. A new move needs a new key and fresh eligibility. Do not deduplicate distinct user actions by file hash.                                                                                                                                                             |

## Queued ordering simulation

The previous revision ran all 21 abstract traces through the build queue. This unchanged model begins with an eligible queued message. It does not cover idle moves, real network transfers or permission checks. B/0 means no commit. C/0 means admitted but paused. C/1 means one follow-up started. The send event binds the original attachment.

From the repository root, follow the queue status and formatting checks in AGENTS.md before running the model.

````sh
node scripts/build-queue.mjs --dev-wait --execution-timeout-ms 30000 --label lan-plan-model -- \
  timeout -k 30 15 node -e "$(sed -n '/^```js$/,/^```$/p' docs/plans/2026-12-30-lan-chat-files-backlog.md | sed '1d;$d')"
````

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
