# LAN chat files · first-release checks

[Implementation plan](2026-12-30-lan-chat-files.md) · [Deferred coverage](2026-12-30-lan-chat-files-backlog.md)

These **46 planned acceptance cases** retain their original IDs. Use synthetic data, mock providers and approved test machines. A is the donor, H the coordinator, B the current execution host and C the destination. Verify file contents, durable state, actual network route and provider calls. A successful UI message alone cannot prove delivery.

## LAN and provider routing

| ID  | Exercise                                                                                                                                                                                   | Expected result                                                                                                                                                                           |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1  | Ethernet A, Wi-Fi B, same reachable subnet. Then isolate clients on the access point.                                                                                                      | Verify direct payload with zero Connect body bytes. Isolation pauses managed bytes. A provider call can use Connect only before any uncertain write and within its own limit.             |
| R2  | Two NICs, stale DHCP address now owned by a different machine, wrong certificate or redirected probe                                                                                       | No body or credential leaves for that address. Other eligible route remains usable.                                                                                                       |
| R3  | Deny local network access, close firewall, sleep, wake on VPN or change networks during probe                                                                                              | Ignore stale probes. Recheck on network change. Preserve manual settings. A blocked file leg waits for LAN and never switches to relay.                                                   |
| R4  | Old daemon, disabled LAN, held handoff, retired session, `serverMove`, host removal or re-enrollment                                                                                       | Restricted LAN never uses `MACHINE_DIRECT_ORIGIN` so old daemons keep Connect control. No new grants on obsolete/moving sessions. Unsupported large transfers fail visibly before upload. |
| R5  | Provider fails before body, after first byte, after response headers or during streaming                                                                                                   | Retry only if no request was written. Reconcile ambiguous outcomes. No duplicate generation, tool action or charge.                                                                       |
| R6  | Test /v1/messages, responses, compact and history patches below, at and above their actual tunnel and decoder limits using local mocks. Include an oversized history request with no file. | Verify the provider allowlist, history patch behavior and safe fallback. Reject known oversize bodies before sending. No live model or paid request.                                      |

## Stream integrity and privacy

| ID  | Exercise                                                                                                                                                                      | Expected result                                                                                                                                                                               |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1  | 0 bytes, 1 byte, checkpoint minus one, exact checkpoint, checkpoint plus one, 25 and 35 MiB boundaries, 150 MiB and 10 GiB                                                    | Keep empty attachment rejection. No truncation, integer wrap, full-file buffering or accidental legacy cap changes. Measure requests per leg as well as bytes.                                |
| F2  | Drop identical names, duplicate bytes, Unicode equivalents, long names, case variants, files without extensions                                                               | Keep distinct ordered items with safe unique storage. No unintended overwrites or digest-based disclosure.                                                                                    |
| F3  | Directory, link escaping root, destination swapped during write, inaccessible selection, cloud placeholder unavailable                                                        | Never recursively ingest or write outside allowed storage. Report item and recovery action. Do not remove the original.                                                                       |
| F4  | Modify, truncate, replace with same-length content or unlink the source during a stream or between attempts                                                                   | Detect revision or digest mismatch. A matching verified snapshot is unaffected. Re-selection cannot continue a different version.                                                             |
| F5  | Reconnect at a stale offset, overlap, gap or corrupted prefix. Truncate, corrupt or exceed the declared stream length. Repeat final acknowledgement.                          | Trust only the verified durable prefix. Reject conflicting data and wrong digests. Never append twice or publish more than one file for a transfer.                                           |
| F6  | Kill receiver before flush, after flush, after checkpoint, after rename and before final acknowledgement                                                                      | Never advertise unflushed progress. Reconcile a renamed file against the expected digest. Recover one attachment and one message for a retried submission.                                    |
| F7  | Source app restarts without a readable selection, disk fills mid-write or quota changes while paused                                                                          | Preserve verified bytes, request re-selection or space, then resume after reauthorization. No infinite retries.                                                                               |
| F8  | Concurrent files with slow disk and saturated network, then cancel one                                                                                                        | Memory follows bounded stream buffers. Other items finish, controls respond and cleanup touches only cancelled staging.                                                                       |
| F9  | Another account, team viewer, agent, wrong project, stale session or expired grant attempts to read, share, preview, move, upload or resume an owner file. Revoke mid-stream. | Deny unauthorized actions without leaking names, contents or digests. Stop further transfer and publication on revocation. No inline HTML or SVG. Check legacy lookup and public preview too. |

