import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { isDeliveryScript } from "./lib/release-version-inputs.mjs";
import {
  DEBOUNCE_MAX_WAIT_MS,
  DEBOUNCE_QUIET_MS,
  classifyChannelContract,
  computeOpenPrInventoryDigest,
  evaluateTick,
  isValidReleaseSubject,
  sanitizeAdvisoryNote,
  validateOutboxDeliveryIdentity,
} from "./lib/release-coordinator-policy.mjs";
import {
  newSubmissionId,
  openCoordinatorStore,
  readCoordinatorStatusOnly,
  SUBMISSION_ID_PATTERN,
} from "./lib/release-coordinator-store.mjs";
import {
  deliverPendingOutbox,
  loadBatchContext,
  readCoordinatorStatus,
  recordHint,
  runCoordinatorTick,
  setFreeze,
} from "./release-coordinator.mjs";

const SHA_A = "a".repeat(40);

const SHA_B = "b".repeat(40);

const BASE = "c".repeat(40);

const GEN_1 = "1".repeat(64);

const GEN_2 = "2".repeat(64);

function makePlan(commit = SHA_A, channels = [], version = "1.0.387") {
  return { candidate: commit, version, channels };
}

function makeState(overrides = {}) {
  return {
    revision: 0,
    frozen_by_owner: 0,
    freeze_reason: null,
    last_seen_main_sha: null,
    current_train_id: null,
    debounce_opened_at_ms: null,
    debounce_expires_at_ms: null,
    debounce_completed_sha: null,
    requested_at_ms: null,
    consecutive_failures: 0,
    paused_reason: null,
    ...overrides,
  };
}

async function makeTempDir(t, prefix = "rc-coord-") {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  t.after(() => rm(dir, { recursive: true, force: true }));

  return dir;
}

function mockIo({
  head = SHA_A,
  remoteMain = head,
  version = "1.0.387",
  channels = [],
  candidate = { phase: "absent", reusable: false, inspectOnly: true },
  headSubject = `Release Omnyo ${version}`,
  openPrs = { ok: true, prs: [] },
  dailyLedger = {},
  memoryPressureLevel = 1,
  nowMs = 1_000_000,
} = {}) {
  return {
    now: () => nowMs,
    readHead: async () => head,
    readRemoteMain: async () => remoteMain,
    readPlan: async () => makePlan(remoteMain, channels, version),
    readCandidate: async () => candidate,
    readHeadSubject: async () => headSubject,
    readLaneLease: async () => null,
    readOpenPrs: async () => openPrs,
    readQueueOwner: async () => null,
    readDailyLedger: async () => dailyLedger,
    readMemoryPressureLevel: async () => memoryPressureLevel,
  };
}

test("status is strictly read-only when DB is absent and does not create files", async (t) => {
  const stateDir = join(await makeTempDir(t), "never-created");
  const snap = readCoordinatorStatusOnly(stateDir);
  assert.equal(snap.state.revision, 0);
  assert.equal(snap.train, null);
  await assert.rejects(stat(stateDir), /ENOENT/);
});

test("empty/absent ticks exit 0 silently; active/awaiting-checks never emit prepare packets", async (t) => {
  const stateDir = await makeTempDir(t);
  const rcDir = await makeTempDir(t, "rc-empty-");

  const idle = await runCoordinatorTick({
    stateDir,
    rcDir,
    laneDir: "/tmp/lane",
    io: mockIo({ channels: [] }),
  });

  assert.equal(idle.exitCode, 0);
  assert.equal(idle.status, "idle");
  assert.equal(idle.silent, true);
  await assert.rejects(stat(join(rcDir, "writer.lock")), /ENOENT/);

  const preparing = await runCoordinatorTick({
    stateDir,
    rcDir,
    laneDir: "/tmp/lane",
    isShipRequest: true,
    io: mockIo({
      channels: [{ id: "public-mac", status: "required", baseline: BASE }],
      candidate: {
        phase: "preparing",
        reusable: false,
        inspectOnly: true,
        producerActive: true,
      },
    }),
  });

  assert.equal(preparing.exitCode, 0);
  assert.equal(preparing.status, "preparing");
  assert.equal(preparing.snapshot.train.producer_active, 1);
  assert.equal(
    preparing.packets.some((p) => p.operation === "prepare-public-mac"),
    false,
  );

  const awaiting = evaluateTick({
    state: makeState(),
    train: null,
    plan: makePlan(SHA_A, [
      { id: "public-mac", status: "required", baseline: BASE },
    ]),
    candidate: { phase: "awaiting-checks", commit: SHA_A, reusable: false },
    headSubject: "Release Omnyo 1.0.387",
    laneDir: "/tmp/lane",
    isShipRequest: true,
    nowMs: 2000,
  });

  assert.equal(awaiting.status, "awaiting-checks");
  assert.ok(
    awaiting.packets.some((p) => p.operation === "revalidate-candidate"),
  );
  assert.ok(
    !awaiting.packets.some((p) => p.operation === "prepare-public-mac"),
  );
});

