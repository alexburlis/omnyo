import { randomBytes } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export const SUBMISSION_ID_PATTERN = /^sub_[a-f0-9]{32}$/u;

export function defaultStateDir(home = homedir()) {
  return join(
    home,
    "Library",
    "Application Support",
    "omnyo-private-releases",
    "release-coordinator",
  );
}

export function newSubmissionId() {
  return "sub_" + randomBytes(16).toString("hex");
}

function emptySnapshot() {
  return {
    state: {
      id: 1,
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
      updated_at_ms: 0,
    },
    train: null,
    deliveries: [],
    packets: [],
    unresolvedOps: [],
    pendingOutbox: [],
    hints: [],
    recentEvents: [],
  };
}

function initSchema(db, nowMs) {
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS coordinator_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      revision INTEGER NOT NULL,
      frozen_by_owner INTEGER NOT NULL DEFAULT 0,
      freeze_reason TEXT,
      last_seen_main_sha TEXT,
      current_train_id TEXT,
      debounce_opened_at_ms INTEGER,
      debounce_expires_at_ms INTEGER,
      debounce_completed_sha TEXT,
      requested_at_ms INTEGER,
      consecutive_failures INTEGER NOT NULL DEFAULT 0,
      paused_reason TEXT,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS trains (
      id TEXT PRIMARY KEY,
      commit_sha TEXT,
      version TEXT,
      intake_phase TEXT NOT NULL,
      candidate_phase TEXT NOT NULL,
      has_unpublished_version_bump INTEGER NOT NULL DEFAULT 0,
      release_subject_valid INTEGER NOT NULL DEFAULT 0,
      batch_inventory_digest TEXT,
      batch_manifest_digest TEXT,
      notary_state TEXT,
      notary_id TEXT,
      producer_active INTEGER NOT NULL DEFAULT 0,
      lane_lease_json TEXT,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS channel_deliveries (
      train_id TEXT NOT NULL,
      channel_id TEXT NOT NULL,
      contract_kind TEXT NOT NULL,
      status TEXT NOT NULL,
      baseline TEXT,
      live_version TEXT,
      approved_digest TEXT,
      provider_ref_json TEXT,
      readback_checklist_json TEXT,
      reason TEXT,
      updated_at_ms INTEGER NOT NULL,
      PRIMARY KEY (train_id, channel_id)
    );

    CREATE TABLE IF NOT EXISTS option_a_packets (
      packet_id TEXT PRIMARY KEY,
      train_id TEXT NOT NULL,
      operation TEXT NOT NULL,
      commit_sha TEXT,
      version TEXT,
      plan_digest TEXT,
      artifact_digest TEXT,
      destinations_json TEXT,
      accept_base_race INTEGER NOT NULL DEFAULT 0,
      command TEXT NOT NULL,
      summary TEXT NOT NULL,
      approval_mode TEXT NOT NULL DEFAULT 'interactive-owner',
      invalidated_reason TEXT,
      created_at_ms INTEGER NOT NULL,
      invalidated_at_ms INTEGER
    );

    CREATE TABLE IF NOT EXISTS unresolved_ops (
      op_id TEXT PRIMARY KEY,
      train_id TEXT NOT NULL,
      channel_id TEXT NOT NULL,
      commit_sha TEXT,
      version TEXT,
      kind TEXT NOT NULL,
      approved_digest TEXT,
      provider_ref_json TEXT,
      readback_checklist_json TEXT,
      created_at_ms INTEGER NOT NULL,
      resolved_at_ms INTEGER,
      resolved_reason TEXT
    );

    CREATE TABLE IF NOT EXISTS outbox (
      submission_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      store_id TEXT NOT NULL,
      actor TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'informational',
      payload TEXT NOT NULL,
      packet_ids_json TEXT,
      state TEXT NOT NULL DEFAULT 'pending',
      attempts INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      created_at_ms INTEGER NOT NULL,
      delivered_at_ms INTEGER
    );

    CREATE TABLE IF NOT EXISTS advisory_hints (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      pr_number INTEGER,
      note TEXT NOT NULL,
      untrusted INTEGER NOT NULL DEFAULT 1,
      created_at_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS events (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      revision INTEGER NOT NULL,
      kind TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_at_ms INTEGER NOT NULL
    );
  `);

  const outboxCols = db
    .prepare("PRAGMA table_info(outbox)")
    .all()
    .map((c) => c.name);

  if (!outboxCols.includes("packet_ids_json")) {
    db.exec("ALTER TABLE outbox ADD COLUMN packet_ids_json TEXT");
  }

  db.prepare(
    `INSERT OR IGNORE INTO coordinator_state (
      id, revision, frozen_by_owner, consecutive_failures, updated_at_ms
    ) VALUES (1, 0, 0, 0, ?)`,
  ).run(nowMs);
}

function revisionConflict(expected, actual) {
  return Object.assign(
    new Error(
      `Coordinator revision conflict: expected ${expected}, found ${actual}`,
    ),
    { code: "REVISION_CONFLICT", expected, actual },
  );
}

function readSnapshotFromDb(db) {
  db.exec("BEGIN");

  try {
    const state = db
      .prepare("SELECT * FROM coordinator_state WHERE id = 1")
      .get();

    const train = state?.current_train_id
      ? (db
          .prepare("SELECT * FROM trains WHERE id = ?")
          .get(state.current_train_id) ?? null)
      : null;

    const deliveries = train?.id
      ? db
          .prepare(
            "SELECT * FROM channel_deliveries WHERE train_id = ? ORDER BY channel_id",
          )
          .all(train.id)
      : [];

    const packets = train?.id
      ? db
          .prepare(
            "SELECT * FROM option_a_packets WHERE train_id = ? ORDER BY created_at_ms DESC",
          )
          .all(train.id)
      : [];

    const unresolvedOps = db
      .prepare(
        "SELECT * FROM unresolved_ops WHERE resolved_at_ms IS NULL ORDER BY created_at_ms ASC",
      )
      .all();

    const pendingOutbox = db
      .prepare(
        "SELECT * FROM outbox WHERE state = 'pending' ORDER BY created_at_ms ASC",
      )
      .all();

    const hints = db
      .prepare("SELECT * FROM advisory_hints ORDER BY id DESC LIMIT 20")
      .all();

    const recentEvents = db
      .prepare("SELECT * FROM events ORDER BY seq DESC LIMIT 25")
      .all();

    db.exec("COMMIT");

    return {
      state,
      train,
      deliveries,
      packets,
      unresolvedOps,
      pendingOutbox,
      hints,
      recentEvents,
    };
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {}

    throw error;
  }
}

export function readCoordinatorStatusOnly(stateDir = defaultStateDir()) {
  const dbPath = join(stateDir, "coordinator.sqlite");

  if (!existsSync(dbPath)) {
    return emptySnapshot();
  }

  const walPath = dbPath + "-wal";

  for (let attempt = 0; attempt < 3; attempt++) {
    const beforeDb = statSync(dbPath);
    const beforeWal = existsSync(walPath) ? statSync(walPath) : null;
    const tempDir = mkdtempSync(join(tmpdir(), "omnyo-rc-ro-"));
    chmodSync(tempDir, 0o700);

    try {
      const tmpDb = join(tempDir, "coordinator.sqlite");
      copyFileSync(dbPath, tmpDb);

      if (beforeWal) {
        copyFileSync(walPath, tmpDb + "-wal");
      }

      const afterDb = statSync(dbPath);
      const afterWal = existsSync(walPath) ? statSync(walPath) : null;

      const stable =
        afterDb.size === beforeDb.size &&
        afterDb.mtimeMs === beforeDb.mtimeMs &&
        (afterWal?.size ?? null) === (beforeWal?.size ?? null) &&
        (afterWal?.mtimeMs ?? null) === (beforeWal?.mtimeMs ?? null);

      if (!stable && attempt < 2) {
        continue;
      }

      const db = new DatabaseSync(tmpDb);

      try {
        return readSnapshotFromDb(db);
      } finally {
        db.close();
      }
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  }

  throw new Error("Could not read a stable coordinator snapshot");
}

export function openCoordinatorStore(stateDir = defaultStateDir()) {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const dbPath = join(stateDir, "coordinator.sqlite");
  const db = new DatabaseSync(dbPath);

  try {
    initSchema(db, Date.now());
    chmodSync(dbPath, 0o600);
  } catch (error) {
    try {
      db.close();
    } catch {}

    throw error;
  }

  function readState() {
    return db.prepare("SELECT * FROM coordinator_state WHERE id = 1").get();
  }

  function readCurrentTrain() {
    const state = readState();

    if (!state?.current_train_id) return null;

    return (
      db
        .prepare("SELECT * FROM trains WHERE id = ?")
        .get(state.current_train_id) ?? null
    );
  }

  function readDeliveries(trainId) {
    if (!trainId) return [];

    return db
      .prepare(
        "SELECT * FROM channel_deliveries WHERE train_id = ? ORDER BY channel_id",
      )
      .all(trainId);
  }

  function readPackets(trainId = null, { includeInvalidated = true } = {}) {
    if (trainId && includeInvalidated) {
      return db
        .prepare(
          "SELECT * FROM option_a_packets WHERE train_id = ? ORDER BY created_at_ms DESC",
        )
        .all(trainId);
    }

    if (trainId) {
      return db
        .prepare(
          "SELECT * FROM option_a_packets WHERE train_id = ? AND invalidated_reason IS NULL ORDER BY created_at_ms DESC",
        )
        .all(trainId);
    }

    if (includeInvalidated) {
      return db
        .prepare("SELECT * FROM option_a_packets ORDER BY created_at_ms DESC")
        .all();
    }

    return db
      .prepare(
        "SELECT * FROM option_a_packets WHERE invalidated_reason IS NULL ORDER BY created_at_ms DESC",
      )
      .all();
  }

  function readUnresolvedOps() {
    return db
      .prepare(
        "SELECT * FROM unresolved_ops WHERE resolved_at_ms IS NULL ORDER BY created_at_ms ASC",
      )
      .all();
  }

  function readPendingOutbox() {
    return db
      .prepare(
        "SELECT * FROM outbox WHERE state = 'pending' ORDER BY created_at_ms ASC",
      )
      .all();
  }

  function readHints(limit = 20) {
    return db
      .prepare("SELECT * FROM advisory_hints ORDER BY id DESC LIMIT ?")
      .all(limit);
  }

  function readEvents(limit = 50) {
    return db
      .prepare("SELECT * FROM events ORDER BY seq DESC LIMIT ?")
      .all(limit);
  }

  function mutate(
    { expectedRevision, eventKind, eventPayload = {}, nowMs = Date.now() },
    fn,
  ) {
    db.exec("BEGIN IMMEDIATE");

    try {
      const current = readState();

      if (
        expectedRevision !== undefined &&
        current.revision !== expectedRevision
      ) {
        throw revisionConflict(expectedRevision, current.revision);
      }

      const nextRevision = current.revision + 1;
      const result = fn({ db, state: current, nextRevision, nowMs });

      db.prepare(
        "UPDATE coordinator_state SET revision = ?, updated_at_ms = ? WHERE id = 1",
      ).run(nextRevision, nowMs);

      db.prepare(
        "INSERT INTO events (revision, kind, payload_json, created_at_ms) VALUES (?, ?, ?, ?)",
      ).run(nextRevision, eventKind, JSON.stringify(eventPayload), nowMs);

      db.exec("COMMIT");

      return { revision: nextRevision, result };
    } catch (error) {
      try {
        db.exec("ROLLBACK");
      } catch {}

      throw error;
    }
  }

  function upsertState(txDb, patch, nowMs) {
    const allowed = [
      "frozen_by_owner",
      "freeze_reason",
      "last_seen_main_sha",
      "current_train_id",
      "debounce_opened_at_ms",
      "debounce_expires_at_ms",
      "debounce_completed_sha",
      "requested_at_ms",
      "consecutive_failures",
      "paused_reason",
    ];

    const entries = Object.entries(patch).filter(([key]) =>
      allowed.includes(key),
    );

    if (!entries.length) return;
    const setSql = entries.map(([key]) => `${key} = ?`).join(", ");
    const values = entries.map(([, value]) => value ?? null);
    txDb
      .prepare(
        `UPDATE coordinator_state SET ${setSql}, updated_at_ms = ? WHERE id = 1`,
      )
      .run(...values, nowMs);
  }

  function upsertTrain(txDb, train, nowMs) {
    txDb
      .prepare(
        `INSERT INTO trains (
          id, commit_sha, version, intake_phase, candidate_phase,
          has_unpublished_version_bump, release_subject_valid,
          batch_inventory_digest, batch_manifest_digest,
          notary_state, notary_id, producer_active, lane_lease_json, updated_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          commit_sha = excluded.commit_sha,
          version = excluded.version,
          intake_phase = excluded.intake_phase,
          candidate_phase = excluded.candidate_phase,
          has_unpublished_version_bump = excluded.has_unpublished_version_bump,
          release_subject_valid = excluded.release_subject_valid,
          batch_inventory_digest = excluded.batch_inventory_digest,
          batch_manifest_digest = excluded.batch_manifest_digest,
          notary_state = excluded.notary_state,
          notary_id = excluded.notary_id,
          producer_active = excluded.producer_active,
          lane_lease_json = excluded.lane_lease_json,
          updated_at_ms = excluded.updated_at_ms`,
      )
      .run(
        train.id,
        train.commit_sha ?? null,
        train.version ?? null,
        train.intake_phase,
        train.candidate_phase,
        train.has_unpublished_version_bump ? 1 : 0,
        train.release_subject_valid ? 1 : 0,
        train.batch_inventory_digest ?? null,
        train.batch_manifest_digest ?? null,
        train.notary_state ?? null,
        train.notary_id ?? null,
        train.producer_active ? 1 : 0,
        train.lane_lease_json ?? null,
        nowMs,
      );
  }

  function upsertDelivery(txDb, delivery, nowMs) {
    txDb
      .prepare(
        `INSERT INTO channel_deliveries (
          train_id, channel_id, contract_kind, status, baseline, live_version,
          approved_digest, provider_ref_json, readback_checklist_json, reason, updated_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(train_id, channel_id) DO UPDATE SET
          contract_kind = excluded.contract_kind,
          status = excluded.status,
          baseline = excluded.baseline,
          live_version = excluded.live_version,
          approved_digest = excluded.approved_digest,
          provider_ref_json = excluded.provider_ref_json,
          readback_checklist_json = excluded.readback_checklist_json,
          reason = excluded.reason,
          updated_at_ms = excluded.updated_at_ms`,
      )
      .run(
        delivery.train_id,
        delivery.channel_id,
        delivery.contract_kind,
        delivery.status,
        delivery.baseline ?? null,
        delivery.live_version ?? null,
        delivery.approved_digest ?? null,
        delivery.provider_ref_json ?? null,
        delivery.readback_checklist_json ?? null,
        delivery.reason ?? null,
        nowMs,
      );
  }

  function insertPacket(txDb, packet, nowMs) {
    const existing = txDb
      .prepare("SELECT * FROM option_a_packets WHERE packet_id = ?")
      .get(packet.packet_id);

    if (existing) {
      const matches =
        existing.invalidated_reason === null &&
        existing.operation === packet.operation &&
        existing.commit_sha === (packet.commit_sha ?? null) &&
        existing.version === (packet.version ?? null) &&
        existing.plan_digest === (packet.plan_digest ?? null) &&
        existing.artifact_digest === (packet.artifact_digest ?? null) &&
        existing.destinations_json === (packet.destinations_json ?? null) &&
        Number(existing.accept_base_race) ===
          (packet.accept_base_race ? 1 : 0) &&
        existing.command === packet.command &&
        existing.summary === packet.summary;

      if (!matches) {
        throw Object.assign(
          new Error(
            `Packet ID collision with differing payload: ${packet.packet_id}`,
          ),
          { code: "PACKET_CONFLICT", packetId: packet.packet_id },
        );
      }

      return { inserted: false };
    }

    txDb
      .prepare(
        `INSERT INTO option_a_packets (
          packet_id, train_id, operation, commit_sha, version, plan_digest,
          artifact_digest, destinations_json, accept_base_race, command,
          summary, approval_mode, invalidated_reason, created_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'interactive-owner', ?, ?)`,
      )
      .run(
        packet.packet_id,
        packet.train_id,
        packet.operation,
        packet.commit_sha ?? null,
        packet.version ?? null,
        packet.plan_digest ?? null,
        packet.artifact_digest ?? null,
        packet.destinations_json ?? null,
        packet.accept_base_race ? 1 : 0,
        packet.command,
        packet.summary,
        packet.invalidated_reason ?? null,
        nowMs,
      );

    return { inserted: true };
  }

  function invalidatePacket(txDb, packetId, reason, nowMs) {
    txDb
      .prepare(
        `UPDATE option_a_packets
         SET invalidated_reason = ?, invalidated_at_ms = ?
         WHERE packet_id = ? AND invalidated_reason IS NULL`,
      )
      .run(reason, nowMs, packetId);
  }

  function upsertUnresolvedOp(txDb, op, nowMs) {
    txDb
      .prepare(
        `INSERT INTO unresolved_ops (
          op_id, train_id, channel_id, commit_sha, version, kind,
          approved_digest, provider_ref_json, readback_checklist_json, created_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(op_id) DO UPDATE SET
          kind = excluded.kind,
          provider_ref_json = COALESCE(excluded.provider_ref_json, unresolved_ops.provider_ref_json),
          readback_checklist_json = excluded.readback_checklist_json`,
      )
      .run(
        op.op_id,
        op.train_id,
        op.channel_id,
        op.commit_sha ?? null,
        op.version ?? null,
        op.kind,
        op.approved_digest ?? null,
        op.provider_ref_json ?? null,
        op.readback_checklist_json ?? null,
        nowMs,
      );
  }

  function resolveUnresolvedOp(txDb, opId, reason, nowMs) {
    txDb
      .prepare(
        `UPDATE unresolved_ops
         SET resolved_at_ms = ?, resolved_reason = ?
         WHERE op_id = ? AND resolved_at_ms IS NULL`,
      )
      .run(nowMs, reason, opId);
  }

  function enqueueOutbox(txDb, row, nowMs) {
    if (!SUBMISSION_ID_PATTERN.test(row.submission_id ?? "")) {
      throw new Error("Expected submission_id matching sub_<32hex>");
    }

    if (row.kind !== undefined && row.kind !== "informational") {
      throw new Error("Phase 1 outbox messages must be informational only");
    }

    txDb
      .prepare(
        `INSERT OR IGNORE INTO outbox (
          submission_id, thread_id, store_id, actor, kind, payload, packet_ids_json, state, created_at_ms
        ) VALUES (?, ?, ?, ?, 'informational', ?, ?, 'pending', ?)`,
      )
      .run(
        row.submission_id,
        row.thread_id,
        row.store_id,
        row.actor,
        row.payload,
        row.packet_ids_json ?? null,
        nowMs,
      );
  }

  function claimPendingOutboxRow(txDb, submissionId) {
    const result = txDb
      .prepare(
        "UPDATE outbox SET state = 'sending', attempts = attempts + 1 WHERE submission_id = ? AND state = 'pending'",
      )
      .run(submissionId);

    return Number(result.changes ?? 0) === 1;
  }

  function cancelOutboxRow(txDb, submissionId, reason) {
    txDb
      .prepare(
        "UPDATE outbox SET state = 'cancelled', last_error = ? WHERE submission_id = ? AND state IN ('pending', 'sending')",
      )
      .run(reason ?? "cancelled", submissionId);
  }

  function requeueOutboxRow(txDb, submissionId, error) {
    txDb
      .prepare(
        "UPDATE outbox SET state = 'pending', last_error = ? WHERE submission_id = ? AND state = 'sending'",
      )
      .run(error ?? "delivery-failed", submissionId);
  }

  function recordOutboxResult(txDb, { submissionId, delivered, error, nowMs }) {
    if (delivered) {
      txDb
        .prepare(
          "UPDATE outbox SET state = 'delivered', last_error = NULL, delivered_at_ms = ? WHERE submission_id = ?",
        )
        .run(nowMs, submissionId);
    } else {
      txDb
        .prepare(
          "UPDATE outbox SET state = 'pending', last_error = ? WHERE submission_id = ?",
        )
        .run(error ?? "delivery-failed", submissionId);
    }
  }

  function insertHint(txDb, { prNumber, note }, nowMs) {
    txDb
      .prepare(
        "INSERT INTO advisory_hints (pr_number, note, untrusted, created_at_ms) VALUES (?, ?, 1, ?)",
      )
      .run(prNumber ?? null, note, nowMs);
  }

  function snapshot() {
    return readSnapshotFromDb(db);
  }

  return {
    dbPath,
    readState,
    readCurrentTrain,
    readDeliveries,
    readPackets,
    readUnresolvedOps,
    readPendingOutbox,
    readHints,
    readEvents,
    snapshot,
    mutate,
    upsertState,
    upsertTrain,
    upsertDelivery,
    insertPacket,
    invalidatePacket,
    upsertUnresolvedOp,
    resolveUnresolvedOp,
    enqueueOutbox,
    claimPendingOutboxRow,
    cancelOutboxRow,
    requeueOutboxRow,
    recordOutboxResult,
    insertHint,
    close: () => db.close(),
  };
}