## Desktop composer

| ID  | Exercise                                                                                                    | Expected result                                                                                                                              |
| --- | ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| U1  | Mixed local and remote items, paste, file picker, native drop, duplicate names, undo and redo during upload | Preserve ordering, captions and image anchors. No stale item returns to a different draft.                                                   |
| U2  | Send twice while transferring. One file fails. Retry then restore after app restart.                        | No partial or duplicate turn. Preserve draft and successful items. Resume or ask for missing input.                                          |
| U3  | Change chat, project, provider or selected target while native resolution or completion is pending          | Reject stale result. No spill into another draft. New target receives bytes only after a fresh decision.                                     |
| U4  | Large movie, oversized image, supported image and filename containing instruction-like text                 | Normal image semantics where supported. Others become file references. Never interpret names as commands or inject media into prior history. |
| U5  | Open a public link, fork, archive, clear context or delete while a transfer is active                       | No implicit access grant. Clear excludes old files from the next move. Cleanup respects other live bindings and cancels revoked work.        |

## Idle moves and recovery

Use an eligible personal chat with an empty queue, reachable B and C and verified files as the control. Repeat workspace cases with a registered checkout. Inspect the machine pin, staging, queue, visible history, provider session and start count. Every move itself must produce **zero agent turns**. The first message may start one turn after normal admission.

