import { createHash } from "node:crypto";
import { join } from "node:path";
import { isNewerSemver } from "../../packages/config/src/release-version.mjs";

export const DEBOUNCE_QUIET_MS = 5 * 60_000;

export const DEBOUNCE_MAX_WAIT_MS = 15 * 60_000;

export const HINT_MAX_CHARS = 240;

export const RELEASE_SUBJECT_PATTERN = /^Release Omnyo (\d+\.\d+\.\d+)$/u;

export const DAILY_PLATFORMS = Object.freeze(["windows", "linux", "android"]);

const SHA_PATTERN = /^[a-f0-9]{40}$/u;

const HEX64_PATTERN = /^[a-f0-9]{64}$/u;

function sha256Hex(value) {
  return createHash("sha256")
    .update(
      JSON.stringify(value, (_, item) =>
        item && typeof item === "object" && !Array.isArray(item)
          ? Object.fromEntries(
              Object.keys(item)
                .sort()
                .map((key) => [key, item[key]]),
            )
          : item,
      ),
    )
    .digest("hex");
}

export function sanitizeAdvisoryNote(raw) {
  if (typeof raw !== "string") {
    return "";
  }

  return raw
    .replace(/\u001b\[[0-9;]*[A-Za-z]/gu, "")
    .replace(/[\u0000-\u001f\u007f-\u009f]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, HINT_MAX_CHARS);
}

export function validateOutboxDeliveryIdentity({
  outboxRow,
  currentStoreId,
  currentActor,
}) {
  if (!outboxRow || typeof outboxRow !== "object") {
    return {
      ok: false,
      code: "identity-drift",
      reason: "Missing outbox row",
    };
  }

  if (outboxRow.kind !== "informational") {
    return {
      ok: false,
      code: "identity-drift",
      reason: "Outbox row is not informational",
    };
  }

  if (!currentStoreId || outboxRow.store_id !== currentStoreId) {
    return {
      ok: false,
      code: "identity-drift",
      reason: `Coordinator store mismatch (expected ${outboxRow.store_id}, got ${currentStoreId || "missing"})`,
    };
  }

  if (!currentActor || outboxRow.actor !== currentActor) {
    return {
      ok: false,
      code: "identity-drift",
      reason: `Coordinator actor mismatch (expected ${outboxRow.actor}, got ${currentActor || "missing"})`,
    };
  }

  return { ok: true };
}

export function classifyChannelContract(channel) {
  if (!channel?.id) {
    return "unknown";
  }

  if (channel.id === "public-mac") return "public-mac";

  if (channel.id === "internal-testflight-ios")
    return "internal-testflight-ios";

  if (channel.id === "public-hot") return "public-hot";

  if (channel.id === "omnyo-landing" || channel.id === "omnyo-demo")
    return "chibistack-bundle";

  if (channel.id === "omnyo-relay") {
    return channel.route === "upload-public-assets"
      ? "relay-assets"
      : "relay-deploy";
  }

  if (
    channel.id === "public-windows" ||
    channel.id === "public-linux" ||
    channel.id === "public-android"
  ) {
    return "daily-native";
  }

  return "unknown";
}

export function readbackChecklistFor(contractKind, channelId) {
  switch (contractKind) {
    case "public-mac":
      return [
        "Verify immutable omnyo-<ver>-arm64.zip SHA-256 on GitHub macos release",
        "Verify stable Omnyo-macOS.zip alias bytes match immutable ZIP",
        "Verify public-beta-mac.yml version and SHA-512 match approved bytes",
      ];

    case "public-hot":
      return [
        "Verify signed hot manifest digest and generation pointer on hosted GitHub prerelease",
        "Verify content-addressed hot assets match manifest digests before any replay",
        "Rerun pnpm -s release:plan --summary --json to confirm public-hot skips",
      ];

    case "chibistack-bundle":
      return [
        `Verify ${channelId} release branch tip matches approved commit`,
        "Verify Chibistack deployment_status healthy revision",
        channelId === "omnyo-demo"
          ? "Verify https://demo.omnyohq.com/health, root HTML shell, and sample timeline"
          : "Verify https://omnyohq.com/api/v0/health and rendered download links",
      ];

    case "relay-deploy":
      return [
        "Verify Coolify omnyo-relay deployed git_commit_sha and health status",
        "Check Uptime Kuma maintenance window ID and close only once healthy",
        "Verify https://omnyo.link/healthz returns live",
      ];

    case "relay-assets":
      return [
        "Verify live https://assets.omnyo.link/assets/* SHA-256 matches approved manifest",
      ];

    case "internal-testflight-ios":
      return [
        "Verify App Store Connect build status and ios-verify.json sourceCommit",
      ];

    case "daily-native":
      return [
        `Verify daily-native Europe/Berlin ledger claim/proof for ${channelId}`,
        `Verify GitHub release feed and installer SHA-256 for ${channelId}`,
      ];

    default:
      return [`Inspect live provider state for ${channelId} before retrying`];
  }
}

export function isValidReleaseSubject(subject, version) {
  if (typeof subject !== "string" || typeof version !== "string") {
    return false;
  }

  const match = RELEASE_SUBJECT_PATTERN.exec(subject.trim());

  return Boolean(match && match[1] === version);
}

export function computeOpenPrInventoryDigest(
  openPrs = [],
  {
    repoFullName = "alexburlis/omnyo",
    excludePrNumber = null,
    excludeHeadRef = null,
  } = {},
) {
  const normalized = openPrs
    .filter(
      (pr) =>
        (excludePrNumber === null || pr.number !== excludePrNumber) &&
        (excludeHeadRef === null ||
          (pr.headRefName ?? pr.head?.ref ?? pr.ref ?? null) !==
            excludeHeadRef),
    )
    .map((p) => {
      const author = p.author ?? p.user?.login ?? null;

      const head =
        p.headRefOid ??
        (typeof p.head === "string" ? p.head : p.head?.sha) ??
        null;

      const ref = p.headRefName ?? p.head?.ref ?? p.ref ?? null;
      const target = p.baseRefName ?? p.base?.ref ?? p.target ?? "main";
      const isDraft = p.draft !== undefined ? p.draft : Boolean(p.isDraft);

      const headRepo =
        p.head?.repo?.full_name ??
        p.headRepoFullName ??
        (p.isCrossRepository === false ? repoFullName : undefined);

      const blocked =
        p.blocked !== undefined
          ? p.blocked
          : isDraft !== false
            ? "draft"
            : headRepo !== undefined && headRepo !== repoFullName
              ? "fork or missing source"
              : !author || !SHA_PATTERN.test(head ?? "")
                ? "missing identity"
                : null;

      return { number: p.number, author, head, ref, target, blocked };
    })
    .sort((a, b) => a.number - b.number);

  return sha256Hex(normalized);
}

function packetBaseMatches(existing, spec) {
  return (
    existing.train_id === spec.trainId &&
    existing.operation === spec.operation &&
    existing.commit_sha === (spec.commitSha ?? null) &&
    existing.version === (spec.version ?? null) &&
    existing.plan_digest === (spec.planDigest ?? null) &&
    existing.artifact_digest === (spec.artifactDigest ?? null) &&
    Number(existing.accept_base_race) === (spec.acceptBaseRace ? 1 : 0) &&
    existing.destinations_json ===
      JSON.stringify([...spec.destinations].sort()) &&
    existing.command === spec.command &&
    existing.summary === spec.summary
  );
}

function buildPacket(priorPackets, spec) {
  const destinations = [...spec.destinations].sort();
  const destinationsJson = JSON.stringify(destinations);

  const reissue = priorPackets.filter(
    (pkt) => pkt.invalidated_reason !== null && packetBaseMatches(pkt, spec),
  ).length;

  const packetId =
    "pkt_" +
    sha256Hex({
      trainId: spec.trainId,
      operation: spec.operation,
      commitSha: spec.commitSha,
      version: spec.version,
      planDigest: spec.planDigest,
      artifactDigest: spec.artifactDigest ?? null,
      acceptBaseRace: spec.acceptBaseRace ? 1 : 0,
      destinations,
      command: spec.command,
      summary: spec.summary,
      reissue,
    }).slice(0, 24);

  return {
    packet_id: packetId,
    train_id: spec.trainId,
    operation: spec.operation,
    commit_sha: spec.commitSha,
    version: spec.version,
    plan_digest: spec.planDigest,
    artifact_digest: spec.artifactDigest ?? null,
    destinations_json: destinationsJson,
    accept_base_race: spec.acceptBaseRace ? 1 : 0,
    command: spec.command,
    summary: spec.summary,
  };
}

function collectSupersededInvalidations(
  priorPackets,
  commitSha,
  emittedPackets,
  reason = "superseded",
) {
  const activeIds = new Set(emittedPackets.map((p) => p.packet_id));
  const invalidated = [];

  for (const pkt of priorPackets) {
    if (
      !pkt.invalidated_reason &&
      pkt.commit_sha === commitSha &&
      !activeIds.has(pkt.packet_id)
    ) {
      invalidated.push({ packetId: pkt.packet_id, reason });
    }
  }

  return invalidated;
}

function laneOccupied(laneLease) {
  return Boolean(
    laneLease &&
    (laneLease.active === true ||
      laneLease.status === "active" ||
      laneLease.status === "unreadable"),
  );
}

function candidateIsReusableFor(candidate, commitSha, version, requiredDests) {
  const destList = Array.isArray(requiredDests)
    ? requiredDests
    : [requiredDests];

  return Boolean(
    candidate &&
    candidate.phase === "ready" &&
    candidate.reusable === true &&
    candidate.commit === commitSha &&
    candidate.version === version &&
    HEX64_PATTERN.test(candidate.generation ?? "") &&
    Array.isArray(candidate.destinations) &&
    destList.every((d) => candidate.destinations.includes(d)),
  );
}

function unresolvedOpId(trainId, channelId, commitSha, kind) {
  return (
    "op_" +
    sha256Hex({ trainId, channelId, commitSha: commitSha ?? null, kind }).slice(
      0,
      20,
    )
  );
}

export function evaluateTick({
  state,
  train,
  openPrs = [],
  inventoryStatus = "ok",
  sourceResolved = true,
  sourceReason = null,
  plan,
  candidate = null,
  headSubject = "",
  laneDir,
  laneLease = null,
  dailyLedger = {},
  memoryPressureLevel = 1,
  priorDeliveries = [],
  priorPackets = [],
  unresolvedOps = [],
  batchContext = null,
  nowMs = Date.now(),
  isShipRequest = false,
}) {
  if (state.frozen_by_owner) {
    return {
      status: "frozen",
      exitCode: 0,
      silent: true,
      nextState: { ...state },
      nextTrain: train,
      deliveries: priorDeliveries,
      packets: [],
      invalidatePacketIds: [],
      newUnresolvedOps: [],
      warnings: ["owner-frozen"],
    };
  }

  if (!sourceResolved || !plan?.candidate) {
    const nextState = {
      ...state,
      requested_at_ms: isShipRequest
        ? (state.requested_at_ms ?? nowMs)
        : (state.requested_at_ms ?? null),
    };

    const invalidatePacketIds = priorPackets
      .filter((pkt) => !pkt.invalidated_reason)
      .map((pkt) => ({
        packetId: pkt.packet_id,
        reason: "source-unresolved",
      }));

    return {
      status: "source-unresolved",
      exitCode: 2,
      silent: false,
      nextState,
      nextTrain: train,
      deliveries: priorDeliveries,
      packets: [],
      invalidatePacketIds,
      newUnresolvedOps: [],
      warnings: [sourceReason || "source-unresolved"],
    };
  }

  const warnings = [];
  const invalidatePacketIds = [];
  const packets = [];
  const newUnresolvedOps = [];
  const commitSha = plan.candidate;
  const version = plan.version;
  const planDigest = sha256Hex({ commitSha, version, channels: plan.channels });

  const inventoryDigest = computeOpenPrInventoryDigest(openPrs, {
    excludePrNumber: batchContext?.integrationPrNumber ?? null,
    excludeHeadRef: batchContext?.branch ?? null,
  });

  const requiredChannels = plan.channels.filter((c) => c.status === "required");

  const unknownChannels = plan.channels.filter(
    (c) => c.status === "baseline-unknown",
  );

  const blockedExitCode = unknownChannels.length > 0 ? 2 : 0;

  const nextState = {
    frozen_by_owner: state.frozen_by_owner,
    freeze_reason: state.freeze_reason ?? null,
    last_seen_main_sha: commitSha,
    current_train_id: state.current_train_id ?? null,
    debounce_opened_at_ms: state.debounce_opened_at_ms ?? null,
    debounce_expires_at_ms: state.debounce_expires_at_ms ?? null,
    debounce_completed_sha: state.debounce_completed_sha ?? null,
    requested_at_ms: isShipRequest
      ? (state.requested_at_ms ?? nowMs)
      : (state.requested_at_ms ?? null),
    consecutive_failures: 0,
    paused_reason: null,
  };

  const mainAdvanced = Boolean(
    train?.commit_sha && train.commit_sha !== commitSha,
  );

  if (mainAdvanced) {
    warnings.push("main-advanced");

    for (const pkt of priorPackets) {
      if (!pkt.invalidated_reason && pkt.commit_sha !== commitSha) {
        invalidatePacketIds.push({
          packetId: pkt.packet_id,
          reason: "main-advanced",
        });
      }
    }
  }

  const publicMacChannel = plan.channels.find((c) => c.id === "public-mac");

  const hasUnpublishedBump =
    typeof publicMacChannel?.liveVersion === "string" &&
    publicMacChannel.liveVersion.length > 0
      ? isNewerSemver(version, publicMacChannel.liveVersion)
      : Boolean(
          train?.has_unpublished_version_bump &&
          train?.version &&
          train.version === version,
        );

  const releaseSubjectValid = isValidReleaseSubject(headSubject, version);

  const trainId =
    train && !mainAdvanced ? train.id : "train_" + commitSha.slice(0, 12);

  nextState.current_train_id = trainId;

  const leaseIsUnreadable = laneLease?.status === "unreadable";

  if (leaseIsUnreadable) {
    warnings.push("lane-lease-unreadable");
  }

  const laneIsOccupied = laneOccupied(laneLease);

  let candidatePhase = candidate?.phase ?? "absent";
  const notaryState = candidate?.notaryState ?? null;
  const notaryId = candidate?.notaryId ?? null;
  const producerActive = Boolean(candidate?.producerActive);

  const candidateMatchesCurrent =
    !candidate?.commit || candidate.commit === commitSha;

  if (
    notaryState === "unreadable" ||
    (notaryState === "submitting" && !producerActive)
  ) {
    candidatePhase = "submission-uncertain";
    warnings.push("submission-uncertain");
    newUnresolvedOps.push({
      op_id: unresolvedOpId(
        trainId,
        "public-mac",
        candidate?.commit ?? commitSha,
        "submission-uncertain",
      ),
      train_id: trainId,
      channel_id: "public-mac",
      commit_sha: candidate?.commit ?? commitSha,
      version: candidate?.version ?? version,
      kind: "submission-uncertain",
      approved_digest: null,
      provider_ref_json: notaryId ? JSON.stringify({ notaryId }) : null,
      readback_checklist_json: JSON.stringify(
        readbackChecklistFor("public-mac", "public-mac"),
      ),
    });
  } else if (
    mainAdvanced &&
    !candidateMatchesCurrent &&
    candidatePhase !== "absent"
  ) {
    candidatePhase = "stale";
  }

  const activeUnresolved = [...unresolvedOps, ...newUnresolvedOps];

  const unresolvedChannelIds = new Set(
    activeUnresolved.map((op) => op.channel_id),
  );

  const priorByChannel = new Map(
    (mainAdvanced ? [] : priorDeliveries).map((row) => [row.channel_id, row]),
  );

  for (const row of priorDeliveries) {
    if (
      row.status === "partially-published" ||
      row.status === "outcome-unknown"
    ) {
      unresolvedChannelIds.add(row.channel_id);

      if (
        !activeUnresolved.some(
          (op) => op.channel_id === row.channel_id && op.kind === row.status,
        )
      ) {
        const op = {
          op_id: unresolvedOpId(
            row.train_id ?? trainId,
            row.channel_id,
            train?.commit_sha ?? commitSha,
            row.status,
          ),
          train_id: row.train_id ?? trainId,
          channel_id: row.channel_id,
          commit_sha: train?.commit_sha ?? commitSha,
          version: train?.version ?? version,
          kind: row.status,
          approved_digest: row.approved_digest ?? null,
          provider_ref_json: row.provider_ref_json ?? null,
          readback_checklist_json: row.readback_checklist_json ?? null,
        };

        newUnresolvedOps.push(op);
        activeUnresolved.push(op);
      }
    }
  }

  const referenceInventoryDigest =
    batchContext?.inventoryDigest ?? train?.batch_inventory_digest ?? null;

  let inventoryDrift = false;
  let intakePhase = "idle";

  if (inventoryStatus !== "ok") {
    warnings.push("inventory-unavailable");
    intakePhase = "inventory-unavailable";
  } else if (
    referenceInventoryDigest &&
    referenceInventoryDigest !== inventoryDigest
  ) {
    inventoryDrift = true;
    intakePhase = "inventory-drift";
    warnings.push("inventory-drift");

    for (const pkt of priorPackets) {
      if (
        !pkt.invalidated_reason &&
        (pkt.operation === "open-batch" || pkt.operation === "merge-batch")
      ) {
        invalidatePacketIds.push({
          packetId: pkt.packet_id,
          reason: "inventory-drift",
        });
      }
    }
  }

  const publicMacRequired = requiredChannels.some((c) => c.id === "public-mac");

  const iosRequired = requiredChannels.some(
    (c) => c.id === "internal-testflight-ios",
  );

  const relayAssetsRow = requiredChannels.find(
    (c) => c.id === "omnyo-relay" && c.route === "upload-public-assets",
  );

  const macOwnsRelayAssets = Boolean(publicMacRequired && relayAssetsRow);

  const macCompanionTags = DAILY_PLATFORMS.filter((tag) =>
    requiredChannels.some((c) => c.id === "public-" + tag),
  );

  const macDestinations = [
    "public-mac",
    ...(iosRequired ? ["internal-testflight-ios"] : []),
    ...(macOwnsRelayAssets ? ["omnyo-relay"] : []),
    ...macCompanionTags.map((tag) => "public-" + tag),
  ].sort();

  const deliveries = [];

  for (const channel of plan.channels) {
    if (channel.status === "opt-in-excluded" || channel.status === "deferred") {
      continue;
    }

    const contractKind = classifyChannelContract(channel);
    const prior = priorByChannel.get(channel.id);
    const checklist = readbackChecklistFor(contractKind, channel.id);
    let status;
    let reason = channel.reason ?? null;

    if (channel.status === "baseline-unknown") {
      status = "baseline-unknown";
      warnings.push(`${channel.id}:baseline-unknown`);
    } else if (unresolvedChannelIds.has(channel.id)) {
      const match = activeUnresolved.find((op) => op.channel_id === channel.id);
      status = match?.kind ?? "outcome-unknown";
      warnings.push(`${channel.id}:${status}`);
    } else if (contractKind === "daily-native") {
      const platform = channel.id.replace("public-", "");
      const slot = dailyLedger[platform];

      if (slot?.unreadable) {
        status = "unreadable";
        warnings.push(`${channel.id}:unreadable`);
      } else if (slot?.queueUnknown) {
        status = "queue-unknown";
        warnings.push(`${channel.id}:queue-unknown`);
      } else if (slot?.active) {
        status = "active";
      } else if (slot?.claimed && !slot?.verified) {
        status = "failed-slot-consumed";
        warnings.push(`${channel.id}:failed-slot-consumed`);
      } else if (slot?.verified && slot.commit === commitSha) {
        status = "verified";
      } else {
        status = channel.status === "required" ? "pending" : "skipped";
      }
    } else if (
      channel.status === "required" &&
      candidateIsReusableFor(
        candidate,
        commitSha,
        version,
        channel.id === "public-mac" ? macDestinations : [channel.id],
      )
    ) {
      status = "awaiting-approval";
    } else {
      status = channel.status === "required" ? "pending" : "skipped";
    }

    deliveries.push({
      train_id: trainId,
      channel_id: channel.id,
      contract_kind: contractKind,
      status,
      baseline: channel.baseline ?? null,
      live_version: channel.liveVersion ?? null,
      approved_digest: prior?.approved_digest ?? null,
      provider_ref_json: prior?.provider_ref_json ?? null,
      readback_checklist_json: JSON.stringify(checklist),
      reason,
    });
  }

  for (const platform of DAILY_PLATFORMS) {
    const channelId = "public-" + platform;

    if (deliveries.some((d) => d.channel_id === channelId)) continue;

    const slot = dailyLedger[platform];

    if (!slot) {
      if (priorByChannel.has(channelId)) {
        deliveries.push({
          train_id: trainId,
          channel_id: channelId,
          contract_kind: "daily-native",
          status: "skipped",
          baseline: null,
          live_version: null,
          approved_digest: null,
          provider_ref_json: null,
          readback_checklist_json: JSON.stringify(
            readbackChecklistFor("daily-native", channelId),
          ),
          reason: null,
        });
      }

      continue;
    }

    const status = slot.unreadable
      ? "unreadable"
      : slot.queueUnknown
        ? "queue-unknown"
        : slot.active
          ? "active"
          : slot.claimed && !slot.verified
            ? "failed-slot-consumed"
            : slot.verified && slot.commit === commitSha
              ? "verified"
              : "skipped";

    if (
      status === "failed-slot-consumed" ||
      status === "unreadable" ||
      status === "queue-unknown"
    ) {
      warnings.push(`${channelId}:${status}`);
    }

    deliveries.push({
      train_id: trainId,
      channel_id: channelId,
      contract_kind: "daily-native",
      status,
      baseline: null,
      live_version: null,
      approved_digest: null,
      provider_ref_json: slot.commit
        ? JSON.stringify({ day: slot.day, commit: slot.commit })
        : null,
      readback_checklist_json: JSON.stringify(
        readbackChecklistFor("daily-native", channelId),
      ),
      reason:
        status === "failed-slot-consumed"
          ? `Daily ${platform} claim for ${slot.day} has no verified proof`
          : status === "queue-unknown"
            ? `Queue ownership could not be verified for daily ${platform} claim (${slot.day})`
            : status === "unreadable"
              ? `Daily ${platform} ledger entry is unreadable`
              : null,
    });
  }

  if (
    requiredChannels.length === 0 &&
    unknownChannels.length === 0 &&
    activeUnresolved.length === 0
  ) {
    nextState.requested_at_ms = null;
  }

  if (activeUnresolved.length > 0) {
    const destinations = [
      ...new Set(activeUnresolved.map((op) => op.channel_id)),
    ].sort();

    const evidenceDigest = sha256Hex(
      activeUnresolved
        .map((op) => ({
          id: op.op_id,
          channel: op.channel_id,
          kind: op.kind,
          commit: op.commit_sha ?? null,
          approved_digest: op.approved_digest ?? null,
          provider_ref: op.provider_ref_json ?? null,
        }))
        .sort((a, b) => a.id.localeCompare(b.id)),
    );

    const lines = activeUnresolved.map(
      (op) =>
        `${op.channel_id} (${op.kind} @ ${(op.commit_sha ?? "unknown").slice(0, 10)})`,
    );

    const checklists = activeUnresolved.flatMap((op) => {
      try {
        return JSON.parse(op.readback_checklist_json ?? "[]");
      } catch {
        return [];
      }
    });

    const command =
      "Inspect live provider state before any retry; automatic replay is blocked.";

    packets.push(
      buildPacket(priorPackets, {
        trainId,
        operation: "reconcile",
        commitSha,
        version,
        planDigest,
        artifactDigest: evidenceDigest,
        acceptBaseRace: false,
        destinations,
        command,
        summary: `Reconciliation required [${lines.join(", ")}]: ${[...new Set(checklists)].join("; ")}`,
      }),
    );
  }

  let debouncing = false;

  if (requiredChannels.length === 0) {
    nextState.debounce_opened_at_ms = null;
    nextState.debounce_expires_at_ms = null;
    intakePhase = inventoryDrift
      ? "inventory-drift"
      : inventoryStatus !== "ok"
        ? "inventory-unavailable"
        : "idle";
  } else if (isShipRequest || state.debounce_completed_sha === commitSha) {
    nextState.debounce_opened_at_ms = null;
    nextState.debounce_expires_at_ms = null;
    nextState.debounce_completed_sha = commitSha;

    if (!inventoryDrift && inventoryStatus === "ok") {
      intakePhase = hasUnpublishedBump ? "merged-unpublished" : "ready-to-act";
    }
  } else {
    const mainChangedSinceLastSeen = state.last_seen_main_sha !== commitSha;

    const opened = state.debounce_opened_at_ms ?? nowMs;

    const expires =
      mainChangedSinceLastSeen || !state.debounce_expires_at_ms
        ? Math.min(opened + DEBOUNCE_MAX_WAIT_MS, nowMs + DEBOUNCE_QUIET_MS)
        : state.debounce_expires_at_ms;

    if (nowMs < expires) {
      debouncing = true;
      intakePhase = "debouncing";
      nextState.debounce_opened_at_ms = opened;
      nextState.debounce_expires_at_ms = expires;
    } else {
      nextState.debounce_opened_at_ms = null;
      nextState.debounce_expires_at_ms = null;
      nextState.debounce_completed_sha = commitSha;

      if (!inventoryDrift && inventoryStatus === "ok") {
        intakePhase = hasUnpublishedBump
          ? "merged-unpublished"
          : "ready-to-act";
      }
    }
  }

  const nextTrain = {
    id: trainId,
    commit_sha: commitSha,
    version,
    intake_phase: intakePhase,
    candidate_phase: candidatePhase,
    has_unpublished_version_bump: hasUnpublishedBump ? 1 : 0,
    release_subject_valid: releaseSubjectValid ? 1 : 0,
    batch_inventory_digest: referenceInventoryDigest,
    batch_manifest_digest:
      batchContext?.manifestDigest ?? train?.batch_manifest_digest ?? null,
    notary_state: notaryState,
    notary_id: notaryId,
    producer_active: producerActive ? 1 : 0,
    lane_lease_json: laneLease ? JSON.stringify(laneLease) : null,
  };

  const finalizeInvalidations = (reason = "superseded") => {
    const seen = new Set(invalidatePacketIds.map((i) => i.packetId));

    for (const inv of collectSupersededInvalidations(
      priorPackets,
      commitSha,
      packets,
      reason,
    )) {
      if (!seen.has(inv.packetId)) {
        seen.add(inv.packetId);
        invalidatePacketIds.push(inv);
      }
    }
  };

  if (!isShipRequest && Number(memoryPressureLevel) >= 2) {
    warnings.push("deferred-memory-pressure");
    finalizeInvalidations("deferred-memory-pressure");

    return {
      status: "deferred-memory-pressure",
      exitCode: blockedExitCode,
      silent: packets.length === 0 && unknownChannels.length === 0,
      nextState,
      nextTrain,
      deliveries,
      packets,
      invalidatePacketIds,
      newUnresolvedOps,
      warnings,
    };
  }

  if (debouncing) {
    finalizeInvalidations("debouncing");

    return {
      status: "debouncing",
      exitCode: blockedExitCode,
      silent: packets.length === 0 && unknownChannels.length === 0,
      nextState,
      nextTrain,
      deliveries,
      packets,
      invalidatePacketIds,
      newUnresolvedOps,
      warnings,
    };
  }

  const publicHotPath = join(laneDir, "scripts", "public-hot.mjs");
  let interruptedPrepare = false;

  if (
    batchContext?.manifestDigest &&
    inventoryStatus === "ok" &&
    !inventoryDrift &&
    requiredChannels.length > 0
  ) {
    const destinations = requiredChannels.map((c) => c.id);

    const command = batchContext.acceptBaseRace
      ? `pnpm release:batch merge --manifest "$OPEN" --expect "${batchContext.manifestDigest}" --approve-merge --accept-base-race`
      : `Requires explicit owner acceptance of --accept-base-race against manifest ${batchContext.manifestDigest} before merging`;

    packets.push(
      buildPacket(priorPackets, {
        trainId,
        operation: "merge-batch",
        commitSha,
        version,
        planDigest,
        artifactDigest: batchContext.manifestDigest,
        acceptBaseRace: Boolean(batchContext.acceptBaseRace),
        destinations,
        command,
        summary: `Batch merge decision for manifest ${batchContext.manifestDigest.slice(0, 12)} (acceptBaseRace=${Boolean(batchContext.acceptBaseRace)})`,
      }),
    );
  }

  for (const channel of requiredChannels) {
    if (unresolvedChannelIds.has(channel.id)) {
      continue;
    }

    const kind = classifyChannelContract(channel);

    if (kind === "relay-assets" && macOwnsRelayAssets) {
      continue;
    }

    if (kind === "internal-testflight-ios" && publicMacRequired) {
      continue;
    }

    if (kind === "public-mac") {
      if (macDestinations.some((dest) => unresolvedChannelIds.has(dest))) {
        continue;
      }

      if (producerActive || laneIsOccupied) {
        continue;
      }

      if (notaryState === "submitted" && candidatePhase !== "ready") {
        const outputDir = candidate?.directory ?? "$RC_DIR";
        const command = `pnpm release:candidate status --out "${outputDir}" --commit "${commitSha}" --json`;
        packets.push(
          buildPacket(priorPackets, {
            trainId,
            operation: "reconcile-notary",
            commitSha,
            version,
            planDigest,
            artifactDigest: notaryId,
            acceptBaseRace: false,
            destinations: macDestinations,
            command,
            summary: `Notarization ${notaryId ?? "(submitted)"} in flight for ${version}; resume/check status instead of starting a new prepare`,
          }),
        );
        continue;
      }

      if (candidatePhase === "preparing") {
        interruptedPrepare = true;
        warnings.push("interrupted-prepare");
        const outputDir = candidate?.directory ?? "$OUTPUT";
        const command = `pnpm release:prepare --commit "${commitSha}" --version "${version}" --output-dir "${outputDir}" --credential-overlay "$NOTARY_OVERLAY" --host-signing-overlay "$HOST_OVERLAY"`;
        packets.push(
          buildPacket(priorPackets, {
            trainId,
            operation: "resume-prepare-public-mac",
            commitSha,
            version,
            planDigest,
            artifactDigest: null,
            acceptBaseRace: false,
            destinations: macDestinations,
            command,
            summary: `Previous prepare for ${version} (${commitSha.slice(0, 10)}) exited without active producer; inspect/resume original output dir before retrying`,
          }),
        );
        continue;
      }

      if (candidatePhase === "awaiting-checks") {
        const command = `pnpm release:candidate status --out "$RC_DIR" --commit "${commitSha}" --json`;
        packets.push(
          buildPacket(priorPackets, {
            trainId,
            operation: "revalidate-candidate",
            commitSha,
            version,
            planDigest,
            artifactDigest: candidate?.generation ?? null,
            acceptBaseRace: false,
            destinations: macDestinations,
            command,
            summary: `Candidate ${version} (${commitSha.slice(0, 10)}) awaiting checks; revalidate instead of re-preparing`,
          }),
        );
        continue;
      }

      if (!releaseSubjectValid) {
        warnings.push("needs-release-commit");
        const command = `Create and merge a reviewed release PR with subject "Release Omnyo ${version}" before preparing public-mac`;
        packets.push(
          buildPacket(priorPackets, {
            trainId,
            operation: "needs-release-commit",
            commitSha,
            version,
            planDigest,
            artifactDigest: null,
            acceptBaseRace: false,
            destinations: macDestinations,
            command,
            summary: `HEAD ${commitSha.slice(0, 10)} lacks required subject "Release Omnyo ${version}" for compiled public-mac`,
          }),
        );
        continue;
      }

      const macFlags = [];

      if (iosRequired) macFlags.push('--ios-job "$IOS_JOB"');

      if (macOwnsRelayAssets) macFlags.push("--relay-assets");

      for (const tag of macCompanionTags) {
        macFlags.push(`--${tag}-receipt "$${tag.toUpperCase()}_RECEIPT"`);
      }

      const flagSuffix = macFlags.length ? " " + macFlags.join(" ") : "";

      if (
        candidateIsReusableFor(candidate, commitSha, version, macDestinations)
      ) {
        const requestedAtArg =
          nextState.requested_at_ms !== null
            ? String(nextState.requested_at_ms)
            : "$REQUESTED_AT_MS";

        const publishCmd = `pnpm release:publish --commit "${commitSha}" --version "${version}" --output-dir "$OUTPUT"${flagSuffix} --requested-at-ms "${requestedAtArg}"`;

        const command = candidate?.inspectOnly
          ? `pnpm release:ready --commit "${commitSha}" --version "${version}" --output-dir "$OUTPUT"${flagSuffix} && ${publishCmd}`
          : publishCmd;

        packets.push(
          buildPacket(priorPackets, {
            trainId,
            operation: "publish-public-mac",
            commitSha,
            version,
            planDigest,
            artifactDigest: candidate.generation,
            acceptBaseRace: false,
            destinations: macDestinations,
            command,
            summary: `Public Mac ${version} (${commitSha.slice(0, 10)}, gen ${candidate.generation.slice(0, 12)}) ready for interactive owner publication approval`,
          }),
        );
      } else {
        const command = `pnpm release:prepare --commit "${commitSha}" --version "${version}" --output-dir "$OUTPUT"${flagSuffix} --credential-overlay "$NOTARY_OVERLAY" --host-signing-overlay "$HOST_OVERLAY"`;
        packets.push(
          buildPacket(priorPackets, {
            trainId,
            operation: "prepare-public-mac",
            commitSha,
            version,
            planDigest,
            artifactDigest: null,
            acceptBaseRace: false,
            destinations: macDestinations,
            command,
            summary: `Public Mac ${version} (${commitSha.slice(0, 10)}) requires interactive owner prepare + Apple submission approval`,
          }),
        );
      }

      continue;
    }

    if (kind === "public-hot") {
      if (producerActive || laneIsOccupied || candidatePhase === "preparing") {
        continue;
      }

      const command = `node "${publicHotPath}" --prepare --base "${channel.compiledBaseline ?? ""}" --commit "${commitSha}" --out "$OUTPUT"`;
      packets.push(
        buildPacket(priorPackets, {
          trainId,
          operation: "prepare-public-hot",
          commitSha,
          version,
          planDigest,
          artifactDigest: candidate?.hotDigest ?? null,
          acceptBaseRace: false,
          destinations: ["public-hot"],
          command,
          summary: `Public hot update candidate at ${commitSha.slice(0, 10)} (uses lane copy of public-hot.mjs)`,
        }),
      );
      continue;
    }

    if (kind === "chibistack-bundle") {
      const flag = channel.id === "omnyo-demo" ? "--demo" : "--landing";
      const command = `node scripts/deploy-hosted-release.mjs ${flag} --prepare --commit "${commitSha}" --version "${version}" --out "$OUTPUT"`;
      packets.push(
        buildPacket(priorPackets, {
          trainId,
          operation: "prepare-chibistack",
          commitSha,
          version,
          planDigest,
          artifactDigest: null,
          acceptBaseRace: false,
          destinations: [channel.id],
          command,
          summary: `Signed Chibistack bundle for ${channel.id} at exact main ${commitSha.slice(0, 10)}`,
        }),
      );
      continue;
    }

    if (kind === "relay-deploy") {
      const command = `node scripts/deploy-hosted-release.mjs --relay --deploy --commit "${commitSha}" --version "${version}"`;
      packets.push(
        buildPacket(priorPackets, {
          trainId,
          operation: "relay-deploy",
          commitSha,
          version,
          planDigest,
          artifactDigest: null,
          acceptBaseRace: false,
          destinations: ["omnyo-relay"],
          command,
          summary: `Full Coolify + Kuma relay container deploy at exact main ${commitSha.slice(0, 10)} (separate from Chibistack bundles)`,
        }),
      );
      continue;
    }

    if (kind === "relay-assets") {
      const relayProof = Array.isArray(candidate?.hostedProofs)
        ? candidate.hostedProofs.find(
            (h) =>
              h &&
              h.id === "omnyo-relay" &&
              h.commit === commitSha &&
              HEX64_PATTERN.test(h.digest ?? ""),
          )
        : null;

      if (
        relayProof &&
        candidateIsReusableFor(candidate, commitSha, version, ["omnyo-relay"])
      ) {
        const stagedDist = relayProof.stage
          ? join(candidate.directory ?? "$RC_DIR", relayProof.stage, "dist")
          : join(candidate.directory ?? "$RC_DIR", "omnyo-relay", "dist");

        const command = `pnpm relay:upload-public-assets --dist "${stagedDist}"`;
        packets.push(
          buildPacket(priorPackets, {
            trainId,
            operation: "upload-relay-assets",
            commitSha,
            version,
            planDigest,
            artifactDigest: relayProof.digest,
            acceptBaseRace: false,
            destinations: ["omnyo-relay"],
            command,
            summary: `Upload verified relay public assets (digest ${relayProof.digest.slice(0, 12)}) at ${commitSha.slice(0, 10)}`,
          }),
        );
      } else {
        const command = `pnpm release:candidate refresh --commit "${commitSha}" --inputs "$INPUTS" --out "$RC_DIR" --approve-prepare`;
        packets.push(
          buildPacket(priorPackets, {
            trainId,
            operation: "prepare-relay-assets",
            commitSha,
            version,
            planDigest,
            artifactDigest: null,
            acceptBaseRace: false,
            destinations: ["omnyo-relay"],
            command,
            summary: `Stage and verify relay public assets at ${commitSha.slice(0, 10)} before uploading (never upload mutable apps/app/dist)`,
          }),
        );
      }

      continue;
    }

    if (kind === "internal-testflight-ios") {
      if (producerActive || laneIsOccupied || candidatePhase === "preparing") {
        continue;
      }

      const command = `pnpm release:candidate refresh --commit "${commitSha}" --inputs "$IOS_INPUTS" --out "$IOS_OUTPUT" --approve-prepare`;
      packets.push(
        buildPacket(priorPackets, {
          trainId,
          operation: "prepare-ios",
          commitSha,
          version,
          planDigest,
          artifactDigest: null,
          acceptBaseRace: false,
          destinations: ["internal-testflight-ios"],
          command,
          summary: `Internal TestFlight iOS ${version} (${commitSha.slice(0, 10)}) requires interactive owner approval`,
        }),
      );
    }
  }

  finalizeInvalidations("superseded");

  const hasDailyAlert = deliveries.some(
    (d) =>
      d.contract_kind === "daily-native" &&
      (d.status === "failed-slot-consumed" ||
        d.status === "unreadable" ||
        d.status === "queue-unknown"),
  );

  const status =
    candidatePhase === "submission-uncertain"
      ? "submission-uncertain"
      : activeUnresolved.length > 0 ||
          (candidatePhase === "preparing" &&
            !producerActive &&
            !laneIsOccupied &&
            notaryState === "submitted")
        ? "reconcile-required"
        : unknownChannels.length > 0
          ? "baseline-unknown"
          : interruptedPrepare
            ? "interrupted-prepare"
            : candidatePhase === "preparing" ||
                candidatePhase === "awaiting-checks"
              ? candidatePhase
              : candidatePhase === "ready" &&
                  requiredChannels.some((c) =>
                    candidateIsReusableFor(
                      candidate,
                      commitSha,
                      version,
                      c.id === "public-mac" ? macDestinations : [c.id],
                    ),
                  )
                ? "ready"
                : requiredChannels.length === 0
                  ? hasDailyAlert
                    ? "daily-attention"
                    : "idle"
                  : "action-available";

  return {
    status,
    exitCode: blockedExitCode,
    silent:
      status === "idle" &&
      !inventoryDrift &&
      inventoryStatus === "ok" &&
      unknownChannels.length === 0 &&
      !hasDailyAlert &&
      packets.length === 0,
    nextState,
    nextTrain,
    deliveries,
    packets,
    invalidatePacketIds,
    newUnresolvedOps,
    warnings,
  };
}