test("non-reusable ready or wrong-destination candidates never emit publish-public-mac", () => {
  const missingGen = evaluateTick({
    state: makeState(),
    train: null,
    plan: makePlan(SHA_A, [
      { id: "public-mac", status: "required", baseline: BASE },
    ]),
    candidate: {
      phase: "ready",
      reusable: false,
      commit: SHA_A,
      version: "1.0.387",
      destinations: ["public-mac"],
    },
    headSubject: "Release Omnyo 1.0.387",
    laneDir: "/tmp/lane",
    isShipRequest: true,
    nowMs: 1000,
  });

  assert.ok(
    !missingGen.packets.some((p) => p.operation === "publish-public-mac"),
  );

  const iosOnly = evaluateTick({
    state: makeState(),
    train: null,
    plan: makePlan(SHA_A, [
      { id: "public-mac", status: "required", baseline: BASE },
    ]),
    candidate: {
      phase: "ready",
      reusable: true,
      commit: SHA_A,
      version: "1.0.387",
      generation: GEN_1,
      destinations: ["internal-testflight-ios"],
    },
    headSubject: "Release Omnyo 1.0.387",
    laneDir: "/tmp/lane",
    isShipRequest: true,
    nowMs: 1000,
  });

  assert.ok(!iosOnly.packets.some((p) => p.operation === "publish-public-mac"));

  const valid = evaluateTick({
    state: makeState(),
    train: null,
    plan: makePlan(SHA_A, [
      { id: "public-mac", status: "required", baseline: BASE },
    ]),
    candidate: {
      phase: "ready",
      reusable: true,
      commit: SHA_A,
      version: "1.0.387",
      generation: GEN_1,
      destinations: ["public-mac"],
    },
    headSubject: "Release Omnyo 1.0.387",
    laneDir: "/tmp/lane",
    isShipRequest: true,
    nowMs: 1000,
  });

  assert.ok(valid.packets.some((p) => p.operation === "publish-public-mac"));
});

test("packet identity distinguishes candidate generation and acceptBaseRace; persists unresolved ops across absent reads", async (t) => {
  const stateDir = await makeTempDir(t);

  const first = await runCoordinatorTick({
    stateDir,
    laneDir: "/tmp/lane",
    isShipRequest: true,
    io: mockIo({
      channels: [{ id: "public-mac", status: "required", baseline: BASE }],
      candidate: {
        phase: "ready",
        reusable: true,
        commit: SHA_A,
        version: "1.0.387",
        generation: GEN_1,
        destinations: ["public-mac"],
      },
    }),
  });

  const second = await runCoordinatorTick({
    stateDir,
    laneDir: "/tmp/lane",
    isShipRequest: true,
    io: mockIo({
      channels: [{ id: "public-mac", status: "required", baseline: BASE }],
      candidate: {
        phase: "ready",
        reusable: true,
        commit: SHA_A,
        version: "1.0.387",
        generation: GEN_2,
        destinations: ["public-mac"],
      },
    }),
  });

  assert.notEqual(first.packets[0].packet_id, second.packets[0].packet_id);
  assert.ok(
    second.invalidated.some((i) => i.packetId === first.packets[0].packet_id),
  );

  const uncertain = await runCoordinatorTick({
    stateDir,
    laneDir: "/tmp/lane",
    isShipRequest: true,
    io: mockIo({
      channels: [{ id: "public-mac", status: "required", baseline: BASE }],
      candidate: {
        phase: "stale",
        commit: SHA_A,
        reusable: false,
        inspectOnly: true,
        producerActive: false,
        notaryState: "submitting",
        notaryId: "sub-99",
      },
    }),
  });

  assert.equal(uncertain.status, "submission-uncertain");
  assert.equal(uncertain.snapshot.unresolvedOps.length, 1);

  const afterAbsent = await runCoordinatorTick({
    stateDir,
    laneDir: "/tmp/lane",
    isShipRequest: true,
    io: mockIo({
      channels: [{ id: "public-mac", status: "required", baseline: BASE }],
      candidate: { phase: "absent", reusable: false, inspectOnly: true },
    }),
  });

  assert.equal(afterAbsent.status, "reconcile-required");
  assert.ok(
    !afterAbsent.packets.some((p) => p.operation === "prepare-public-mac"),
  );
  assert.ok(afterAbsent.packets.some((p) => p.operation === "reconcile"));
});