| ID  | Exercise                                                                                                                                                                                                                       | Expected result                                                                                                                                                                                                              |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| I01 | Empty idle chat, overflow plugin off, no overflow route, C has zero free agent slots                                                                                                                                           | Move succeeds without a queue row or slot. C stays idle. A later Send waits for capacity on C.                                                                                                                               |
| I02 | Valid machine pin on B, corrupt pin metadata, same-host choice or stale expected B                                                                                                                                             | Allow explicit reassignment of a valid preference. Fail closed on corruption. A same-host choice makes no change. Refresh stale state.                                                                                       |
| I03 | Non-owner, shared viewer, agent, plugin or forged initiator requests list, prepare, inspect, cancel or retry                                                                                                                   | Refuse unauthorized operations without revealing private file or machine details. Grant no automatic transfer permission.                                                                                                    |
| I04 | Active, stopping, errored, archived, deleted, hidden, child, imported, native-only or otherwise unsupported chat                                                                                                               | No idle claim. Explain the current state where authorized. Never interrupt a running turn.                                                                                                                                   |
| I05 | Future, failed, held or claimed queue row, explicit resume, unresolved tool approval, compaction, pending delivery or background work                                                                                          | Defer or refuse, preserving queue ownership. Do not manufacture a concurrency hold or cancel legitimate work.                                                                                                                |
| I06 | Two clients choose different targets. Same move retried with identical input, then with changed scope                                                                                                                          | One winner. Return the prior result for an exact retry. Reject a reused key with different inputs, including after restart.                                                                                                  |
| I07 | Send, scheduled enqueue, automation or resume races the idle claim. Another client sends from the old view after commit                                                                                                        | Whichever transaction wins fences the other. Preserve the draft or queued work. No accidental local dispatch or duplicate turn.                                                                                              |
| I08 | User types during preparation or has a draft with a local path, upload, mention or image anchor                                                                                                                                | Keep the unsent draft with its editor. Revalidate each item on C before Send. Request reattachment for inaccessible inputs. Never auto-send.                                                                                 |
| I09 | C disconnects, changes session, becomes unavailable, loses execution access or cannot support the chosen provider, profile, options or permission mode                                                                         | Stop before commit. Keep B. Show the actionable reason. No provider substitution, login, escalation or new paid feature.                                                                                                     |
| I10 | Sleep donor-only A after upload. Sleep B for a fully portable personal chat, then repeat with uncertain work or a source dependency. Disconnect H before or after commit.                                                      | A is dispensable. Allow B asleep only with complete inputs, verified idle state and enforceable rejection of stale execution on reconnect. Otherwise wait for B. Reconcile with H before declaring the result.               |
| I11 | Change source, edits policy or copy permission during staging. Try a dirty or conflicted checkout, changed tree, unsafe link, unavailable setup shell, failed hook, unreadable sandbox and a second hop from a temporary copy. | Apply existing checkout and copy guards. Fail before commit and preserve B. No workspace overwrite, setup replay on an unknown result, implicit folder copy or unsupported return.                                           |
| I12 | Required file missing, wrong digest, local-only dependency, disk full or LAN down on either leg                                                                                                                                | Identify the dependency. Offer reattachment, space recovery, LAN retry or cancellation. No silent relay or filename substitution.                                                                                            |
| I13 | Interrupted transfer, lost acknowledgement, expired preparation or restart while staging                                                                                                                                       | Recheck the operation and resume a verified prefix only with renewed authorization. Expire stale operations back to B and ignore late completions.                                                                           |
| I14 | Cancel just before commit, concurrently with commit or after success                                                                                                                                                           | The durable winner decides. Before commit B and its pin survive. After commit C remains current. A late Cancel cannot undo success.                                                                                          |
| I15 | Delete, archive, clear, revoke access or change settings between staging and commit                                                                                                                                            | Revalidate at publication and abort stale work. Respect deletion and revocation. Never resurrect a chat, file grant or old context during cleanup.                                                                           |
| I16 | Crash before the transaction, after commit before acknowledgement, or before broadcasting the placement update                                                                                                                 | Recover from the recorded state. Either B is unchanged or C is the sole current host. Refresh clients without replaying the move or waking a provider.                                                                       |
| I17 | Empty chat, explicit clear, inaccessible history or over-limit history                                                                                                                                                         | Allow a verified empty context. Exclude cleared files and history. Block missing or excessive required context with a specific reason. Do not truncate.                                                                      |
| I18 | File evicted, C offline, provider unavailable or permission withdrawn after commit but before first Send                                                                                                                       | Remain assigned to C. Rehydrate authorized files or pause with an explanation. No fallback to B and no lost handoff.                                                                                                         |
| I19 | First Send contains a file or mention, fails before submission, times out after possible acceptance or is retried twice                                                                                                        | Validate references on C. Preserve handoff until acceptance. Reconcile uncertain delivery using the same request ID. No start on refusal. At most one successful start for the same input.                                   |
| I20 | Owner clears context or moves C → D before the first Send                                                                                                                                                                      | A clear invalidates old context. A permitted second move supersedes the first handoff only after commit. Failure leaves C ready with its original handoff.                                                                   |
| I21 | Old client, coordinator or worker, feature disabled mid-move, or rollback after commit                                                                                                                                         | Hide unsupported entry points and reject unsafe mutations. Drain or cancel precommit work. Retain status and pending handoff readers until all admitted work is resolved.                                                    |
| I22 | Try ordinary queued and automatic moves with the plugin disabled or no grant. Then enable a valid route and add a managed input, active managed history or a pending first turn.                                               | Keep legacy behavior for ordinary inputs. Block unsupported relocation during listing, admission and final dispatch even for a text-only follow-up. Preserve queue ownership and check zero file bytes sent to another host. |

## Files across machines

