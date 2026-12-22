#!/usr/bin/env node
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";
import { planReleaseChannels } from "./release-channel-plan.mjs";
import { candidate as inspectCandidate } from "./release-candidate.mjs";
import { defaultLaneDir, readReleaseLaneLease } from "./release-lane.mjs";
import {
  DAILY_PLATFORMS,
  evaluateTick,
  sanitizeAdvisoryNote,
  validateOutboxDeliveryIdentity,
} from "./lib/release-coordinator-policy.mjs";
import {
  defaultStateDir,
  newSubmissionId,
  openCoordinatorStore,
  readCoordinatorStatusOnly,
} from "./lib/release-coordinator-store.mjs";

const execFileAsync = promisify(execFile);

const repoRoot = fileURLToPath(new URL("../", import.meta.url));

const SHA_PATTERN = /^[a-f0-9]{40}$/u;

const DEFAULT_DAILY_LEDGER = join(
  homedir(),
  "Library",
  "Application Support",
  "omnyo-private-releases",
  "daily-native",
);

const DEFAULT_RC_DIR = join(
  homedir(),
  "Library",
  "Application Support",
  "omnyo-private-releases",
  "release-candidates",
);

const BERLIN_DATE = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/Berlin",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

function canonicalDigest(data) {
  return createHash("sha256")
    .update(
      JSON.stringify(data, (_, value) =>
        value && typeof value === "object" && !Array.isArray(value)
          ? Object.fromEntries(
              Object.keys(value)
                .sort()
                .map((key) => [key, value[key]]),
            )
          : value,
      ),
    )
    .digest("hex");
}

async function runText(command, args, cwd = repoRoot, timeout = 60_000) {
  const { stdout } = await execFileAsync(command, args, {
    cwd,
    encoding: "utf8",
    timeout,
    maxBuffer: 16 * 1024 * 1024,
  });

  return stdout.trim();
}

async function readMemoryPressureLevel() {
  if (process.platform !== "darwin") {
    return 1;
  }

  try {
    const raw = await runText(
      "/usr/sbin/sysctl",
      ["-n", "kern.memorystatus_vm_pressure_level"],
      repoRoot,
      5_000,
    );

    const parsed = Number(raw);

    return Number.isInteger(parsed) ? parsed : 2;
  } catch {
    return 2;
  }
}

async function readQueueOwner(cwd = repoRoot) {
  try {
    const raw = await runText(
      process.execPath,
      [join(repoRoot, "scripts", "build-queue.mjs"), "--status", "--json"],
      cwd,
      10_000,
    );

    const parsed = JSON.parse(raw);

    return { ok: true, owner: parsed?.owner ?? null };
  } catch (error) {
    return {
      ok: false,
      owner: null,
      error: error?.message ?? "Build queue status unavailable",
    };
  }
}

async function readDailyLedger(
  ledgerDir = DEFAULT_DAILY_LEDGER,
  nowMs = Date.now(),
  queueStatus = { ok: false, owner: null },
) {
  const day = BERLIN_DATE.format(nowMs);
  const result = {};
  let files = [];

  try {
    files = await readdir(ledgerDir);
  } catch (error) {
    if (error?.code === "ENOENT") {
      return result;
    }

    throw error;
  }

  const queueOk =
    queueStatus && typeof queueStatus === "object" && "ok" in queueStatus
      ? Boolean(queueStatus.ok)
      : true;

  const queueOwner =
    queueStatus && typeof queueStatus === "object" && "owner" in queueStatus
      ? queueStatus.owner
      : queueStatus;

  const proofs = [];

  for (const name of files) {
    if (!/^[a-f0-9]{64}\.json$/u.test(name)) continue;

    try {
      const expectedSha = name.slice(0, 64);
      const proof = JSON.parse(await readFile(join(ledgerDir, name), "utf8"));

      if (proof && proof.receiptSha256 === expectedSha) {
        proofs.push(proof);
      }
    } catch {}
  }

  for (const platform of DAILY_PLATFORMS) {
    const slotPath = join(ledgerDir, `${platform}-${day}.json`);

    try {
      const claim = JSON.parse(await readFile(slotPath, "utf8"));

      const matched = proofs.find(
        (p) =>
          p.platform === platform &&
          p.day === day &&
          p.commit === claim.commit &&
          p.version === claim.version,
      );

      const active = Boolean(
        !matched &&
        queueOk &&
        claim.ticket &&
        queueOwner?.ticketId === claim.ticket,
      );

      const queueUnknown = Boolean(!matched && !queueOk);

      result[platform] = {
        claimed: true,
        verified: Boolean(matched),
        active,
        queueUnknown,
        unreadable: false,
        day,
        commit: claim.commit ?? null,
        version: claim.version ?? null,
      };
    } catch (error) {
      if (error?.code !== "ENOENT") {
        result[platform] = {
          claimed: true,
          verified: false,
          active: false,
          queueUnknown: false,
          unreadable: true,
          day,
          commit: null,
          version: null,
        };
      }
    }
  }

  return result;
}