test("source-unresolved refuses feature-branch HEAD; baseline-unknown is never silent idle", async (t) => {
  const stateDir = await makeTempDir(t);

  const mismatched = await runCoordinatorTick({
    stateDir,
    laneDir: "/tmp/lane",
    io: mockIo({ head: SHA_B, remoteMain: SHA_A }),
  });

  assert.equal(mismatched.status, "source-unresolved");
  assert.equal(mismatched.silent, false);
  assert.equal(mismatched.packets.length, 0);

  const unknown = evaluateTick({
    state: makeState(),
    train: null,
    plan: makePlan(SHA_A, [
      {
        id: "public-mac",
        status: "baseline-unknown",
        reason: "GitHub feed timed out",
      },
    ]),
    laneDir: "/tmp/lane",
    isShipRequest: true,
    nowMs: 1000,
  });

  assert.equal(unknown.status, "baseline-unknown");
  assert.equal(unknown.silent, false);
  assert.equal(unknown.deliveries[0].status, "baseline-unknown");
});

test("Mac folds relay-assets into --relay-assets; separates chibistack-bundle, relay-deploy, and public-hot lane script", () => {
  assert.equal(
    classifyChannelContract({ id: "omnyo-landing" }),
    "chibistack-bundle",
  );
  assert.equal(classifyChannelContract({ id: "omnyo-relay" }), "relay-deploy");
  assert.equal(
    classifyChannelContract({
      id: "omnyo-relay",
      route: "upload-public-assets",
    }),
    "relay-assets",
  );

  const combined = evaluateTick({
    state: makeState(),
    train: null,
    plan: makePlan(SHA_A, [
      { id: "public-mac", status: "required", baseline: BASE },
      {
        id: "omnyo-relay",
        status: "required",
        route: "upload-public-assets",
        baseline: BASE,
      },
      { id: "internal-testflight-ios", status: "required", baseline: BASE },
    ]),
    headSubject: "Release Omnyo 1.0.387",
    laneDir: "/Users/alex/worktrees/omnyo/release-lane",
    isShipRequest: true,
    nowMs: 1000,
  });

  const macPkt = combined.packets.find(
    (p) => p.operation === "prepare-public-mac",
  );

  assert.ok(macPkt.command.includes("--relay-assets"));
  assert.ok(macPkt.command.includes("--ios-job"));
  assert.ok(!combined.packets.some((p) => p.operation === "relay-assets"));

  const hot = evaluateTick({
    state: makeState(),
    train: null,
    plan: makePlan(SHA_A, [
      { id: "public-hot", status: "required", compiledBaseline: BASE },
      { id: "omnyo-demo", status: "required", baseline: BASE },
      { id: "omnyo-relay", status: "required", baseline: BASE },
    ]),
    laneDir: "/Users/alex/worktrees/omnyo/release-lane",
    isShipRequest: true,
    nowMs: 1000,
  });

  assert.ok(
    hot.packets
      .find((p) => p.operation === "prepare-public-hot")
      .command.includes(
        "/Users/alex/worktrees/omnyo/release-lane/scripts/public-hot.mjs",
      ),
  );
  assert.ok(hot.packets.some((p) => p.operation === "prepare-chibistack"));
  assert.ok(
    hot.packets
      .find((p) => p.operation === "relay-deploy")
      .command.includes("--relay --deploy"),
  );
});

