import { createHash, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { directMachineOrigin } from "@omnyo/host-daemon-contract";
import {
  getAppSettings,
  getLatestSessionForHost,
  serverAccessRetirements,
} from "@omnyo/db";
import type { HostDirectAccessCoordinatorStatus } from "@omnyo/server-contract";
import type { WorkSessionDeps } from "../../types.js";
import { ApiError } from "../../errors.js";

type Deps = Pick<WorkSessionDeps, "db">;

export type DirectAccessHold =
  | { kind: "reserving" }
  | { kind: "challenge"; challenge: string };

export type DirectProofStage =
  | { kind: "probing"; http: boolean; ws: boolean }
  | { kind: "committed" }
  | { kind: "primary" }
  | { kind: "release-uncertain" };

type Proof = {
  kind: "handoff" | "current-primary";
  hostId: string;
  challenge: string;
  serverUrl: string;
  expectedSessionId: string;
  expiresAt: number;
  stage: DirectProofStage;
  resolvePrimary: () => void;
  primaryReady: Promise<void>;
};

interface RouteProbe {
  hostId: string;
  sessionId: string;
  origin: string;
  receipt: string;
  expiresAt: number;
}

type State = {
  routeProbes: Map<string, RouteProbe>;
  instanceId: string;
  holds: Map<string, DirectAccessHold>;
  proofs: Map<string, Proof>;
  lanes: Map<string, Promise<void>>;
};

const states = new WeakMap<Deps["db"], State>();

export function isDirectProofPrimary(proof: Proof): boolean {
  return proof.stage.kind === "primary";
}

export function directAccessState(deps: Deps): State {
  let state = states.get(deps.db);

  if (!state) {
    state = {
      instanceId: randomUUID(),
      routeProbes: new Map(),
      holds: new Map(),
      proofs: new Map(),
      lanes: new Map(),
    };
    states.set(deps.db, state);
  }

  return state;
}

// INVARIANT: Temporary routes never acquire a handoff hold or retire the Connect grant.
export function offerMachineRoute(
  deps: Deps,
  hostId: string,
  sessionId: string,
) {
  const url = directMachineOrigin(getAppSettings(deps.db).machineServerUrl);

  if (!url || isDirectAccessHeld(deps, hostId)) return null;
  const probes = directAccessState(deps).routeProbes;
  const now = Date.now();

  for (const [key, probe] of probes) {
    if (probe.expiresAt <= now || probe.hostId === hostId) probes.delete(key);
  }

  if (probes.size >= 512) return null;
  const challenge = randomUUID();
  const receipt = randomUUID();
  probes.set(challenge, {
    hostId,
    sessionId,
    origin: url.origin,
    receipt,
    expiresAt: now + 15_000,
  });

  return { origin: url.origin, challenge, receipt };
}

export function takeMachineRouteReceipt(
  deps: Deps,
  challenge: string,
  host: string | undefined,
) {
  const probes = directAccessState(deps).routeProbes;
  const probe = probes.get(challenge);

  if (!probe) return null;
  probes.delete(challenge);

  if (
    probe.expiresAt <= Date.now() ||
    new URL(probe.origin).host !== host ||
    directMachineOrigin(getAppSettings(deps.db).machineServerUrl)?.origin !==
      probe.origin ||
    getLatestSessionForHost(deps.db, { hostId: probe.hostId })?.id !==
      probe.sessionId ||
    isDirectAccessHeld(deps, probe.hostId)
  )
    return null;

  return probe.receipt;
}

export function getDirectRetirement(deps: Deps, hostId: string) {
  return (
    deps.db
      .select()
      .from(serverAccessRetirements)
      .where(eq(serverAccessRetirements.hostId, hostId))
      .get() ?? null
  );
}

export function isDirectAccessHeld(deps: Deps, hostId: string): boolean {
  const state = directAccessState(deps);

  if (state.holds.has(hostId)) return true;
  const row = getDirectRetirement(deps, hostId);

  return row !== null && row.primaryProofRuntimeId !== state.instanceId;
}

export function directAccessCoordinatorStatus(
  deps: Deps,
  hostId: string,
): HostDirectAccessCoordinatorStatus {
  const state = directAccessState(deps);
  const hold = state.holds.get(hostId);
  const row = getDirectRetirement(deps, hostId);

  const challenge =
    hold?.kind === "challenge"
      ? hold.challenge
      : hold?.kind === "reserving"
        ? null
        : (row?.challenge ?? null);

  const proof = challenge === null ? undefined : state.proofs.get(challenge);

  return {
    held: isDirectAccessHeld(deps, hostId),
    phase:
      hold?.kind === "reserving"
        ? "reserving"
        : proof?.stage.kind === "release-uncertain"
          ? "release-uncertain"
          : row !== null
            ? row.primaryProofRuntimeId === state.instanceId
              ? "retirement-pending"
              : "awaiting-primary"
            : hold !== undefined
              ? "probing"
              : "idle",
    instanceId: state.instanceId,
    sessionId:
      proof?.expectedSessionId ??
      getLatestSessionForHost(deps.db, { hostId })?.id ??
      null,
    ownerFingerprint:
      challenge === null
        ? null
        : createHash("sha256").update(challenge).digest("hex"),
  };
}

export function assertDirectAccessAdmission(deps: Deps, hostId: string): void {
  if (isDirectAccessHeld(deps, hostId))
    throw new ApiError(
      409,
      "direct_access_held",
      "Machine admission is held for a direct access handoff",
    );
}

export function withServerAccessLane<T>(
  deps: Deps,
  hostId: string,
  work: () => Promise<T>,
): Promise<T> {
  const lanes = directAccessState(deps).lanes;
  const previous = lanes.get(hostId) ?? Promise.resolve();
  const task = previous.catch(() => undefined).then(work);

  const tail = task.then(
    () => undefined,
    () => undefined,
  );

  lanes.set(hostId, tail);
  void tail.then(() => {
    if (lanes.get(hostId) === tail) lanes.delete(hostId);
  });

  return task;
}

export function createDirectProof(
  deps: Deps,
  hostId: string,
  serverUrl: string,
  oldSessionId: string,
): Proof {
  return createProof(deps, hostId, serverUrl, oldSessionId, "handoff");
}

export function createCurrentPrimaryProof(
  deps: Deps,
  hostId: string,
  serverUrl: string,
  sessionId: string,
): Proof {
  return createProof(deps, hostId, serverUrl, sessionId, "current-primary");
}

function createProof(
  deps: Deps,
  hostId: string,
  serverUrl: string,
  expectedSessionId: string,
  kind: Proof["kind"],
): Proof {
  const state = directAccessState(deps);
  const challenge = randomUUID();
  let resolvePrimary!: () => void;

  const primaryReady = new Promise<void>((resolve) => {
    resolvePrimary = resolve;
  });

  const proof: Proof = {
    kind,
    hostId,
    challenge,
    serverUrl,
    expectedSessionId,
    expiresAt: Date.now() + 30_000,
    stage: { kind: "probing", http: false, ws: false },
    resolvePrimary,
    primaryReady,
  };

  if (kind === "handoff") {
    state.holds.set(hostId, { kind: "challenge", challenge });
  }

  state.proofs.set(challenge, proof);

  return proof;
}

export function observeDirectProof(
  deps: Deps & Pick<WorkSessionDeps, "hub">,
  input: { hostId: string; challenge: string; instanceId: string },
  kind: "http" | "ws",
) {
  const state = directAccessState(deps),
    proof = state.proofs.get(input.challenge);

  if (
    input.instanceId !== state.instanceId ||
    !proof ||
    proof.hostId !== input.hostId ||
    proof.expiresAt < Date.now() ||
    proof.stage.kind !== "probing" ||
    (proof.kind === "current-primary" &&
      deps.hub.getDaemonSessionIdForHost(input.hostId) !==
        proof.expectedSessionId)
  )
    throw new ApiError(
      409,
      "direct_access_proof_refused",
      "Direct route challenge is invalid",
    );

  proof.stage = {
    kind: "probing",
    http: kind === "http" ? true : proof.stage.http,
    ws: kind === "ws" ? true : proof.stage.ws,
  };

  return {
    ok: true as const,
    challenge: proof.challenge,
    instanceId: state.instanceId,
  };
}

export function confirmDirectPrimary(
  deps: Deps,
  hostId: string,
  sessionId: string,
  challenge: string | undefined,
): void {
  if (!challenge) return;

  const state = directAccessState(deps),
    proof = state.proofs.get(challenge),
    row = getDirectRetirement(deps, hostId),
    hold = state.holds.get(hostId);

  if (
    proof?.kind !== "handoff" ||
    proof.stage.kind !== "committed" ||
    proof.expiresAt < Date.now() ||
    proof.hostId !== hostId ||
    hold?.kind !== "challenge" ||
    hold.challenge !== challenge ||
    proof.expectedSessionId === sessionId ||
    row?.challenge !== challenge ||
    row.serverUrl !== proof.serverUrl
  )
    return;
  deps.db
    .update(serverAccessRetirements)
    .set({ primaryProofRuntimeId: state.instanceId })
    .where(eq(serverAccessRetirements.hostId, hostId))
    .run();
  proof.stage = { kind: "primary" };
  state.holds.delete(hostId);
  proof.resolvePrimary();
}