async function readOpenPrs(cwd) {
  try {
    const raw = await runText(
      "gh",
      [
        "api",
        "--paginate",
        "--slurp",
        "repos/alexburlis/omnyo/pulls?state=open&per_page=100",
      ],
      cwd,
      30_000,
    );

    const pages = JSON.parse(raw);

    if (!Array.isArray(pages)) {
      return { ok: false, prs: [], error: "Unexpected GitHub PR payload" };
    }

    return { ok: true, prs: pages.flat() };
  } catch (error) {
    return {
      ok: false,
      prs: [],
      error: error?.message ?? "GitHub PR discovery failed",
    };
  }
}

async function readRemoteRefs(cwd) {
  const raw = await runText(
    "git",
    [
      "ls-remote",
      "origin",
      "refs/heads/main",
      "refs/heads/landing-release",
      "refs/heads/demo-release",
    ],
    cwd,
    30_000,
  );

  const refs = { main: null, landing: null, demo: null, hostedChecked: true };

  for (const line of raw.split(/\r?\n/u)) {
    const match = /^([a-f0-9]{40})\s+(refs\/heads\/[^\s]+)$/u.exec(line.trim());

    if (!match) continue;
    const [, sha, ref] = match;

    if (ref === "refs/heads/main") refs.main = sha;
    else if (ref === "refs/heads/landing-release") refs.landing = sha;
    else if (ref === "refs/heads/demo-release") refs.demo = sha;
  }

  if (!SHA_PATTERN.test(refs.main ?? "")) {
    throw new Error("Could not resolve authoritative origin/main SHA");
  }

  return refs;
}

async function readRemoteMain(cwd) {
  return (await readRemoteRefs(cwd)).main;
}

export async function readLiveOmnyoIdentity() {
  try {
    const [statusRaw, accountRaw] = await Promise.all([
      runText("omnyo", ["status", "--json"], repoRoot, 10_000),
      runText("omnyo", ["account", "status", "--json"], repoRoot, 10_000),
    ]);

    const status = JSON.parse(statusRaw);
    const account = JSON.parse(accountRaw);

    if (
      !status?.dataDir ||
      account?.state !== "signed-in" ||
      !account?.account?.serverId
    ) {
      return {
        ok: false,
        storeId: "",
        actor: "",
        reason: "Omnyo account is not signed in or missing server identity",
      };
    }

    const actor = account.account.userId || account.account.githubLogin || "";

    if (!actor) {
      return {
        ok: false,
        storeId: "",
        actor: "",
        reason: "Omnyo account is missing actor identifier",
      };
    }

    return {
      ok: true,
      storeId: `${status.dataDir}:${account.account.serverId}`,
      actor,
    };
  } catch (error) {
    return {
      ok: false,
      storeId: "",
      actor: "",
      reason:
        error?.message ?? "Failed to resolve authenticated Omnyo identity",
    };
  }
}