| ID  | Exercise                                                                                                                                     | Expected result                                                                                                                                   |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| M7  | C contains an unrelated file at the same path or an edited cached copy. Replace the storage directory between visits.                        | Revalidate and stage independently. No path substitution, wrong file, overwrite or automatic reverse sync.                                        |
| M8  | C sandbox cannot read the final file, or H loses the only snapshot                                                                           | Fail closed with named item and repair path. Do not start a blind turn or rely on text history.                                                   |
| M9  | Cleanup races an active move. Detach the last reference in a different thread. Exercise legacy attachment cleanup and coordinator migration. | Protect active and referenced originals. Delete only unreferenced owned bytes. Include durable originals in a migration or stop before switching. |
| M10 | Drop a large file before choosing a machine, then change the target before submission. Try a client that cannot decode the reference.        | Wait for a supported choice. Revalidate the target at submission. No premature grant, redirected upload or silent reference loss.                 |

## Idle ordering simulation

The previous revision ran all 15 traces through the build queue. This unchanged model checks decision order only. It models one owner attempt, a competing Send and the first-turn history marker. The result gives the authoritative host, number of starts and handoff state. A crash drops volatile readiness. An uncertain start must never be replayed. The model cannot verify actual storage, connectivity or provider delivery.

From the repository root, follow the queue status and formatting checks in AGENTS.md before running the model.

````sh
node scripts/build-queue.mjs --dev-wait --execution-timeout-ms 30000 --label idle-move-model -- timeout -k 30 15 node -e "$(sed -n '/^```mjs$/,/^```$/p' docs/plans/2026-12-30-lan-chat-files-checks.md | sed '1d;$d')"
````

```mjs
function idleTrace(events) {
  let host = "B",
    phase = "idle",
    ready = false,
    allowed = true;
  let handoff = "none",
    starts = 0,
    capacity = true;
  for (const event of events.split(" ")) {
    switch (event) {
      case "claim":
        if (phase === "idle" && host === "B" && allowed) phase = "moving";
        break;
      case "verify":
        if (phase === "moving" && allowed) ready = true;
        break;
      case "revoke":
        allowed = false;
        break;
      case "crash":
        ready = false;
        break;
      case "cancel":
      case "expire":
        if (phase === "moving") phase = "aborted";
        break;
      case "commit":
        if (phase === "moving" && allowed && ready) {
          host = "C";
          phase = "idle";
          handoff = "pending";
        }
        break;
      case "full":
        capacity = false;
        break;
      case "free":
        capacity = true;
        break;
      case "send":
        if (phase === "idle" && allowed) phase = "queued";
        break;
      case "dispatch":
        if (phase === "queued" && capacity && allowed) {
          phase = "started";
          starts++;
          if (host === "C") handoff = "uncertain";
        }
        break;
      case "confirm":
        if (handoff === "uncertain") handoff = "consumed";
        break;
      default:
        throw Error(event);
    }
    if (starts > 1 || (starts && phase !== "started"))
      throw Error("unsafe start");
  }
  return [host, starts, handoff].join("/");
}
const move = "claim verify commit";
const idleCases = [
  [move, "C/0/pending"],
  ["claim commit", "B/0/none"],
  ["claim verify revoke commit", "B/0/none"],
  ["claim verify cancel commit", "B/0/none"],
  ["claim verify expire verify commit", "B/0/none"],
  ["claim verify crash commit", "B/0/none"],
  ["claim verify crash verify commit", "C/0/pending"],
  [move + " crash commit cancel", "C/0/pending"],
  ["claim send verify commit dispatch", "C/0/pending"],
  ["send claim verify commit dispatch", "B/1/none"],
  ["full " + move + " send dispatch", "C/0/pending"],
  ["full " + move + " send dispatch free dispatch confirm", "C/1/consumed"],
  [move + " revoke send dispatch", "C/0/pending"],
  [move + " send dispatch crash dispatch", "C/1/uncertain"],
  [move + " send dispatch crash confirm confirm dispatch", "C/1/consumed"],
];
for (const [events, expected] of idleCases) {
  if (idleTrace(events) !== expected) throw Error(events);
}
console.log(idleCases.length + " idle move traces passed");
```