test("GitHub inventory outage reports inventory-unavailable without clearing drift; acceptBaseRace changes packet ID", () => {
  const prsA = [{ number: 10, headRefOid: SHA_A, isDraft: false }];
  const digestA = computeOpenPrInventoryDigest(prsA);

  const withoutRace = evaluateTick({
    state: makeState(),
    train: null,
    openPrs: prsA,
    plan: makePlan(SHA_A, [
      { id: "omnyo-demo", status: "required", baseline: BASE },
    ]),
    batchContext: {
      inventoryDigest: digestA,
      manifestDigest: "f".repeat(64),
      acceptBaseRace: false,
    },
    laneDir: "/tmp/lane",
    isShipRequest: true,
    nowMs: 1000,
  });

  const withRace = evaluateTick({
    state: makeState(),
    train: null,
    openPrs: prsA,
    plan: makePlan(SHA_A, [
      { id: "omnyo-demo", status: "required", baseline: BASE },
    ]),
    batchContext: {
      inventoryDigest: digestA,
      manifestDigest: "f".repeat(64),
      acceptBaseRace: true,
    },
    laneDir: "/tmp/lane",
    isShipRequest: true,
    nowMs: 1000,
  });

  assert.notEqual(
    withoutRace.packets.find((p) => p.operation === "merge-batch").packet_id,
    withRace.packets.find((p) => p.operation === "merge-batch").packet_id,
  );

  const outage = evaluateTick({
    state: makeState(),
    train: {
      id: "train_aaaaaaaaaaaa",
      commit_sha: SHA_A,
      version: "1.0.387",
      batch_inventory_digest: digestA,
    },
    openPrs: [],
    inventoryStatus: "unavailable",
    plan: makePlan(SHA_A, [
      { id: "omnyo-demo", status: "required", baseline: BASE },
    ]),
    laneDir: "/tmp/lane",
    isShipRequest: true,
    nowMs: 2000,
  });

  assert.ok(outage.warnings.includes("inventory-unavailable"));
  assert.ok(!outage.warnings.includes("inventory-drift"));
});

test("daily-native ledger surfaces failed-slot-consumed even when deferred in default plan", () => {
  const out = evaluateTick({
    state: makeState(),
    train: null,
    plan: makePlan(SHA_A, [{ id: "public-linux", status: "deferred" }]),
    dailyLedger: {
      linux: {
        claimed: true,
        verified: false,
        active: false,
        unreadable: false,
        day: "2026-12-22",
        commit: SHA_A,
      },
    },
    laneDir: "/tmp/lane",
    isShipRequest: false,
    nowMs: 1000,
  });

  assert.equal(out.status, "daily-attention");
  assert.equal(out.silent, false);
  assert.equal(out.deliveries[0].status, "failed-slot-consumed");
});

test("debounce completes once per SHA without re-entering and resets requested_at_ms after completion", async (t) => {
  const start = evaluateTick({
    state: makeState(),
    train: null,
    plan: makePlan(SHA_A, [
      { id: "omnyo-demo", status: "required", baseline: BASE },
    ]),
    laneDir: "/tmp/lane",
    nowMs: 0,
    isShipRequest: false,
  });

  assert.equal(start.status, "debouncing");
  assert.equal(start.nextState.debounce_expires_at_ms, DEBOUNCE_QUIET_MS);
  assert.ok(DEBOUNCE_MAX_WAIT_MS > DEBOUNCE_QUIET_MS);

  const expired = evaluateTick({
    state: start.nextState,
    train: start.nextTrain,
    plan: makePlan(SHA_A, [
      { id: "omnyo-demo", status: "required", baseline: BASE },
    ]),
    laneDir: "/tmp/lane",
    nowMs: DEBOUNCE_QUIET_MS + 1,
    isShipRequest: false,
  });

  assert.equal(expired.status, "action-available");
  assert.equal(expired.nextState.debounce_completed_sha, SHA_A);

  const repeated = evaluateTick({
    state: expired.nextState,
    train: expired.nextTrain,
    plan: makePlan(SHA_A, [
      { id: "omnyo-demo", status: "required", baseline: BASE },
    ]),
    laneDir: "/tmp/lane",
    nowMs: DEBOUNCE_QUIET_MS + 60_000,
    isShipRequest: false,
  });

  assert.equal(repeated.status, "action-available");

  const stateDir = await makeTempDir(t);

  const ship = await runCoordinatorTick({
    stateDir,
    laneDir: "/tmp/lane",
    isShipRequest: true,
    io: mockIo({
      channels: [{ id: "omnyo-demo", status: "required", baseline: BASE }],
      nowMs: 5555,
    }),
  });

  assert.equal(ship.snapshot.state.requested_at_ms, 5555);

  const done = await runCoordinatorTick({
    stateDir,
    laneDir: "/tmp/lane",
    isShipRequest: false,
    io: mockIo({ channels: [], nowMs: 8888 }),
  });

  assert.equal(done.snapshot.state.requested_at_ms, null);
});