export async function deliverPendingOutbox({
  store,
  resolveLiveIdentity = readLiveOmnyoIdentity,
  nowMs = Date.now(),
  send = async ({ threadId, submissionId, payload }) => {
    await new Promise((resolvePromise, rejectPromise) => {
      const child = spawn(
        "omnyo",
        [
          "thread",
          "tell",
          threadId,
          "--mode",
          "queue",
          "--submission-id",
          submissionId,
          "--message-file",
          "-",
        ],
        { cwd: repoRoot, stdio: ["pipe", "ignore", "pipe"] },
      );

      let stderr = "";
      let settled = false;

      const finish = (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);

        if (error) rejectPromise(error);
        else resolvePromise();
      };

      const timer = setTimeout(() => {
        child.kill("SIGTERM");
        finish(new Error("omnyo thread tell timed out"));
      }, 30_000);

      child.stderr?.setEncoding("utf8").on("data", (chunk) => {
        stderr += chunk;
      });
      child.stdin.on("error", (error) => {
        if (error?.code !== "EPIPE") finish(error);
      });
      child.once("error", finish);
      child.once("close", (code, signal) => {
        if (signal || code !== 0) {
          finish(
            new Error(
              `omnyo thread tell failed (${signal || "exit " + code}): ${stderr.trim()}`,
            ),
          );
        } else {
          finish();
        }
      });
      child.stdin.end(payload, "utf8");
    });
  },
}) {
  const pending = store.readPendingOutbox();
  const outcomes = [];

  for (const row of pending) {
    const live = await resolveLiveIdentity();

    if (!live?.ok) {
      const reason = live?.reason ?? "Authenticated Omnyo identity unavailable";
      store.mutate(
        {
          eventKind: "outbox-identity-unavailable",
          eventPayload: { submissionId: row.submission_id, reason },
          nowMs,
        },
        ({ db }) => {
          store.recordOutboxResult(db, {
            submissionId: row.submission_id,
            delivered: false,
            error: reason,
            nowMs,
          });
        },
      );
      outcomes.push({
        submissionId: row.submission_id,
        delivered: false,
        code: "identity-unavailable",
        reason,
      });
      continue;
    }

    const check = validateOutboxDeliveryIdentity({
      outboxRow: row,
      currentStoreId: live.storeId,
      currentActor: live.actor,
    });

    if (!check.ok) {
      store.mutate(
        {
          eventKind: "outbox-identity-drift",
          eventPayload: {
            submissionId: row.submission_id,
            reason: check.reason,
          },
          nowMs,
        },
        ({ db }) => {
          store.recordOutboxResult(db, {
            submissionId: row.submission_id,
            delivered: false,
            error: check.reason,
            nowMs,
          });
        },
      );
      outcomes.push({
        submissionId: row.submission_id,
        delivered: false,
        code: check.code,
        reason: check.reason,
      });
      continue;
    }

    let gateResult = "claimed";

    store.mutate(
      {
        eventKind: "outbox-claim-check",
        eventPayload: { submissionId: row.submission_id },
        nowMs,
      },
      ({ db }) => {
        const currentState = db
          .prepare("SELECT frozen_by_owner FROM coordinator_state WHERE id = 1")
          .get();

        if (currentState?.frozen_by_owner) {
          gateResult = "frozen";

          return;
        }

        if (row.packet_ids_json) {
          let packetIds = [];

          try {
            const parsed = JSON.parse(row.packet_ids_json);

            if (Array.isArray(parsed)) packetIds = parsed;
          } catch {}

          if (packetIds.length > 0) {
            const placeholders = packetIds.map(() => "?").join(", ");

            const validRow = db
              .prepare(
                `SELECT COUNT(*) AS cnt FROM option_a_packets WHERE packet_id IN (${placeholders}) AND invalidated_reason IS NULL`,
              )
              .get(...packetIds);

            if (Number(validRow?.cnt ?? 0) === 0) {
              store.cancelOutboxRow(
                db,
                row.submission_id,
                "packets-invalidated",
              );
              gateResult = "cancelled";

              return;
            }
          }
        }

        if (!store.claimPendingOutboxRow(db, row.submission_id)) {
          gateResult = "not-pending";
        }
      },
    );

    if (gateResult === "frozen") {
      break;
    }

    if (gateResult === "cancelled") {
      outcomes.push({
        submissionId: row.submission_id,
        delivered: false,
        code: "packets-invalidated",
        reason: "All referenced Option A packets were invalidated before send",
      });
      continue;
    }

    if (gateResult !== "claimed") {
      continue;
    }

    try {
      await send({
        threadId: row.thread_id,
        submissionId: row.submission_id,
        payload: row.payload,
      });
      store.mutate(
        {
          eventKind: "outbox-delivered",
          eventPayload: { submissionId: row.submission_id },
          nowMs,
        },
        ({ db }) => {
          store.recordOutboxResult(db, {
            submissionId: row.submission_id,
            delivered: true,
            nowMs,
          });
        },
      );
      outcomes.push({ submissionId: row.submission_id, delivered: true });
    } catch (error) {
      const message = error?.message ?? String(error);
      store.mutate(
        {
          eventKind: "outbox-delivery-failed",
          eventPayload: { submissionId: row.submission_id, error: message },
          nowMs,
        },
        ({ db }) => {
          store.requeueOutboxRow(db, row.submission_id, message);
        },
      );
      outcomes.push({
        submissionId: row.submission_id,
        delivered: false,
        code: "send-failed",
        reason: message,
      });
    }
  }

  return outcomes;
}

const defaultIo = {
  now: Date.now,
  readRemoteRefs,
  readRemoteMain,
  readPlan: ({ repoDir, head, hostedChecked, landingBase, demoBase }) =>
    planReleaseChannels({
      sourceDirectory: repoDir,
      head,
      ...(hostedChecked
        ? { landingBase: landingBase ?? null, demoBase: demoBase ?? null }
        : {
            ...(landingBase ? { landingBase } : {}),
            ...(demoBase ? { demoBase } : {}),
          }),
    }),
  readCandidate: ({ rcDir, commit }) =>
    inspectCandidate("status", { out: rcDir, commit, "inspect-only": true }),
  readHeadSubject: ({ repoDir, head }) =>
    runText("git", ["log", "-1", "--format=%s", head], repoDir, 15_000),
  readHead: ({ repoDir }) =>
    runText("git", ["rev-parse", "HEAD"], repoDir, 15_000),
  readLaneLease: ({ laneDir, repoDir }) =>
    readReleaseLaneLease(laneDir, repoDir),
  readOpenPrs,
  readQueueOwner,
  readDailyLedger,
  readMemoryPressureLevel,
};

export async function runCoordinatorTick({
  stateDir = defaultStateDir(),
  repoDir = repoRoot,
  rcDir = DEFAULT_RC_DIR,
  laneDir = defaultLaneDir(),
  dailyLedgerDir = DEFAULT_DAILY_LEDGER,
  isShipRequest = false,
  notificationTarget = null,
  batchContext = null,
  io = defaultIo,
}) {
  const store = openCoordinatorStore(stateDir);

  try {
    const nowMs = io.now();
    const initial = store.snapshot();

    if (initial.state.frozen_by_owner) {
      return {
        revision: initial.state.revision,
        status: "frozen",
        exitCode: 0,
        silent: true,
        commit: initial.train?.commit_sha ?? null,
        version: initial.train?.version ?? null,
        warnings: ["owner-frozen"],
        packets: [],
        invalidated: [],
        snapshot: initial,
      };
    }

    const [head, remoteRefs] = await Promise.all([
      io.readHead({ repoDir }),
      typeof io.readRemoteRefs === "function"
        ? io.readRemoteRefs(repoDir).catch(() => null)
        : typeof io.readRemoteMain === "function"
          ? io
              .readRemoteMain(repoDir)
              .then((main) => ({
                main,
                landing: null,
                demo: null,
                hostedChecked: false,
              }))
              .catch(() => null)
          : io.readHead({ repoDir }).then((main) => ({
              main,
              landing: null,
              demo: null,
              hostedChecked: false,
            })),
    ]);

    const remoteMain = remoteRefs?.main ?? null;
    const sourceResolved = Boolean(remoteMain && head === remoteMain);

    if (!sourceResolved) {
      const reason = !remoteMain
        ? "Could not resolve authoritative origin/main SHA"
        : `Checkout HEAD (${head.slice(0, 10)}) differs from origin/main (${remoteMain.slice(0, 10)})`;

      const unresolved = evaluateTick({
        state: initial.state,
        train: initial.train,
        sourceResolved: false,
        sourceReason: reason,
        priorDeliveries: initial.deliveries,
        priorPackets: initial.packets,
        unresolvedOps: initial.unresolvedOps,
        nowMs,
        isShipRequest,
      });

      const { revision } = store.mutate(
        {
          expectedRevision: initial.state.revision,
          eventKind: "source-unresolved",
          eventPayload: { reason },
          nowMs,
        },
        ({ db }) => {
          store.upsertState(db, unresolved.nextState, nowMs);

          for (const inv of unresolved.invalidatePacketIds) {
            store.invalidatePacket(db, inv.packetId, inv.reason, nowMs);
          }
        },
      );

      return {
        revision,
        status: unresolved.status,
        exitCode: unresolved.exitCode,
        silent: unresolved.silent,
        commit: remoteMain ?? null,
        version: initial.train?.version ?? null,
        warnings: unresolved.warnings,
        packets: [],
        invalidated: unresolved.invalidatePacketIds,
        snapshot: store.snapshot(),
      };
    }

    const queueStatus =
      typeof io.readQueueOwner === "function"
        ? await io.readQueueOwner(repoDir)
        : { ok: false, owner: null };

    const [
      plan,
      candidate,
      headSubject,
      laneLease,
      prInventory,
      dailyLedger,
      memoryPressureLevel,
    ] = await Promise.all([
      io.readPlan({
        repoDir,
        head: remoteMain,
        hostedChecked: Boolean(remoteRefs?.hostedChecked),
        landingBase: remoteRefs?.landing ?? null,
        demoBase: remoteRefs?.demo ?? null,
      }),
      io.readCandidate({ rcDir, commit: remoteMain }),
      io.readHeadSubject({ repoDir, head: remoteMain }),
      io
        .readLaneLease({ laneDir, repoDir })
        .then((lease) =>
          lease
            ? {
                ...lease,
                status: lease.active ? "active" : "stale",
              }
            : { status: "absent", active: false },
        )
        .catch((error) => ({
          status: "unreadable",
          active: false,
          error: error?.message ?? "Failed to read release-lane lease",
        })),
      io.readOpenPrs(repoDir),
      io.readDailyLedger(dailyLedgerDir, nowMs, queueStatus),
      io.readMemoryPressureLevel(),
    ]);

    const openPrs = Array.isArray(prInventory)
      ? prInventory
      : prInventory?.ok
        ? prInventory.prs
        : [];

    const inventoryStatus = Array.isArray(prInventory)
      ? "ok"
      : prInventory?.ok
        ? "ok"
        : "unavailable";

    const evaluation = evaluateTick({
      state: initial.state,
      train: initial.train,
      openPrs,
      inventoryStatus,
      sourceResolved: true,
      plan,
      candidate,
      headSubject,
      laneDir,
      laneLease,
      dailyLedger,
      memoryPressureLevel,
      priorDeliveries: initial.deliveries,
      priorPackets: initial.packets,
      unresolvedOps: initial.unresolvedOps,
      batchContext,
      nowMs,
      isShipRequest,
    });

    const newlyInsertedPackets = [];

    const commitResult = store.mutate(
      {
        expectedRevision: initial.state.revision,
        eventKind: isShipRequest ? "ship-requested" : "tick",
        eventPayload: {
          status: evaluation.status,
          commit: plan.candidate,
          version: plan.version,
          warnings: evaluation.warnings,
          packets: evaluation.packets.length,
        },
        nowMs,
      },
      ({ db }) => {
        store.upsertState(db, evaluation.nextState, nowMs);

        if (evaluation.nextTrain) {
          store.upsertTrain(db, evaluation.nextTrain, nowMs);
        }

        for (const delivery of evaluation.deliveries) {
          store.upsertDelivery(db, delivery, nowMs);
        }

        for (const op of evaluation.newUnresolvedOps) {
          store.upsertUnresolvedOp(db, op, nowMs);
        }

        for (const inv of evaluation.invalidatePacketIds) {
          store.invalidatePacket(db, inv.packetId, inv.reason, nowMs);
        }

        for (const packet of evaluation.packets) {
          const { inserted } = store.insertPacket(db, packet, nowMs);

          if (inserted) newlyInsertedPackets.push(packet);
        }

        if (
          notificationTarget &&
          newlyInsertedPackets.length > 0 &&
          !evaluation.silent
        ) {
          const lines = newlyInsertedPackets.map(
            (pkt) => `- [${pkt.operation}] ${pkt.summary}`,
          );

          store.enqueueOutbox(
            db,
            {
              submission_id: newSubmissionId(),
              thread_id: notificationTarget.threadId,
              store_id: notificationTarget.storeId,
              actor: notificationTarget.actor,
              kind: "informational",
              packet_ids_json: JSON.stringify(
                newlyInsertedPackets.map((p) => p.packet_id),
              ),
              payload: [
                `Omnyo Release Coordinator (${evaluation.status}) — ${plan.version} @ ${plan.candidate.slice(0, 10)}`,
                "Informational notice only; interactive owner approval is required for all release actions.",
                ...lines,
              ].join("\n"),
            },
            nowMs,
          );
        }
      },
    );

    return {
      revision: commitResult.revision,
      status: evaluation.status,
      exitCode: evaluation.exitCode,
      silent: evaluation.silent,
      commit: plan.candidate,
      version: plan.version,
      warnings: evaluation.warnings,
      packets: evaluation.packets,
      newlyInsertedPackets,
      invalidated: evaluation.invalidatePacketIds,
      snapshot: store.snapshot(),
    };
  } finally {
    store.close();
  }
}