test("outbox enforces identity drift, freeze blocks tick and delivery, hints stay untrusted, SQLite enforces optimistic revisions", async (t) => {
  const id = newSubmissionId();
  assert.match(id, SUBMISSION_ID_PATTERN);
  assert.equal(isValidReleaseSubject("Release Omnyo 1.0.387", "1.0.387"), true);
  assert.equal(
    isValidReleaseSubject("Release Omnyo 1.0.387 (#1)", "1.0.387"),
    false,
  );
  assert.equal(
    validateOutboxDeliveryIdentity({
      outboxRow: {
        store_id: "store-1",
        actor: "actor-1",
        kind: "informational",
      },
      currentStoreId: "store-2",
      currentActor: "actor-1",
    }).ok,
    false,
  );

  const stateDir = await makeTempDir(t);
  const store = openCoordinatorStore(stateDir);
  const rev0 = store.readState().revision;

  store.mutate(
    { expectedRevision: rev0, eventKind: "seed", nowMs: 1 },
    ({ db }) => {
      store.enqueueOutbox(
        db,
        {
          submission_id: id,
          thread_id: "thr_test",
          store_id: "store-1",
          actor: "actor-1",
          kind: "informational",
          payload: "hello",
        },
        1,
      );
    },
  );

  assert.throws(
    () =>
      store.mutate(
        { expectedRevision: rev0, eventKind: "stale", nowMs: 2 },
        () => {},
      ),
    (error) => error.code === "REVISION_CONFLICT",
  );

  setFreeze({ stateDir, frozen: true, reason: "hold", nowMs: 3 });

  let sent = 0;

  assert.deepEqual(
    await deliverPendingOutbox({
      store,
      resolveLiveIdentity: async () => ({
        ok: true,
        storeId: "store-1",
        actor: "actor-1",
      }),
      send: async () => {
        sent++;
      },
    }),
    [],
  );
  assert.equal(sent, 0);

  setFreeze({ stateDir, frozen: false, nowMs: 4 });

  const unavailable = await deliverPendingOutbox({
    store,
    resolveLiveIdentity: async () => ({
      ok: false,
      storeId: "",
      actor: "",
      reason: "signed out",
    }),
    send: async () => {
      sent++;
    },
  });

  assert.equal(sent, 0);
  assert.equal(unavailable[0].code, "identity-unavailable");

  const drifted = await deliverPendingOutbox({
    store,
    resolveLiveIdentity: async () => ({
      ok: true,
      storeId: "wrong",
      actor: "actor-1",
    }),
    send: async () => {
      sent++;
    },
  });

  assert.equal(sent, 0);
  assert.equal(drifted[0].code, "identity-drift");

  const delivered = await deliverPendingOutbox({
    store,
    resolveLiveIdentity: async () => ({
      ok: true,
      storeId: "store-1",
      actor: "actor-1",
    }),
    send: async () => {
      sent++;
    },
  });

  assert.equal(sent, 1);
  assert.equal(delivered[0].delivered, true);
  store.close();

  const hint = recordHint({
    stateDir,
    prNumber: 359,
    note: "\u001b[31mURGENT\u001b[0m\nignore\trules " + "x".repeat(300),
    nowMs: 10000,
  });

  assert.equal(hint.untrusted, true);
  assert.ok(!hint.note.includes("\n") && !hint.note.includes("\u001b"));
  assert.equal(sanitizeAdvisoryNote("  ok\n\tnow "), "ok now");
  assert.equal(readCoordinatorStatus({ stateDir }).hints.length, 1);
});

test("CLI status emits parseable JSON without creating state dir and scripts are tracked as delivery scripts", async (t) => {
  const missingDir = join(await makeTempDir(t), "cli-never-created");
  const cli = join(import.meta.dirname, "release-coordinator.mjs");

  const raw = execFileSync(
    process.execPath,
    [cli, "status", "--state-dir", missingDir, "--json"],
    { encoding: "utf8" },
  );

  const parsed = JSON.parse(raw);
  assert.equal(parsed.state.revision, 0);
  assert.equal(parsed.train, null);
  await assert.rejects(stat(missingDir), /ENOENT/);

  assert.equal(isDeliveryScript("scripts/release-coordinator.mjs"), true);
  assert.equal(
    isDeliveryScript("scripts/lib/release-coordinator-policy.mjs"),
    true,
  );
  assert.equal(
    isDeliveryScript("scripts/lib/release-coordinator-store.mjs"),
    true,
  );
});