export async function loadBatchContext(
  manifestPath,
  { acceptBaseRace = false } = {},
) {
  const data = JSON.parse(await readFile(manifestPath, "utf8"));

  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("Invalid batch manifest");
  }

  const manifestDigest =
    typeof data.manifestDigest === "string" &&
    /^[a-f0-9]{64}$/u.test(data.manifestDigest)
      ? data.manifestDigest
      : typeof data.digest === "string" && /^[a-f0-9]{64}$/u.test(data.digest)
        ? data.digest
        : canonicalDigest(data);

  const inventoryDigest =
    typeof data.inventoryDigest === "string" &&
    /^[a-f0-9]{64}$/u.test(data.inventoryDigest)
      ? data.inventoryDigest
      : Array.isArray(data.inventory)
        ? canonicalDigest(data.inventory)
        : null;

  return {
    manifestDigest,
    inventoryDigest,
    integrationPrNumber: Number.isInteger(data.number) ? data.number : null,
    branch: typeof data.branch === "string" ? data.branch : null,
    acceptBaseRace: Boolean(acceptBaseRace),
  };
}

export function setFreeze({
  stateDir = defaultStateDir(),
  frozen,
  reason = null,
  nowMs = Date.now(),
}) {
  const store = openCoordinatorStore(stateDir);

  try {
    const initial = store.readState();

    const { revision } = store.mutate(
      {
        expectedRevision: initial.revision,
        eventKind: frozen ? "owner-freeze" : "owner-unfreeze",
        eventPayload: { reason },
        nowMs,
      },
      ({ db }) => {
        store.upsertState(
          db,
          {
            frozen_by_owner: frozen ? 1 : 0,
            freeze_reason: frozen
              ? sanitizeAdvisoryNote(reason ?? "") || "Frozen by owner"
              : null,
          },
          nowMs,
        );
      },
    );

    return { revision, frozen: Boolean(frozen), reason };
  } finally {
    store.close();
  }
}

export function recordHint({
  stateDir = defaultStateDir(),
  prNumber = null,
  note,
  nowMs = Date.now(),
}) {
  const cleanNote = sanitizeAdvisoryNote(note);

  if (!cleanNote) {
    throw new Error("Expected a non-empty --note");
  }

  if (prNumber !== null && (!Number.isInteger(prNumber) || prNumber <= 0)) {
    throw new Error("Expected --pr to be a positive integer");
  }

  const store = openCoordinatorStore(stateDir);

  try {
    const initial = store.readState();

    const { revision } = store.mutate(
      {
        expectedRevision: initial.revision,
        eventKind: "advisory-hint",
        eventPayload: { prNumber, untrusted: true },
        nowMs,
      },
      ({ db }) => {
        store.insertHint(db, { prNumber, note: cleanNote }, nowMs);
      },
    );

    return { revision, prNumber, note: cleanNote, untrusted: true };
  } finally {
    store.close();
  }
}

export function readCoordinatorStatus({ stateDir = defaultStateDir() }) {
  return readCoordinatorStatusOnly(stateDir);
}

async function runReconcileReport({ stateDir, rcDir, dailyLedgerDir }) {
  const snapshot = readCoordinatorStatusOnly(stateDir);
  const commit = snapshot.train?.commit_sha ?? undefined;

  const [candidate, dailyLedger] = await Promise.all([
    inspectCandidate("status", { out: rcDir, commit, "inspect-only": true }),
    readDailyLedger(dailyLedgerDir, Date.now(), await readQueueOwner()),
  ]);

  return {
    mode: "reconcile-report",
    unresolvedOps: snapshot.unresolvedOps,
    candidate,
    dailyLedger,
    frozen: Boolean(snapshot.state.frozen_by_owner),
  };
}