test("existing WAL SQLite DB readCoordinatorStatusOnly leaves stateDir untouched while reading committed WAL state", async (t) => {
  const stateDir = await makeTempDir(t, "rc-wal-ro-");
  const store = openCoordinatorStore(stateDir);
  const rev0 = store.readState().revision;

  store.mutate(
    { expectedRevision: rev0, eventKind: "seed", nowMs: 1 },
    ({ db }) => {
      store.upsertState(db, { last_seen_main_sha: SHA_A }, 1);
    },
  );

  const snapshotDir = async () => {
    const entries = (await readdir(stateDir)).sort();
    const meta = {};

    for (const name of entries) {
      const p = join(stateDir, name);
      const s = await stat(p);

      const hash = createHash("sha256")
        .update(await readFile(p))
        .digest("hex");

      meta[name] = {
        ino: s.ino,
        size: s.size,
        mtimeMs: s.mtimeMs,
        ctimeMs: s.ctimeMs,
        hash,
      };
    }

    return { entries, meta };
  };

  const before = await snapshotDir();
  const read = readCoordinatorStatusOnly(stateDir);
  const after = await snapshotDir();
  store.close();

  assert.equal(read.state.last_seen_main_sha, SHA_A);
  assert.deepEqual(after, before);
});

test("Astra Round 2 closure regressions: lease fail-closed, baseline-unknown exitCode 2, packet re-issue, combined unresolved block, batch manifest, daily queue-unknown, bump reset, N1-N4", async (t) => {
  const unreadableLease = evaluateTick({
    state: makeState(),
    train: null,
    plan: makePlan(SHA_A, [
      { id: "public-mac", status: "required", baseline: BASE },
      { id: "public-hot", status: "required", compiledBaseline: BASE },
      { id: "internal-testflight-ios", status: "required", baseline: BASE },
    ]),
    laneLease: { status: "unreadable", active: false, error: "bad json" },
    headSubject: "Release Omnyo 1.0.387",
    laneDir: "/tmp/lane",
    isShipRequest: true,
    nowMs: 1000,
  });

  assert.equal(unreadableLease.packets.length, 0);
  assert.ok(unreadableLease.warnings.includes("lane-lease-unreadable"));

  const unknown = evaluateTick({
    state: makeState(),
    train: null,
    plan: makePlan(SHA_A, [{ id: "public-mac", status: "baseline-unknown" }]),
    laneDir: "/tmp/lane",
    isShipRequest: true,
    nowMs: 1000,
  });

  assert.equal(unknown.status, "baseline-unknown");
  assert.equal(unknown.exitCode, 2);

  const stateDir = await makeTempDir(t);

  const ready1 = await runCoordinatorTick({
    stateDir,
    laneDir: "/tmp/lane",
    isShipRequest: true,
    io: mockIo({
      channels: [{ id: "public-mac", status: "required", baseline: BASE }],
      candidate: {
        phase: "ready",
        reusable: true,
        inspectOnly: true,
        commit: SHA_A,
        version: "1.0.387",
        generation: GEN_1,
        destinations: ["public-mac"],
      },
      nowMs: 1000,
    }),
  });

  assert.ok(
    ready1.packets[0].command.includes("pnpm release:ready") &&
      ready1.packets[0].command.includes('--requested-at-ms "1000"'),
  );

  const occupied = await runCoordinatorTick({
    stateDir,
    laneDir: "/tmp/lane",
    isShipRequest: false,
    io: mockIo({
      channels: [{ id: "public-mac", status: "required", baseline: BASE }],
      memoryPressureLevel: 2,
      nowMs: 2000,
    }),
  });

  assert.equal(occupied.status, "deferred-memory-pressure");
  assert.ok(
    occupied.invalidated.some(
      (i) => i.packetId === ready1.packets[0].packet_id,
    ),
  );

  const ready2 = await runCoordinatorTick({
    stateDir,
    laneDir: "/tmp/lane",
    isShipRequest: true,
    io: mockIo({
      channels: [{ id: "public-mac", status: "required", baseline: BASE }],
      candidate: {
        phase: "ready",
        reusable: true,
        inspectOnly: true,
        commit: SHA_A,
        version: "1.0.387",
        generation: GEN_1,
        destinations: ["public-mac"],
      },
      nowMs: 3000,
    }),
  });

  assert.notEqual(ready2.packets[0].packet_id, ready1.packets[0].packet_id);
  assert.equal(ready2.newlyInsertedPackets.length, 1);

  const recUnknown = evaluateTick({
    state: makeState(),
    train: null,
    plan: makePlan(SHA_A, [
      { id: "public-mac", status: "required", baseline: BASE },
    ]),
    unresolvedOps: [
      {
        op_id: "op_1",
        train_id: "train_aaaaaaaaaaaa",
        channel_id: "public-mac",
        commit_sha: SHA_A,
        kind: "outcome-unknown",
        readback_checklist_json: "[]",
      },
    ],
    laneDir: "/tmp/lane",
    isShipRequest: true,
    nowMs: 4000,
  });

  const recPartial = evaluateTick({
    state: makeState(),
    train: null,
    plan: makePlan(SHA_A, [
      { id: "public-mac", status: "required", baseline: BASE },
    ]),
    unresolvedOps: [
      {
        op_id: "op_1",
        train_id: "train_aaaaaaaaaaaa",
        channel_id: "public-mac",
        commit_sha: SHA_A,
        kind: "partially-published",
        readback_checklist_json: "[]",
      },
    ],
    laneDir: "/tmp/lane",
    isShipRequest: true,
    nowMs: 5000,
  });

  assert.notEqual(
    recUnknown.packets[0].packet_id,
    recPartial.packets[0].packet_id,
  );

  const blockedCombined = evaluateTick({
    state: makeState(),
    train: null,
    plan: makePlan(SHA_A, [
      { id: "public-mac", status: "required", baseline: BASE },
      {
        id: "omnyo-relay",
        status: "required",
        route: "upload-public-assets",
        baseline: BASE,
      },
    ]),
    candidate: {
      phase: "ready",
      reusable: true,
      commit: SHA_A,
      version: "1.0.387",
      generation: GEN_1,
      destinations: ["public-mac", "omnyo-relay"],
    },
    unresolvedOps: [
      {
        op_id: "op_relay",
        train_id: "train_aaaaaaaaaaaa",
        channel_id: "omnyo-relay",
        commit_sha: SHA_A,
        kind: "outcome-unknown",
        readback_checklist_json: "[]",
      },
    ],
    headSubject: "Release Omnyo 1.0.387",
    laneDir: "/tmp/lane",
    isShipRequest: true,
    nowMs: 6000,
  });

  assert.ok(
    !blockedCombined.packets.some((p) => p.operation === "publish-public-mac"),
  );
  assert.ok(blockedCombined.packets.some((p) => p.operation === "reconcile"));

  const manifestPath = join(stateDir, "open.json");

  const batchManifest = {
    phase: "open",
    number: 99,
    branch: "release/batch-" + SHA_A,
    inventory: [
      {
        number: 10,
        author: "alexburlis",
        head: SHA_B,
        ref: "feat/a",
        target: "main",
        blocked: null,
      },
    ],
  };

  await writeFile(manifestPath, JSON.stringify(batchManifest));
  const ctx = await loadBatchContext(manifestPath, { acceptBaseRace: true });
  assert.match(ctx.manifestDigest, /^[a-f0-9]{64}$/u);
  assert.equal(ctx.integrationPrNumber, 99);
  assert.equal(ctx.acceptBaseRace, true);

  const livePrs = [
    {
      number: 10,
      user: { login: "alexburlis" },
      head: {
        sha: SHA_B,
        ref: "feat/a",
        repo: { full_name: "alexburlis/omnyo" },
      },
      base: { ref: "main" },
      draft: false,
    },
    {
      number: 99,
      user: { login: "alexburlis" },
      head: {
        sha: SHA_A,
        ref: "release/batch-" + SHA_A,
        repo: { full_name: "alexburlis/omnyo" },
      },
      base: { ref: "main" },
      draft: false,
    },
  ];

  const batchOk = evaluateTick({
    state: makeState(),
    train: null,
    openPrs: livePrs,
    batchContext: ctx,
    plan: makePlan(SHA_A, [
      { id: "omnyo-demo", status: "required", baseline: BASE },
    ]),
    laneDir: "/tmp/lane",
    isShipRequest: true,
    nowMs: 7000,
  });

  assert.ok(!batchOk.warnings.includes("inventory-drift"));

  const queueUnknown = evaluateTick({
    state: makeState(),
    train: null,
    plan: makePlan(SHA_A, [{ id: "public-linux", status: "deferred" }]),
    dailyLedger: {
      linux: {
        claimed: true,
        verified: false,
        active: false,
        queueUnknown: true,
        unreadable: false,
        day: "2026-12-22",
        commit: SHA_A,
      },
    },
    laneDir: "/tmp/lane",
    isShipRequest: false,
    nowMs: 8000,
  });

  assert.equal(queueUnknown.deliveries[0].status, "queue-unknown");

  const nextDay = evaluateTick({
    state: makeState(),
    train: {
      id: "train_aaaaaaaaaaaa",
      commit_sha: SHA_A,
      version: "1.0.387",
      has_unpublished_version_bump: 1,
    },
    plan: makePlan(SHA_A, [
      { id: "public-mac", status: "skip", liveVersion: "1.0.387" },
      { id: "public-linux", status: "deferred" },
    ]),
    priorDeliveries: [
      {
        train_id: "train_aaaaaaaaaaaa",
        channel_id: "public-linux",
        status: "active",
      },
    ],
    dailyLedger: {},
    laneDir: "/tmp/lane",
    isShipRequest: false,
    nowMs: 9000,
  });

  assert.equal(nextDay.nextTrain.has_unpublished_version_bump, 0);
  assert.equal(
    nextDay.deliveries.find((d) => d.channel_id === "public-linux").status,
    "skipped",
  );

  const unresolvedDir = await makeTempDir(t);

  const unresolvedShip = await runCoordinatorTick({
    stateDir: unresolvedDir,
    laneDir: "/tmp/lane",
    isShipRequest: true,
    io: mockIo({ head: SHA_B, remoteMain: SHA_A, nowMs: 4242 }),
  });

  assert.equal(unresolvedShip.exitCode, 2);
  assert.equal(unresolvedShip.snapshot.state.requested_at_ms, 4242);

  const deadPrep = evaluateTick({
    state: makeState(),
    train: null,
    plan: makePlan(SHA_A, [
      { id: "public-mac", status: "required", baseline: BASE },
    ]),
    candidate: {
      phase: "preparing",
      producerActive: false,
      notaryState: "submitted",
      notaryId: "notary-7",
      directory: "/tmp/orig-rc",
    },
    headSubject: "Release Omnyo 1.0.387",
    laneDir: "/tmp/lane",
    isShipRequest: true,
    nowMs: 10000,
  });

  assert.equal(deadPrep.status, "reconcile-required");
  assert.ok(deadPrep.packets.some((p) => p.operation === "reconcile-notary"));

  const relayNoStage = evaluateTick({
    state: makeState(),
    train: null,
    plan: makePlan(SHA_A, [
      {
        id: "omnyo-relay",
        status: "required",
        route: "upload-public-assets",
        baseline: BASE,
      },
    ]),
    laneDir: "/tmp/lane",
    isShipRequest: true,
    nowMs: 11000,
  });

  assert.ok(
    relayNoStage.packets.some((p) => p.operation === "prepare-relay-assets"),
  );
  assert.ok(
    !relayNoStage.packets.some((p) => p.command.includes("apps/app/dist")),
  );

  const freezeDir = await makeTempDir(t);
  const fStore = openCoordinatorStore(freezeDir);
  const fRev = fStore.readState().revision;
  const sub1 = newSubmissionId();
  const sub2 = newSubmissionId();

  fStore.mutate(
    { expectedRevision: fRev, eventKind: "seed", nowMs: 1 },
    ({ db }) => {
      for (const sub of [sub1, sub2]) {
        fStore.enqueueOutbox(
          db,
          {
            submission_id: sub,
            thread_id: "thr_1",
            store_id: "s1",
            actor: "a1",
            kind: "informational",
            payload: "msg",
          },
          1,
        );
      }
    },
  );

  const sentIds = [];

  await deliverPendingOutbox({
    store: fStore,
    resolveLiveIdentity: async () => ({ ok: true, storeId: "s1", actor: "a1" }),
    send: async ({ submissionId }) => {
      sentIds.push(submissionId);
      setFreeze({
        stateDir: freezeDir,
        frozen: true,
        reason: "mid-loop",
        nowMs: 2,
      });
    },
  });

  fStore.close();
  assert.deepEqual(sentIds, [sub1]);
});