async function main() {
  const [command = "status", ...rest] = process.argv.slice(2);
  const string = { type: "string" };
  const flag = { type: "boolean" };

  const { values } = parseArgs({
    args: rest,
    options: {
      "state-dir": string,
      "rc-dir": string,
      "lane-dir": string,
      repo: string,
      reason: string,
      pr: string,
      note: string,
      thread: string,
      "store-id": string,
      actor: string,
      "batch-manifest": string,
      "accept-base-race": flag,
      "deliver-notifications": flag,
      json: flag,
    },
  });

  const stateDir = values["state-dir"]
    ? resolve(values["state-dir"])
    : defaultStateDir();

  const repoDir = values.repo ? resolve(values.repo) : repoRoot;
  const rcDir = values["rc-dir"] ? resolve(values["rc-dir"]) : DEFAULT_RC_DIR;

  const laneDir = values["lane-dir"]
    ? resolve(values["lane-dir"])
    : defaultLaneDir();

  if (command === "freeze" || command === "unfreeze") {
    const result = setFreeze({
      stateDir,
      frozen: command === "freeze",
      reason: values.reason ?? null,
    });

    process.stdout.write(JSON.stringify(result, null, 2) + "\n");

    return;
  }

  if (command === "hint") {
    const prNumber = values.pr !== undefined ? Number(values.pr) : null;

    const result = recordHint({
      stateDir,
      prNumber,
      note: values.note ?? "",
    });

    process.stdout.write(JSON.stringify(result, null, 2) + "\n");

    return;
  }

  if (command === "status") {
    const status = readCoordinatorStatus({ stateDir });
    process.stdout.write(JSON.stringify(status, null, 2) + "\n");

    return;
  }

  if (command === "reconcile") {
    const report = await runReconcileReport({
      stateDir,
      rcDir,
      dailyLedgerDir: DEFAULT_DAILY_LEDGER,
    });

    process.stdout.write(JSON.stringify(report, null, 2) + "\n");

    return;
  }

  if (command === "tick" || command === "ship") {
    let notificationTarget = null;

    if (values.thread) {
      const live = await readLiveOmnyoIdentity();

      if (!live.ok) {
        throw new Error(`Cannot bind notification target: ${live.reason}`);
      }

      if (
        (values["store-id"] && values["store-id"] !== live.storeId) ||
        (values.actor && values.actor !== live.actor)
      ) {
        throw new Error(
          "Supplied --store-id/--actor does not match authenticated Omnyo identity",
        );
      }

      notificationTarget = {
        threadId: values.thread,
        storeId: live.storeId,
        actor: live.actor,
      };
    }

    const batchContext = values["batch-manifest"]
      ? await loadBatchContext(resolve(values["batch-manifest"]), {
          acceptBaseRace: Boolean(values["accept-base-race"]),
        })
      : null;

    const result = await runCoordinatorTick({
      stateDir,
      repoDir,
      rcDir,
      laneDir,
      isShipRequest: command === "ship",
      notificationTarget,
      batchContext,
    });

    if (values["deliver-notifications"]) {
      const store = openCoordinatorStore(stateDir);

      try {
        result.outboxDeliveries = await deliverPendingOutbox({
          store,
          resolveLiveIdentity: readLiveOmnyoIdentity,
        });
      } finally {
        store.close();
      }
    }

    if (values.json || !result.silent || command !== "tick") {
      process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    }

    process.exitCode = result.exitCode;

    return;
  }

  throw new Error(
    `Unknown command "${command}". Expected tick, ship, status, freeze, unfreeze, hint, or reconcile.`,
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    await main();
  } catch (error) {
    process.stderr.write((error?.message ?? String(error)) + "\n");
    process.exitCode = 1;
  }
}
