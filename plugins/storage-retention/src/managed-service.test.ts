import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ThreadWorkSummary } from "@omnyo/domain";
import {
  createFakePluginHost,
  makeHostResponse,
  makeThreadResponse,
} from "@omnyo/plugin-sdk/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerManagedAgent } from "./managed-agent.js";
import { createManagedHost } from "./managed-host.js";
import { createManagedService } from "./managed-service.js";
import {
  MANAGED_HOLDING_MS,
  managedHostContract,
  managedLifecycleState,
  transitionManagedLifecycle,
  type ManagedAllocation,
  type ManagedPolicyDraft,
} from "./managed-contract.js";

const scratch = path.join(os.homedir(), "scratch", "omnyo");

const largeTreeRoot = process.env.OMNYO_RETENTION_LARGE_TREE_ROOT;

const directories: string[] = [];

const hosts: ReturnType<typeof createFakePluginHost>[] = [];

const OWNER = "thr_owner";

const OTHER = "thr_other";

const CONSUMER = "thr_consumer";

const PROJECT = "proj_test";

const HOST = "host_test";

afterEach(
  async () => {
    vi.restoreAllMocks();
    await Promise.all(hosts.splice(0).map((host) => host.harness.dispose()));

    for (const directory of directories.splice(0)) {
      await fs.rm(directory, { recursive: true });
      await expect(fs.stat(directory)).rejects.toMatchObject({
        code: "ENOENT",
      });
    }
  },
  largeTreeRoot ? 60_000 : undefined,
);

function settledWork(
  overrides: Partial<ThreadWorkSummary> = {},
): ThreadWorkSummary {
  return {
    revision: "fixture",
    basis: "fixture",
    primary: {
      label: "open",
      reason: { code: "fixture", text: "Current fixture facts." },
    },
    activity: [],
    requiredInput: [],
    optionalInput: [],
    failures: [],
    waits: [],
    nextActors: [],
    assessment: {
      availability: "missing",
      reason: "No model assessment is required.",
      sourceSeq: null,
      suggestion: "unavailable",
      noSuggestionReason: null,
      waitingOn: null,
      ask: null,
      recap: null,
    },
    postponement: null,
    archive: {
      eligible: true,
      recommended: false,
      reason: "The fixture is settled.",
    },
    ...overrides,
  };
}

function exact(item: ManagedAllocation) {
  return {
    id: item.id,
    revision: item.revision,
    snapshotDigest: item.snapshot?.digest ?? null,
  };
}

function adminExact(item: ManagedAllocation) {
  if (item.snapshot === null)
    throw new Error("Fixture needs an inspected allocation.");

  return {
    hostId: item.hostId,
    id: item.id,
    revision: item.revision,
    snapshotDigest: item.snapshot.digest,
  };
}

async function fixture(
  options: Pick<
    Parameters<typeof createManagedHost>[0],
    "fault" | "inspectProcesses"
  > & {
    omitInlineWork?: boolean;
    scratchRoot?: string;
  } = {},
) {
  if (options.scratchRoot === undefined)
    await fs.mkdir(scratch, { recursive: true });
  else if (!path.isAbsolute(options.scratchRoot))
    throw new Error("Provide an absolute managed scratch directory.");

  const directory = await fs.mkdtemp(
    path.join(options.scratchRoot ?? scratch, "managed-service-fixture-"),
  );

  directories.push(directory);
  const homeDirectory = path.join(directory, "home");
  await fs.mkdir(homeDirectory);
  let clock = 1_000;
  let failTransition: string | null = null;
  let failedOwnerEnd: "before" | "after" | null = null;
  let failedNativeRelease: "before" | "after" | null = null;
  let connected = true;
  let peerConnected = true;
  let peerAllocations: ManagedAllocation[] = [];
  let inventoryFailure = false;
  let localListFailure = false;
  let failRefresh = false;
  const unavailable = new Set<string>();
  const factReads: string[] = [];
  let listed: ManagedAllocation[] | null = null;
  let reviewStarted: (() => void) | null = null;
  let resumeReview: (() => void) | null = null;
  let transitionStarted: (() => void) | null = null;

  const subscriptions = new Set<
    Parameters<
      ReturnType<typeof createFakePluginHost>["api"]["sdk"]["subscribe"]
    >[0]
  >();

  const threads = new Map(
    [OWNER, OTHER, CONSUMER].map((id) => [
      id,
      makeThreadResponse({
        id,
        projectId: PROJECT,
        status: "idle",
        work: settledWork(),
      }),
    ]),
  );

  const native = createManagedHost({
    dataDir: path.join(directory, "data"),
    homeDirectory,
    now: () => clock,
    inspectProcesses:
      options.inspectProcesses ?? (async () => ({ kind: "idle" })),
    volumeIdentity: async () => null,
    fault: options.fault,
  });

  const calls: string[] = [];
  const callTimeouts: Array<{ method: string; timeoutMs?: number }> = [];

  const host = createFakePluginHost({
    pluginId: "storage-retention",
    agentSkillIds: ["storage-retention"],
    experimental_hostEntry: true,
    experimental_callHostRpc: async (call) => {
      calls.push(call.method);
      callTimeouts.push({ method: call.method, timeoutMs: call.timeoutMs });

      switch (call.method) {
        case "managedAllocate":
          return native.managedAllocate(
            managedHostContract.managedAllocate.input.parse(call.input),
            call.signal,
          );
        case "managedInspect":
          return native.managedInspect(
            managedHostContract.managedInspect.input.parse(call.input),
            call.signal,
          );
        case "managedList":
          if (call.hostId === "host_peer") {
            if (inventoryFailure)
              throw new Error("Private transport details must stay private.");

            return peerAllocations;
          }

          if (localListFailure && call.input === null)
            throw new Error("Full list exceeded its metadata bound.");

          if (
            failRefresh &&
            calls.filter((name) => name === "managedList").length > 1
          )
            throw new Error(
              "The complete allocation list exceeded its metadata bound. Private detail.",
            );

          return (
            listed ??
            native.managedList(
              managedHostContract.managedList.input.parse(call.input),
            )
          );
        case "managedListErrors":
          return call.hostId === "host_peer" ? [] : native.managedListErrors();
        case "managedReceiptPreview":
          return native.managedReceiptPreview(
            managedHostContract.managedReceiptPreview.input.parse(call.input),
            call.signal,
          );
        case "managedReceiptRepair":
          return native.managedReceiptRepair(
            managedHostContract.managedReceiptRepair.input.parse(call.input),
            call.signal,
          );
        case "managedInvestigate":
          return native.managedInvestigate(
            managedHostContract.managedInvestigate.input.parse(call.input),
            call.signal,
          );
        case "managedReinstate":
          return native.managedReinstate(
            managedHostContract.managedReinstate.input.parse(call.input),
            call.signal,
          );
        case "managedOwnerDecision": {
          const input = managedHostContract.managedOwnerDecision.input.parse(
            call.input,
          );

          if (
            input.decision.action === "owner-ended" &&
            failedOwnerEnd === "before"
          )
            throw new Error("Fixture owner-end grant outcome is unknown.");

          if (
            input.decision.action === "release" &&
            failedNativeRelease === "before"
          )
            throw new Error("Fixture native release outcome is unknown.");
          const result = await native.managedOwnerDecision(input, call.signal);

          if (
            input.decision.action === "release" &&
            failedNativeRelease === "after"
          )
            throw new Error("Fixture native release outcome is unknown.");

          if (
            input.decision.action === "owner-ended" &&
            failedOwnerEnd === "after"
          )
            throw new Error("Fixture owner-end grant outcome is unknown.");

          return result;
        }

        case "managedReview":
          if (reviewStarted !== null) {
            reviewStarted();
            await new Promise<void>((resolve, reject) => {
              resumeReview = resolve;
              call.signal?.addEventListener(
                "abort",
                () => reject(new Error("Fixture review was cancelled.")),
                { once: true },
              );
            });
          }

          return native.managedReview(
            managedHostContract.managedReview.input.parse(call.input),
            call.signal,
          );
        case "managedTransition": {
          const input = managedHostContract.managedTransition.input.parse(
            call.input,
          );

          if (input.id === failTransition)
            throw new Error("Fixture transport failed.");

          if (transitionStarted !== null) {
            transitionStarted();
            await new Promise<void>((_resolve, reject) =>
              call.signal?.addEventListener(
                "abort",
                () => reject(new Error("Fixture transition was cancelled.")),
                { once: true },
              ),
            );
          }

          return native.managedTransition(input, call.signal);
        }

        case "managedReconcile":
          return native.managedReconcile(
            managedHostContract.managedReconcile.input.parse(call.input),
            call.signal,
          );
        default:
          throw new Error(`Unexpected host method ${call.method}`);
      }
    },
    sdk: {
      subscribe: (subscription) => {
        subscriptions.add(subscription);

        return () => {
          subscriptions.delete(subscription);
        };
      },
      hosts: {
        list: async () => [
          makeHostResponse({
            id: HOST,
            status: connected ? "connected" : "disconnected",
          }),
          makeHostResponse({
            id: "host_peer",
            status: peerConnected ? "connected" : "disconnected",
          }),
        ],
      },
      threads: {
        get: async ({ threadId }) => {
          factReads.push(threadId);
          const thread = threads.get(threadId);

          if (unavailable.has(threadId) || thread === undefined)
            throw new Error("Thread not found or temporarily unavailable.");

          return {
            ...thread,
            work: options.omitInlineWork ? null : thread.work,
            host: makeHostResponse({ id: HOST, status: "connected" }),
          };
        },
        experimental_work: async ({ threadId }) => {
          const thread = threads.get(threadId);

          if (unavailable.has(threadId) || thread?.work == null)
            throw new Error("Work facts unavailable.");

          return thread.work;
        },
      },
    },
  });

  hosts.push(host);
  let service = createManagedService(host.api, () => clock);
  let recovery = new AbortController();
  service.startParticipantMonitor(recovery.signal);

  const context = (
    threadId = OWNER,
    signal = new AbortController().signal,
  ) => ({ threadId, projectId: PROJECT, signal });

  async function allocate(
    disposition:
      | "disposable-when-owner-ends"
      | "keep-until-released" = "keep-until-released",
    threadId = OWNER,
    requestKey = "fixture",
    role: "verification" | "build" = "verification",
  ) {
    const state = await service.owner(
      {
        request: {
          action: "allocate",
          disposition,
          requestKey,
          storage: {
            role,
            budgetBytes: 1024 ** 2,
            minimumFreeBytes: 1024 ** 2,
            restoreInputs: [],
          },
          purpose: "Focused managed service fixture",
        },
      },
      context(threadId),
    );

    const item = state.allocations[0];

    if (!item) throw new Error("Fixture allocation missing.");

    return item;
  }

  async function inspect(item: ManagedAllocation, threadId = OWNER) {
    const state = await service.owner(
      { request: { action: "inspect", id: item.id } },
      context(threadId),
    );

    const observed = state.allocations[0];

    if (!observed) throw new Error("Fixture inspect missing.");

    return observed;
  }

  async function release(
    item: ManagedAllocation,
    retainedOutputs: NonNullable<
      ManagedAllocation["closeout"]
    >["retainedOutputs"] = [],
  ) {
    const observed = await inspect(item);

    return (
      await service.owner(
        {
          request: {
            action: "release",
            closeout: { outcome: "success", retainedOutputs },
            ...exact(observed),
            reason: "The fixture is no longer needed.",
          },
        },
        context(),
      )
    ).allocations[0]!;
  }

  async function configure(policy: ManagedPolicyDraft) {
    const preview = await service.request({ action: "policy-preview", policy });

    if (!preview.preview) throw new Error("Fixture preview missing.");

    return service.request({
      action: "configure",
      policy,
      expectedRevision: preview.policy.revision,
      previewDigest: preview.preview.digest,
    });
  }

  return {
    host,
    native,
    directory,
    threads,
    calls,
    callTimeouts,
    unavailable,
    context,
    allocate,
    inspect,
    release,
    configure,
    get service() {
      return service;
    },
    stopRecovery() {
      recovery.abort();
    },
    restart() {
      recovery.abort();
      service = createManagedService(host.api, () => clock);
      recovery = new AbortController();
      service.startParticipantMonitor(recovery.signal);
    },
    setClock(value: number) {
      clock = value;
    },
    fail(id: string | null) {
      failTransition = id;
    },
    failOwnerEnd(stage: "before" | "after" | null) {
      failedOwnerEnd = stage;
    },
    failNativeRelease(stage: "before" | "after" | null = "after") {
      failedNativeRelease = stage;
    },
    offline() {
      connected = false;
    },
    online() {
      connected = true;
    },
    async peer(online: boolean, items: ManagedAllocation[] = []) {
      peerConnected = online;
      peerAllocations = items;
      await host.api.storage.kv.set("managed-cleanup.hosts.v1", [
        HOST,
        "host_peer",
      ]);
    },
    failRefresh(value: boolean) {
      failRefresh = value;
    },
    failLocalList(failed = true) {
      localListFailure = failed;
    },
    failInventory() {
      inventoryFailure = true;
    },
    factReads,
    overrideList(items: ManagedAllocation[]) {
      listed = items;
    },
    pauseReview() {
      return new Promise<void>((resolve) => {
        reviewStarted = resolve;
      });
    },
    resumeReview() {
      resumeReview?.();
    },
    pauseTransition() {
      return new Promise<void>((resolve) => {
        transitionStarted = resolve;
      });
    },
    resumeTransitions() {
      transitionStarted = null;
    },
    emitChange(threadId: string) {
      for (const subscription of subscriptions)
        if (subscription.event === "thread:changed")
          subscription.callback({
            type: "changed",
            entity: "thread",
            id: threadId,
            changes: ["work-changed"],
          });
    },
    subscriptions,
  };
}

it("backs off a timed out scan across restarts without delaying another folder", async () => {
  const f = await fixture();
  const item = await f.allocate("disposable-when-owner-ends");
  const owner = { ...f.threads.get(OWNER)!, archivedAt: 1000 };
  f.threads.set(OWNER, owner);
  const grant = vi.spyOn(f.native, "managedOwnerDecision");

  const fail = () =>
    grant.mockRejectedValueOnce(
      new DOMException("Fixture host scan timed out", "TimeoutError"),
    );

  fail();
  const failed = await f.service.lifecycle("thread.archived", owner);
  expect(failed.failures[0]?.message).toContain("timeout");
  expect(grant).toHaveBeenCalledTimes(1);
  const other = await f.allocate("disposable-when-owner-ends", OTHER, "other");
  f.threads.set(OTHER, { ...f.threads.get(OTHER)!, archivedAt: 1000 });
  let current = 1000;

  const delays = [15, 60, 360, 360];

  for (const [index, delay] of delays.entries()) {
    f.restart();
    current += delay * 60_000;
    f.setClock(current - 1);
    f.calls.length = 0;
    grant.mockClear();

    const [state] = await Promise.all([
      f.service.reconcile(),
      f.service.reconcile(),
    ]);

    expect(f.calls.filter((name) => name === "managedList")).toHaveLength(1);
    expect(state.allocations.find((a) => a.id === item.id)?.hold).toBeTruthy();
    expect(state.allocations.find((a) => a.id === other.id)?.phase).toBe(
      "proposed",
    );
    expect(grant.mock.calls.some(([input]) => input.id === item.id)).toBe(
      false,
    );
    expect(f.calls.filter((name) => name === "managedInspect")).toHaveLength(
      delay === 15 ? 1 : 0,
    );
    f.setClock(current);

    if (index < delays.length - 1) fail();
    grant.mockClear();
    await f.service.reconcile();
    expect(grant).toHaveBeenCalledTimes(1);
  }

  expect(
    (await f.service.state()).allocations.find((a) => a.id === item.id)?.phase,
  ).toBe("proposed");
});

it("permits a new owner end after reopening during backoff", async () => {
  const f = await fixture();
  const item = await f.allocate("disposable-when-owner-ends");
  const owner = f.threads.get(OWNER)!;
  const archived = { ...owner, archivedAt: 1000 };
  f.threads.set(OWNER, archived);
  const grant = vi.spyOn(f.native, "managedOwnerDecision");
  grant.mockRejectedValueOnce(
    new DOMException("Fixture timeout", "TimeoutError"),
  );
  await f.service.lifecycle("thread.archived", archived);
  f.threads.set(OWNER, owner);
  await f.service.lifecycle("thread.unarchived", owner);
  const next = { ...owner, archivedAt: 2000 };
  f.threads.set(OWNER, next);
  f.setClock(2000);
  const state = await f.service.lifecycle("thread.archived", next);
  expect(state.allocations[0]).toMatchObject({
    id: item.id,
    phase: "proposed",
  });
});

it("aborts a pending owner-end scan as soon as the owner reopens", async () => {
  const f = await fixture();
  const item = await f.allocate("disposable-when-owner-ends");
  const original = f.threads.get(OWNER)!;
  const archived = { ...original, archivedAt: 1000 };
  f.threads.set(OWNER, archived);
  f.failOwnerEnd("before");
  await f.service.lifecycle("thread.archived", archived);
  f.failOwnerEnd(null);
  let start!: (signal: AbortSignal) => void;

  const started = new Promise<AbortSignal>((resolve) => {
    start = resolve;
  });

  vi.spyOn(f.native, "managedOwnerDecision").mockImplementationOnce(
    async (_input, signal) => {
      start(signal!);

      return new Promise((_resolve, reject) => {
        signal!.addEventListener("abort", () => reject(signal!.reason), {
          once: true,
        });
      });
    },
  );
  const pending = f.service.reconcile();
  const signal = await started;
  f.threads.set(OWNER, original);
  const reopen = f.service.lifecycle("thread.unarchived", original);
  expect(signal.aborted).toBe(true);
  await Promise.all([pending, reopen]);
  expect(f.calls).not.toContain("managedTransition");
  expect((await f.native.managedList())[0]).toMatchObject({
    id: item.id,
    grant: null,
  });
  await expect(fs.stat(item.path)).resolves.toBeDefined();
});

it("gives a previously timed out scan a separate deadline and still cancels it at the limit", async () => {
  const f = await fixture();
  const item = await f.allocate("disposable-when-owner-ends");
  const archived = { ...f.threads.get(OWNER)!, archivedAt: 1000 };
  f.threads.set(OWNER, archived);
  const inspect = vi.spyOn(f.native, "managedInspect");
  inspect.mockRejectedValueOnce(
    new DOMException("Fixture timeout", "TimeoutError"),
  );
  await f.service.lifecycle("thread.archived", archived);
  f.restart();
  await f.service.reconcile();
  expect(inspect).toHaveBeenCalledTimes(1);
  f.setClock(1000 + 15 * 60_000);
  const schedule = new AbortController();
  const worker = new AbortController();
  const original = AbortSignal.timeout;
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) =>
    ms === 30_000
      ? schedule.signal
      : ms === 300_000
        ? worker.signal
        : original(ms),
  );
  inspect.mockImplementationOnce(async (_input, signal) => {
    schedule.abort();
    expect(signal!.aborted).toBe(false);
    worker.abort();
    signal!.throwIfAborted();
    throw new Error("Missing worker deadline");
  });
  const result = await f.service.reconcile();
  expect(inspect).toHaveBeenCalledTimes(2);
  expect(result.failures[0]?.message).toContain("reconciliation-deadline");
  expect(result.allocations[0]).toMatchObject({ id: item.id, grant: null });
  expect(f.calls).not.toContain("managedTransition");
  await expect(fs.stat(item.path)).resolves.toBeDefined();
});

it("scopes scans to the triggering participant or host and retains shared capacity checks", async () => {
  const f = await fixture();
  const item = await f.allocate("disposable-when-owner-ends");
  await f.allocate("keep-until-released", OTHER, "other");
  const archived = { ...f.threads.get(OWNER)!, archivedAt: 1000 };
  f.threads.set(OWNER, archived);
  f.calls.length = 0;
  await f.service.lifecycle("thread.archived", {
    ...f.threads.get(OTHER)!,
    archivedAt: 1000,
  });
  expect(f.calls).not.toContain("managedInspect");
  await f.configure({
    mode: "owner-approved",
    budgetScope: "shared",
    quarantineBudgetBytes: 100000,
    automaticExpiry: false,
  });
  await f.peer(true);
  await f.service.reconcile(undefined, "host_peer");
  expect(f.calls).not.toContain("managedInspect");
  await f.peer(false);
  const result = await f.service.reconcile(undefined, HOST);
  expect(
    result.allocations.find((a) => a.id === item.id)?.hold?.message,
  ).toContain("host_peer (offline)");
  expect(f.calls).not.toContain("managedTransition");
});

async function legacyReceiptFixture(ownerEnded = false) {
  const f = await fixture();

  const work = settledWork({
    producerEpoch: "c".repeat(64),
    unarchiveRevision: 7,
  });

  const owner = { ...f.threads.get(OWNER)!, work };
  f.threads.set(OWNER, owner);
  const item = await f.allocate("disposable-when-owner-ends");
  const target = path.join(f.directory, "retained");
  await fs.writeFile(path.join(item.path, "stage"), "final");
  await fs.writeFile(target, "final");

  const released = await f.release(item, [
    { path: target, reason: "Final proof", removalCondition: "Retired" },
  ]);

  const approved = await f.native.managedReview(exact(released));
  f.threads.set(OWNER, { ...owner, archivedAt: 2000 });
  f.setClock(2000);
  await f.configure({
    mode: "owner-approved",
    automaticExpiry: true,
    quarantineBudgetBytes: 1,
  });
  await f.service.reconcile();

  const file = path.join(
    f.directory,
    "data",
    "managed-cleanup",
    "allocations",
    item.id + ".json",
  );

  const record = JSON.parse(await fs.readFile(file, "utf8"));
  delete record.outputVerification;
  delete record.phase.authority.grant.continuity;

  if (ownerEnded)
    record.phase.authority.grant = { kind: "owner-ended", at: 2000 };
  await fs.writeFile(file, JSON.stringify(record));
  f.restart();
  f.calls.length = 0;

  return {
    f,
    file,
    target,
    request: { action: "receipt-preview", ...adminExact(approved) },
  };
}

it.each([false, true])(
  "repairs one archived legacy receipt with a separate review and normal quarantine (owner end %s)",
  async (ownerEnded) => {
    const { f, file, target, request } = await legacyReceiptFixture(ownerEnded);
    const before = await fs.readFile(file);
    const preview = await f.service.request(request);
    expect(f.calls).toEqual(["managedReceiptPreview"]);
    expect(await fs.readFile(file)).toEqual(before);
    expect(preview.allocations[0]?.outputVerification).toBeUndefined();
    expect(preview.preview?.receiptOutputs).toEqual([
      {
        path: target,
        sourceRelativePath: "stage",
        sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
      },
    ]);

    const apply = {
      ...request,
      action: "receipt-repair",
      previewDigest: preview.preview!.digest,
    };

    await expect(
      f.service.request({ ...apply, previewDigest: "0".repeat(64) }),
    ).rejects.toThrow("preview");
    expect(f.calls).not.toContain("managedReceiptRepair");
    const [updated] = (await f.service.request(apply)).allocations;
    expect(updated).toMatchObject({
      phase: "proposed",
      reviewedAt: null,
      grant: {
        kind: ownerEnded ? "owner-ended" : "native-release",
        recovery: true,
      },
      outputVerification: { outputs: preview.preview!.receiptOutputs },
    });
    await expect(f.service.request(apply)).rejects.toThrow();
    await f.configure({
      mode: "owner-approved",
      automaticExpiry: true,
      quarantineBudgetBytes: 100000,
    });
    f.restart();
    const [waiting] = (await f.service.reconcile()).allocations;
    expect(waiting?.phase).toBe("proposed");
    expect(f.calls).not.toContain("managedTransition");
    expect(f.calls).not.toContain("managedReview");
    const items = [adminExact(updated!)];

    const check = await f.service.request({
      action: "recovery-review-preview",
      items,
    });

    expect(check.preview?.eligibleCount).toBe(1);
    await f.service.request({
      action: "recovery-review-batch",
      items,
      previewDigest: check.preview!.digest,
    });
    const [quarantined] = (await f.service.reconcile()).allocations;
    expect(quarantined).toMatchObject({
      phase: "quarantined",
      purgeEligibleAt: 2000 + MANAGED_HOLDING_MS,
    });
    expect(await fs.readFile(target, "utf8")).toBe("final");
  },
);

it("blocks a receipt write after work, lifecycle, intent or monitor changes", async () => {
  const { f, file, request } = await legacyReceiptFixture();
  const before = await fs.readFile(file);
  const preview = await f.service.request(request);

  const apply = {
    ...request,
    action: "receipt-repair",
    previewDigest: preview.preview!.digest,
  };

  const owner = f.threads.get(OWNER)!;

  for (const change of [
    { archivedAt: null },
    { archivedAt: 3000 },
    { pinnedAt: 2000 },
    { work: { ...owner.work!, producerEpoch: "d".repeat(64) } },
    { work: { ...owner.work!, unarchiveRevision: 8 } },
  ]) {
    f.threads.set(OWNER, { ...owner, ...change });
    await expect(f.service.request(apply)).rejects.toThrow();
  }

  f.threads.set(OWNER, owner);
  const key = "managed-cleanup.producer-intent.v1:" + request.id;
  await f.host.api.storage.kv.set(key, { pending: true });
  await expect(f.service.request(apply)).rejects.toThrow();
  await f.host.api.storage.kv.delete(key);
  f.stopRecovery();
  await expect(f.service.request(apply)).rejects.toThrow();
  f.restart();
  await f.host.api.storage.kv.set("managed-cleanup.unarchive-acks.v1", {});
  await expect(f.service.request(apply)).rejects.toThrow();
  expect(f.calls).not.toContain("managedReceiptRepair");
  expect(await fs.readFile(file)).toEqual(before);
});

async function recoveryFixture(count = 1, extra = false) {
  const f = await fixture();
  await f.configure({
    mode: "owner-approved",
    automaticExpiry: true,
    quarantineBudgetBytes: 100000,
  });
  const owner = f.threads.get(OWNER)!;

  const work = settledWork({
    producerEpoch: "c".repeat(64),
    unarchiveRevision: 7,
  });

  f.threads.set(OWNER, { ...owner, work });
  const paths: string[] = [];

  for (let index = 0; index < count; index++) {
    const item = await f.allocate(
      "disposable-when-owner-ends",
      OWNER,
      `job-${index}`,
    );

    const target = path.join(f.directory, `output-${index}`);
    paths.push(target);
    await fs.writeFile(path.join(item.path, "report"), "final");

    if (extra) await fs.writeFile(path.join(item.path, "notes"), "not copied");
    await fs.writeFile(target, "final");
    await f.release(item, [
      {
        path: target,
        sourceRelativePath: "report",
        reason: "Deliverable",
        removalCondition: "User retires it",
      },
    ]);
  }

  const archived = { ...owner, work, archivedAt: 2000 };
  f.threads.set(OWNER, archived);
  f.setClock(2000);
  const state = await f.service.reconcile();
  expect(state.allocations.map((item) => item.phase)).toEqual(
    Array(count).fill("quarantined"),
  );
  await f.host.api.storage.kv.set("managed-cleanup.unarchive-acks.v1", {});
  f.setClock(2000 + MANAGED_HOLDING_MS);
  f.restart();
  f.calls.length = 0;

  return { f, paths, archived };
}

it("reinstates only the exact suspended native decision for review, then approves once as a batch without purging", async () => {
  const { f } = await recoveryFixture(2);
  const state = await f.service.reconcile();
  expect(state.allocations).toHaveLength(2);

  for (const item of state.allocations) {
    expect(item).toMatchObject({
      phase: "quarantined",
      reviewedAt: null,
      quarantinedAt: 2000 + MANAGED_HOLDING_MS,
      grant: { kind: "native-release", recovery: true },
      investigation: { status: "review" },
    });
  }

  expect(f.calls).not.toContain("managedReview");
  expect(f.calls).not.toContain("managedTransition");
  f.restart();
  const list = await f.service.request({ action: "recovery-preview" });
  expect(list.allocations).toHaveLength(2);
  expect(list.allocations[0]?.investigation?.evidence?.matched).toBe(1);
  const items = list.allocations.map(adminExact);

  const preview = await f.service.request({
    action: "recovery-review-preview",
    items,
  });

  expect(preview.preview?.eligibleCount).toBe(2);

  const request = {
    action: "recovery-review-batch",
    items,
    previewDigest: preview.preview!.digest,
  };

  await expect(
    f.service.request({ ...request, items: [items[0], items[0]] }),
  ).rejects.toThrow("only once");
  await expect(
    f.service.request({ ...request, previewDigest: "0".repeat(64) }),
  ).rejects.toThrow("changed");
  expect(f.calls).not.toContain("managedReview");
  f.host.harness.sdk.stub("subscribe", () => {
    throw new Error("Caller-scoped SDK subscriptions are unavailable");
  });
  const approved = await f.service.request(request);
  expect(approved.failures).toEqual([]);
  expect(approved.allocations.map((item) => item.reviewedAt)).toEqual([
    2000 + MANAGED_HOLDING_MS,
    2000 + MANAGED_HOLDING_MS,
  ]);
  expect(f.calls).not.toContain("managedTransition");
  await expect(f.service.request(request)).rejects.toThrow();
  f.setClock(2000 + 2 * MANAGED_HOLDING_MS - 1);
  expect(
    (await f.service.reconcile()).allocations.every(
      (item) => item.phase === "quarantined",
    ),
  ).toBe(true);
});

it("rechecks all copies before a batch review and stops the entire stale preview", async () => {
  const { f, paths } = await recoveryFixture(2);
  const items = (await f.service.reconcile()).allocations.map(adminExact);

  const preview = await f.service.request({
    action: "recovery-review-preview",
    items,
  });

  await fs.writeFile(paths[1]!, "other");
  await expect(
    f.service.request({
      action: "recovery-review-batch",
      items,
      previewDigest: preview.preview!.digest,
    }),
  ).rejects.toThrow("changed");
  expect(f.calls).not.toContain("managedReview");
  expect(f.calls).not.toContain("managedTransition");
});

it("retries after an open owner settles and a saved destination returns without relying on cached results", async () => {
  const { f, paths, archived } = await recoveryFixture();
  const backup = paths[0]! + ".bak";
  f.threads.set(OWNER, { ...archived, pinnedAt: 1 });
  await fs.rename(paths[0]!, backup);
  const blocked = await f.service.reconcile();
  expect(blocked.allocations[0]?.hold?.message).toContain("pinned");
  f.threads.set(OWNER, archived);
  const held = await f.service.reconcile();
  expect(held.allocations[0]?.grant).toBeNull();
  const items = held.allocations.map(adminExact);
  const dry = await f.service.request({ action: "investigate", items });
  expect(dry.allocations[0]?.investigation?.evidence?.receipt).toBe("missing");
  expect(f.calls).not.toContain("managedReinstate");
  await fs.rename(backup, paths[0]!);
  f.setClock(2000 + 2 * MANAGED_HOLDING_MS);
  const retried = await f.service.reconcile();
  expect(retried.allocations[0]?.investigation?.evidence?.matched).toBe(1);
  expect(retried.allocations[0]?.grant).toBeNull();
  expect(f.calls).not.toContain("managedTransition");
});

it("backs off a transient inspection failure across restart and retries from fresh evidence", async () => {
  const { f } = await recoveryFixture();

  const probe = vi
    .spyOn(f.native, "managedInvestigate")
    .mockRejectedValueOnce(new Error("Host disconnected"));

  const blocked = await f.service.reconcile();
  expect(blocked.allocations[0]?.investigation?.status).toBe("wait");
  expect(blocked.allocations[0]?.grant).toBeNull();
  f.restart();
  f.setClock(2000 + MANAGED_HOLDING_MS + 29 * 60_000);
  await f.service.reconcile();
  expect(probe).toHaveBeenCalledTimes(1);
  f.setClock(2000 + MANAGED_HOLDING_MS + 30 * 60_000);
  const retried = await f.service.reconcile();
  expect(probe).toHaveBeenCalledTimes(2);
  expect(retried.allocations[0]).toMatchObject({
    grant: { recovery: true },
    reviewedAt: null,
    investigation: { status: "review" },
  });
  expect(f.calls).not.toContain("managedReview");
  expect(f.calls).not.toContain("managedTransition");
});

it("reports verified evidence without reinstating anything under a review-only policy", async () => {
  const { f } = await recoveryFixture();
  await f.configure({
    mode: "review",
    automaticExpiry: false,
    quarantineBudgetBytes: 100000,
  });
  const state = await f.service.reconcile();
  expect(state.allocations[0]?.grant).toBeNull();
  const preview = await f.service.request({ action: "recovery-preview" });
  expect(preview.allocations[0]?.investigation?.evidence?.matched).toBe(1);
  expect(f.calls).not.toContain("managedReinstate");
  expect(f.calls).not.toContain("managedTransition");
});

it("blocks review when the coordinator lost the reopen history after recovery", async () => {
  const { f, archived } = await recoveryFixture();
  const items = (await f.service.reconcile()).allocations.map(adminExact);
  await f.host.api.storage.kv.set("managed-cleanup.authoritative-ends.v1", {});
  f.threads.set(OWNER, {
    ...archived,
    work: settledWork({ producerEpoch: "c".repeat(64), unarchiveRevision: 8 }),
  });

  const preview = await f.service.request({
    action: "recovery-review-preview",
    items,
  });

  expect(preview.preview?.eligibleCount).toBe(0);
  expect(f.calls).not.toContain("managedReview");
});

it.each([
  "extra",
  "reopen",
  "producer",
  "changed",
  "unknown",
  "open",
  "keep",
] as const)(
  "never repairs a missing acknowledgment with %s evidence",
  async (kind) => {
    const { f, paths, archived } = await recoveryFixture(1, kind === "extra");

    if (kind === "reopen")
      f.threads.set(OWNER, {
        ...archived,
        work: settledWork({ unarchiveRevision: 8 }),
      });

    if (kind === "producer")
      f.threads.set(OWNER, {
        ...archived,
        work: settledWork({
          producerEpoch: "d".repeat(64),
          unarchiveRevision: 7,
        }),
      });

    if (kind === "open")
      f.threads.set(OWNER, { ...archived, archivedAt: null });

    if (kind === "unknown") f.unavailable.add(OWNER);

    if (kind === "changed") await fs.writeFile(paths[0]!, "other");

    if (kind === "keep") {
      const [item] = await f.native.managedList();
      await f.service.owner(
        { request: { ...exact(item!), action: "keep", reason: "Needed" } },
        f.context(),
      );
    }

    const item = (await f.service.reconcile()).allocations[0]!;

    if (kind === "extra")
      expect(item.investigation?.evidence?.unaccounted).toBe(1);
    expect(item.grant?.recovery).not.toBe(true);
    expect(f.calls).not.toContain("managedReinstate");
    expect(f.calls).not.toContain("managedReview");
    expect(f.calls).not.toContain("managedTransition");
  },
);

it("previews output matches only for the native owner and grants nothing", async () => {
  const f = await fixture();
  const item = await f.allocate();
  const dest = path.join(f.directory, "copy");
  await fs.writeFile(path.join(item.path, "working"), "proof");
  await fs.writeFile(dest, "proof");
  const inspected = await f.inspect(item);

  const request = {
    action: "verify-outputs",
    ...exact(inspected),
    closeout: {
      outcome: "success",
      retainedOutputs: [
        {
          sourceRelativePath: "working",
          path: dest,
          reason: "result",
          removalCondition: "manual",
        },
      ],
    },
  };

  await expect(
    f.service.owner({ request }, f.context(OTHER)),
  ).rejects.toThrow();
  const result = await f.service.owner({ request }, f.context());
  expect(result.allocations[0]).toMatchObject({
    revision: inspected.revision,
    grant: null,
    outputPreview: { outputs: [{ path: dest, sourceRelativePath: "working" }] },
  });
  expect((await f.inspect(item)).outputPreview).toBeUndefined();
  expect(f.calls).not.toContain("managedTransition");
});

it("derives native identity and host, separates identical request keys, and rejects client owner grants", async () => {
  const f = await fixture();
  await f.service.lifecycle("thread.archived", f.threads.get(OWNER)!);
  await f.service.lifecycle("thread.unarchived", f.threads.get(OWNER)!);
  await f.service.lifecycle("thread.deleted", f.threads.get(OWNER)!);
  expect(
    await f.host.api.storage.kv.get("managed-cleanup.authoritative-ends.v1"),
  ).toBeUndefined();
  expect((await f.service.state()).allocations).toEqual([]);
  expect(f.calls).toEqual([]);
  expect(f.host.harness.sdk.callsTo("hosts.list")).toEqual([]);
  const first = await f.allocate();
  const retry = await f.allocate();
  const other = await f.allocate("keep-until-released", OTHER);
  expect(retry.id).toBe(first.id);
  expect(other.id).not.toBe(first.id);
  expect([first.ownerThreadId, other.ownerThreadId]).toEqual([OWNER, OTHER]);
  expect(first.hostId).toBe(HOST);
  const inspected = await f.inspect(first);
  await expect(
    f.service.owner(
      {
        request: {
          action: "consumer-register",
          ...exact(inspected),
          consumerThreadId: "thr_missing",
        },
      },
      f.context(),
    ),
  ).rejects.toThrow("not found");
  expect(
    (await f.native.managedList()).find((item) => item.id === first.id)
      ?.consumers,
  ).toEqual([]);
  await expect(
    f.service.owner(
      {
        request: {
          action: "release",
          closeout: { outcome: "success", retainedOutputs: [] },
          ...exact(first),
          reason: "wrong owner",
        },
      },
      f.context(OTHER),
    ),
  ).rejects.toThrow("does not own or consume");
  await expect(
    f.service.owner(
      {
        request: {
          action: "allocate",
          disposition: "keep-until-released",
          requestKey: "spoof",
          storage: {
            role: "verification",
            budgetBytes: 1024 ** 2,
            minimumFreeBytes: 1024 ** 2,
            restoreInputs: [],
          },
          purpose: "fixture",
          hostId: "host_other",
        },
      },
      f.context(),
    ),
  ).rejects.toThrow();
  await expect(
    f.service.request({ action: "allocate", ownerThreadId: OWNER }),
  ).rejects.toThrow();
  await expect(
    f.service.request({
      action: "release",
      closeout: { outcome: "success", retainedOutputs: [] },
      ...adminExact(await f.inspect(first)),
      ownerThreadId: OWNER,
    }),
  ).rejects.toThrow();
  await expect(
    f.service.request({
      action: "review",
      ...adminExact(await f.inspect(first)),
    }),
  ).rejects.toThrow();
  expect(f.calls.filter((call) => call === "managedTransition")).toHaveLength(
    0,
  );
});

it("holds queued, running, waiting, pending input, recovery and unknown work without relying on optional model assessments", async () => {
  const f = await fixture();
  let item = await f.release(await f.allocate());
  const original = f.threads.get(OWNER)!;

  const cases = [
    { ...original, status: "active" as const },
    { ...original, queuedMessageCount: 1 },
    { ...original, activeBackgroundAgentCount: 1 },
    { ...original, pinnedAt: 1 },
    { ...original, shelvedAt: 1 },
    {
      ...original,
      work: settledWork({
        waits: [
          {
            id: "wait",
            reason: "A producer is pending.",
            actor: { kind: "external", id: null, label: "Producer" },
          },
        ],
      }),
    },
    {
      ...original,
      work: settledWork({
        requiredInput: [
          { id: "input", kind: "question", label: "Pending decision" },
        ],
      }),
    },
    {
      ...original,
      work: settledWork({
        optionalInput: [
          {
            id: "optional",
            kind: "question",
            label: "Pending optional decision",
          },
        ],
      }),
    },
    {
      ...original,
      work: settledWork({
        activity: [
          {
            id: "producer",
            kind: "plugin",
            label: "Active producer",
            phase: "running",
            actor: { kind: "external", id: null, label: "Producer" },
          },
        ],
      }),
    },
    {
      ...original,
      work: settledWork({
        failures: [
          { code: "failed", text: "Recovery is needed.", sourceId: null },
        ],
      }),
    },
    {
      ...original,
      work: settledWork({
        primary: {
          label: "open",
          reason: { code: "unverified-work", text: "Ownership is unknown." },
        },
      }),
    },
    {
      ...original,
      work: settledWork({
        primary: {
          label: "blocked",
          reason: { code: "blocked", text: "Producer needs recovery." },
        },
      }),
    },
    { ...original, work: null },
  ];

  for (const thread of cases) {
    f.threads.set(OWNER, thread);

    const result = await f.service.request({
      action: "review",
      ...adminExact(item),
    });

    expect(result.allocations[0]?.hold).not.toBeNull();
    expect(result.allocations[0]?.phase).toBe("proposed");
  }

  f.threads.set(OWNER, original);
  item = (await f.service.request({ action: "review", ...adminExact(item) }))
    .allocations[0]!;
  expect(item.phase).toBe("quarantined");
  expect(item.hold).toBeNull();
});

it("records finished producer output while its chat is active and quarantines it once the open chat becomes idle", async () => {
  const f = await fixture();
  await f.configure({
    mode: "owner-approved",
    automaticExpiry: true,
    quarantineBudgetBytes: 100000,
  });
  const unrelated = await f.allocate("keep-until-released", OWNER, "live");
  const allocation = await f.allocate();

  await fs.writeFile(path.join(unrelated.path, "worker"), "live data");
  await fs.writeFile(path.join(allocation.path, "finished"), "reproducible");
  const original = f.threads.get(OWNER)!;
  f.threads.set(OWNER, { ...original, status: "active" });

  const proposal = await f.release(allocation);
  expect(proposal.closeout?.outcome).toBe("success");
  expect(proposal.grant?.kind).toBe("native-release");
  let state = await f.service.reconcile();
  expect(
    state.allocations.find((item) => item.id === proposal.id),
  ).toMatchObject({
    phase: "proposed",
    hold: {
      code: "coordinator-hold",
      message: expect.stringContaining("not idle"),
    },
  });
  expect(f.calls).not.toContain("managedTransition");

  f.threads.set(OWNER, original);
  state = await f.service.reconcile();
  const admitted = state.allocations.find((item) => item.id === proposal.id)!;
  expect(admitted.phase).toBe("quarantined");
  expect(admitted.removedLogicalBytes).toBe(0);
  expect(f.threads.get(OWNER)?.archivedAt).toBeNull();
  expect(await fs.readFile(path.join(unrelated.path, "worker"), "utf8")).toBe(
    "live data",
  );
});

it.each([
  ["success", "before"],
  ["failure", "after"],
  ["cancelled", "before"],
] as const)(
  "recovers a %s producer release interrupted %s the host write without ending its chat",
  async (outcome, stage) => {
    const f = await fixture();
    registerManagedAgent(f.host.api, f.service);

    const owner = {
      ...f.threads.get(OWNER)!,
      work: settledWork({ producerEpoch: "a".repeat(64) }),
    };

    f.threads.set(OWNER, { ...owner, status: "active" });
    await f.configure({
      mode: "owner-approved",
      automaticExpiry: true,
      quarantineBudgetBytes: 100000,
    });

    const unrelated = await f.allocate(
      "disposable-when-owner-ends",
      OWNER,
      "still-running",
    );

    const allocation = await f.allocate();
    await fs.writeFile(path.join(allocation.path, "intermediate"), "bytes");
    const observed = await f.inspect(allocation);
    f.failNativeRelease(stage);

    const result = await f.host.harness.callAgentTool(
      "ManagedScratch",
      {
        request: {
          action: "release",
          ...exact(observed),
          reason: "The scoped producer has ended.",
          closeout: { outcome, retainedOutputs: [] },
        },
      },
      f.context(),
    );

    expect(result).toMatchObject({ isError: true });

    const count = () =>
      f.calls.filter((call) => call === "managedOwnerDecision").length;

    const before = count();
    f.restart();
    f.failNativeRelease(null);
    const first = await f.service.reconcile();
    expect(
      first.allocations.find(({ id }) => id === allocation.id),
    ).toMatchObject({
      phase: "proposed",
      closeout: { outcome },
      grant: {
        kind: "native-release",
        producer: { revision: observed.revision },
      },
      hold: { message: expect.stringContaining("not idle") },
    });
    expect(count()).toBe(before + (stage === "before" ? 1 : 0));
    expect(f.calls).not.toContain("managedTransition");
    f.restart();
    await f.service.reconcile();
    f.threads.set(OWNER, owner);
    const ready = await f.service.lifecycle("thread.idle", owner);
    expect(
      ready.allocations.find(({ id }) => id === allocation.id)?.phase,
    ).toBe("quarantined");
    expect(
      ready.allocations.find(({ id }) => id === unrelated.id),
    ).toMatchObject({ phase: "allocated", grant: null });
    f.setClock(1000 + MANAGED_HOLDING_MS);
    f.restart();
    const expired = await f.service.reconcile();
    expect(
      expired.allocations.find(({ id }) => id === allocation.id)?.phase,
    ).toBe("removed");
    expect(
      expired.allocations.find(({ id }) => id === unrelated.id)?.phase,
    ).toBe("allocated");
  },
);

it.each(["missing", "before", "after"] as const)(
  "requires host evidence for a keeper after a failed producer release (%s)",
  async (stage) => {
    const f = await fixture();
    f.threads.set(OWNER, {
      ...f.threads.get(OWNER)!,
      work: settledWork({ producerEpoch: "a".repeat(64) }),
    });
    await f.configure({
      mode: "owner-approved",
      automaticExpiry: true,
      quarantineBudgetBytes: 10000,
    });
    const allocation = await f.allocate("disposable-when-owner-ends");
    const original = path.join(allocation.path, "original");
    const keeper = path.join(f.directory, "proof");

    const outputs = [
      { path: keeper, reason: "Evidence", removalCondition: "Review ends" },
    ];

    await fs.writeFile(original, "saved");

    if (stage !== "missing") {
      await fs.copyFile(original, keeper);
      f.failNativeRelease(stage);
    }

    await expect(f.release(allocation, outputs)).rejects.toThrow(
      stage === "missing" ? "missing" : "unknown",
    );

    if (stage !== "after") await fs.writeFile(keeper, "unrelated");
    f.failNativeRelease(null);
    f.restart();
    const state = await f.service.reconcile();
    expect(state.failures).toEqual([]);
    expect(
      f.calls.filter((call) => call === "managedOwnerDecision"),
    ).toHaveLength(1);

    if (stage === "after") {
      expect(state.allocations[0]).toMatchObject({
        phase: "quarantined",
        closeout: { retainedOutputs: outputs },
      });

      return;
    }

    expect(state.allocations[0]).toMatchObject({
      phase: "allocated",
      grant: null,
      hold: { message: expect.stringContaining("fresh release") },
    });
    f.restart();
    expect((await f.service.reconcile()).allocations[0]?.grant).toBeNull();
    expect(f.calls).not.toContain("managedTransition");
    expect(await fs.readFile(original, "utf8")).toBe("saved");

    await fs.copyFile(original, keeper);
    const renewed = await f.release(allocation, outputs);
    expect(renewed.grant?.producer).toBeDefined();
    expect((await f.service.reconcile()).allocations[0]?.phase).toBe(
      "quarantined",
    );
  },
);

it("preserves a native-release grant across a normal follow-up turn changing producerEpoch", async () => {
  const f = await fixture();
  const owner = f.threads.get(OWNER)!;
  f.threads.set(OWNER, {
    ...owner,
    work: settledWork({ producerEpoch: "a".repeat(64) }),
  });
  await f.configure({
    mode: "owner-approved",
    automaticExpiry: true,
    quarantineBudgetBytes: 10000,
  });
  const proposal = await f.release(await f.allocate());
  expect(proposal.grant?.producer).toBeDefined();
  f.restart();
  f.threads.set(OWNER, {
    ...owner,
    work: settledWork({ producerEpoch: "b".repeat(64) }),
  });
  expect((await f.service.reconcile()).allocations[0]).toMatchObject({
    phase: "quarantined",
    grant: { kind: "native-release" },
  });
});

it.each(["before", "after"] as const)(
  "distinguishes a response lost %s a host closeout from a new producer's permission",
  async (stage) => {
    const f = await fixture();
    const owner = f.threads.get(OWNER)!;
    f.threads.set(OWNER, {
      ...owner,
      work: settledWork({ producerEpoch: "a".repeat(64) }),
    });
    const item = await f.allocate();
    f.failNativeRelease(stage);
    await expect(f.release(item)).rejects.toThrow("unknown");
    f.failNativeRelease(null);
    f.threads.set(OWNER, {
      ...owner,
      work: settledWork({ producerEpoch: "b".repeat(64) }),
    });
    f.restart();
    f.calls.length = 0;
    const current = (await f.service.reconcile()).allocations[0]!;

    if (stage === "after") expect(current.grant?.kind).toBe("native-release");
    else expect(current.grant).toBeNull();
    expect(f.calls).not.toContain("managedOwnerDecision");
    expect(f.calls).not.toContain("managedTransition");
  },
);

it("does not grant a recovered closeout over a new inventory", async () => {
  const f = await fixture();
  f.threads.set(OWNER, {
    ...f.threads.get(OWNER)!,
    work: settledWork({ producerEpoch: "a".repeat(64) }),
  });
  const allocation = await f.allocate();
  f.failNativeRelease("before");
  await expect(f.release(allocation)).rejects.toThrow("unknown");
  await fs.writeFile(path.join(allocation.path, "live"), "new producer");
  f.restart();
  f.failNativeRelease(null);
  const result = await f.service.reconcile();
  expect(result.allocations[0]).toMatchObject({
    grant: null,
    phase: "allocated",
    closeout: null,
  });
  expect(f.calls).not.toContain("managedTransition");
});

it("preserves initial consumer holds and human review across a producer restart", async () => {
  const f = await fixture();
  f.threads.set(OWNER, {
    ...f.threads.get(OWNER)!,
    work: settledWork({ producerEpoch: "a".repeat(64) }),
  });

  const allocated = (
    await f.service.owner(
      {
        request: {
          action: "allocate",
          requestKey: "with-consumer",
          purpose: "Consumer fixture",
          disposition: "keep-until-released",
          storage: {
            role: "verification",
            budgetBytes: 4096,
            minimumFreeBytes: 0,
            restoreInputs: [],
            consumerThreadIds: [CONSUMER],
          },
        },
      },
      f.context(),
    )
  ).allocations[0]!;

  f.failNativeRelease("before");
  await expect(f.release(allocated)).rejects.toThrow("unknown");
  const observed = await f.inspect(allocated);
  await expect(
    f.service.owner(
      {
        request: {
          action: "consumer-register",
          ...exact(observed),
          consumerThreadId: OTHER,
        },
      },
      f.context(CONSUMER),
    ),
  ).rejects.toThrow("Only the native owner");
  f.failNativeRelease(null);
  f.restart();
  const proposed = (await f.service.reconcile()).allocations[0]!;
  expect(proposed.grant?.kind).toBe("native-release");
  expect(proposed.hold?.message).toContain("declared use remains open");
  await f.service.owner(
    { request: { action: "consumer-release", ...exact(proposed) } },
    f.context(CONSUMER),
  );
  f.restart();
  expect((await f.service.reconcile()).allocations[0]).toMatchObject({
    phase: "proposed",
    grant: { kind: "native-release" },
    reviewedAt: null,
  });
  expect(f.calls).not.toContain("managedTransition");
});

it("expires eligible quarantine before rechecking an approved allocation that needs its capacity", async () => {
  const f = await fixture();
  await f.configure({
    mode: "owner-approved",
    automaticExpiry: true,
    quarantineBudgetBytes: 5,
    budgetScope: "machine",
  });
  const first = await f.allocate();
  await fs.writeFile(path.join(first.path, "one"), "12345");
  const firstRelease = await f.release(first);

  const quarantined = (
    await f.service.request({ action: "review", ...adminExact(firstRelease) })
  ).allocations[0]!;

  expect(quarantined.phase).toBe("quarantined");

  const second = await f.allocate("keep-until-released", OWNER, "second");
  await fs.writeFile(path.join(second.path, "two"), "12345");
  const secondRelease = await f.release(second);

  const approved = (
    await f.service.request({ action: "review", ...adminExact(secondRelease) })
  ).allocations[0]!;

  expect(approved.phase).toBe("approved");
  expect(approved.hold?.message).toContain("budget is full");

  f.setClock(1000 + MANAGED_HOLDING_MS - 1);
  const waiting = await f.service.reconcile();
  expect(waiting.allocations.find((item) => item.id === first.id)?.phase).toBe(
    "quarantined",
  );
  expect(waiting.allocations.find((item) => item.id === second.id)?.phase).toBe(
    "approved",
  );

  await f.host.api.storage.kv.set(
    "managed-cleanup.reconcile-cursor.v1",
    first.id.localeCompare(second.id) < 0 ? `${HOST}/${first.id}` : null,
  );
  f.setClock(1000 + MANAGED_HOLDING_MS);
  const recovered = await f.service.reconcile();
  expect(
    recovered.allocations.find((item) => item.id === first.id),
  ).toMatchObject({
    phase: "removed",
    removedLogicalBytes: 5,
  });
  expect(
    recovered.allocations.find((item) => item.id === second.id),
  ).toMatchObject({
    phase: "quarantined",
    removedLogicalBytes: 0,
  });
});

it("persists authoritative deleted owner settlement but treats an ordinary 404 as unknown", async () => {
  const f = await fixture();
  const item = await f.allocate("disposable-when-owner-ends");
  f.unavailable.add(OWNER);
  expect((await f.service.reconcile()).allocations[0]?.grant).toBeNull();
  const ended = { ...f.threads.get(OWNER)!, deletedAt: 1000 };
  const result = await f.service.lifecycle("thread.deleted", ended);
  expect(result.allocations[0]?.grant?.kind).toBe("owner-ended");
  f.restart();
  const restored = (await f.service.reconcile()).allocations[0]!;
  expect(restored.id).toBe(item.id);
  expect(restored.grant?.kind).toBe("owner-ended");
  expect(restored.phase).toBe("proposed");
});

it.each(["before", "after", "confirmed", "quarantined"] as const)(
  "uses an independent verified deletion after %s producer closeout and preserves the quarantine period",
  async (stage) => {
    const f = await fixture();
    const owner = f.threads.get(OWNER)!;
    f.threads.set(OWNER, {
      ...owner,
      work: settledWork({ producerEpoch: "a".repeat(64) }),
    });
    await f.configure({
      mode: "owner-approved",
      automaticExpiry: true,
      quarantineBudgetBytes: 100000,
    });
    const allocation = await f.allocate("disposable-when-owner-ends");
    await fs.writeFile(path.join(allocation.path, "intermediate"), "bytes");

    if (stage === "before" || stage === "after") {
      f.failNativeRelease(stage);
      await expect(f.release(allocation)).rejects.toThrow("unknown");
      f.failNativeRelease(null);
    } else {
      await f.release(allocation);

      if (stage === "quarantined")
        expect((await f.service.reconcile()).allocations[0]?.phase).toBe(
          "quarantined",
        );
    }

    f.restart();
    f.unavailable.add(OWNER);
    const missing = (await f.service.reconcile()).allocations[0]!;
    expect(missing.hold?.code).toBe("coordinator-hold");
    expect(missing.grant?.kind).not.toBe("owner-ended");

    f.setClock(2000);
    const deleted = { ...owner, deletedAt: 2000 };

    if (stage === "quarantined") f.failOwnerEnd("after");
    await f.service.lifecycle("thread.deleted", deleted);
    f.restart();
    f.failOwnerEnd(null);
    const recovered = (await f.service.reconcile()).allocations[0]!;
    const start = stage === "quarantined" ? 1000 : 2000;
    expect(recovered).toMatchObject({
      phase: "quarantined",
      grant: { kind: "owner-ended" },
      quarantinedAt: start,
    });
    expect(recovered.closeout?.outcome).toBe(
      stage === "before" ? undefined : "success",
    );
    expect(
      await f.host.api.storage.kv.get(
        "managed-cleanup.producer-intent.v1:" + allocation.id,
      ),
    ).toBeUndefined();
    f.setClock(start + MANAGED_HOLDING_MS - 1);
    expect((await f.service.reconcile()).allocations[0]?.phase).toBe(
      "quarantined",
    );
    f.setClock(start + MANAGED_HOLDING_MS);
    expect((await f.service.reconcile()).allocations[0]?.phase).toBe("removed");
  },
);

it("does not substitute deletion for unavailable producer proof when pinned", async () => {
  const f = await fixture();
  const owner = f.threads.get(OWNER)!;
  f.threads.set(OWNER, {
    ...owner,
    work: settledWork({ producerEpoch: "a".repeat(64) }),
  });
  await f.configure({
    mode: "owner-approved",
    automaticExpiry: true,
    quarantineBudgetBytes: 100000,
  });

  const allocation = await f.allocate("disposable-when-owner-ends");
  await f.release(allocation);
  f.unavailable.add(OWNER);
  await f.service.lifecycle("thread.deleted", {
    ...owner,
    deletedAt: 2000,
    pinnedAt: 1000,
  });
  f.restart();
  const held = (await f.service.reconcile()).allocations[0]!;
  expect(held.grant?.kind).not.toBe("owner-ended");
  expect(f.calls).not.toContain("managedTransition");
  expect((await fs.stat(allocation.path)).isDirectory()).toBe(true);
});

it("revokes quarantined advance grants on unarchive and allows a new native release in the same clock tick", async () => {
  const f = await fixture();
  await f.configure({
    mode: "owner-approved",
    automaticExpiry: true,
    quarantineBudgetBytes: 100000,
  });
  const initial = await f.allocate("disposable-when-owner-ends");
  await fs.writeFile(path.join(initial.path, "proof.txt"), "restore me");
  const archived = { ...f.threads.get(OWNER)!, archivedAt: 1000 };
  f.threads.set(OWNER, archived);

  let item = (await f.service.lifecycle("thread.archived", archived))
    .allocations[0]!;

  expect(item.phase).toBe("quarantined");
  const unarchived = { ...archived, archivedAt: null };
  f.threads.set(OWNER, unarchived);
  item = (await f.service.lifecycle("thread.unarchived", unarchived))
    .allocations[0]!;
  expect(item.grant).toBeNull();
  f.setClock(1000 + MANAGED_HOLDING_MS * 2);
  item = (await f.service.reconcile()).allocations[0]!;
  expect(item.phase).toBe("quarantined");
  expect(await fs.readFile(path.join(item.path, "proof.txt"), "utf8")).toBe(
    "restore me",
  );
  item = (await f.service.request({ action: "restore", ...adminExact(item) }))
    .allocations[0]!;
  expect(item.phase).toBe("kept");
  expect(await fs.readFile(path.join(item.path, "proof.txt"), "utf8")).toBe(
    "restore me",
  );
  f.setClock(1000);
  item = await f.release(item);
  expect((await f.service.reconcile()).allocations[0]?.grant).not.toBeNull();
});

it("resets expiry enable time on every off-to-on transition and requires an unchanged policy preview", async () => {
  const f = await fixture();

  const draft = {
    mode: "owner-approved",
    automaticExpiry: false,
    quarantineBudgetBytes: 100000,
  } satisfies ManagedPolicyDraft;

  await f.configure(draft);
  await f.release(await f.allocate());
  let item = (await f.service.reconcile()).allocations[0]!;
  expect(item.phase).toBe("quarantined");
  f.setClock(1000 + MANAGED_HOLDING_MS * 3);
  const enabled = await f.configure({ ...draft, automaticExpiry: true });
  expect(enabled.policy.expiryEnabledAt).toBe(1000 + MANAGED_HOLDING_MS * 3);
  expect((await f.service.reconcile()).allocations[0]?.phase).toBe(
    "quarantined",
  );
  f.setClock(1000 + MANAGED_HOLDING_MS * 4 - 1);
  await f.configure(draft);
  const again = await f.configure({ ...draft, automaticExpiry: true });
  expect(again.policy.expiryEnabledAt).toBe(1000 + MANAGED_HOLDING_MS * 4 - 1);
  expect((await f.service.reconcile()).allocations[0]?.phase).toBe(
    "quarantined",
  );

  const preview = await f.service.request({
    action: "policy-preview",
    policy: draft,
  });

  await f.allocate("keep-until-released", OTHER);
  await expect(
    f.service.request({
      action: "configure",
      policy: draft,
      expectedRevision: preview.policy.revision,
      previewDigest: preview.preview!.digest,
    }),
  ).rejects.toThrow("changed");
  item = (await f.service.state()).allocations.find(
    (entry) => entry.id === item.id,
  )!;
  expect(item.phase).toBe("quarantined");
});

it("preserves consumer holds, rechecks settled consumers for each transition and cannot erase another consumer's hold", async () => {
  const f = await fixture();
  let item = await f.inspect(await f.allocate());
  item = (
    await f.service.owner(
      {
        request: {
          action: "consumer-register",
          ...exact(item),
          consumerThreadId: CONSUMER,
        },
      },
      f.context(),
    )
  ).allocations[0]!;
  item = await f.release(item);
  const original = f.threads.get(CONSUMER)!;
  f.threads.set(CONSUMER, { ...original, queuedMessageCount: 1 });
  expect(
    (await f.service.request({ action: "review", ...adminExact(item) }))
      .allocations[0]?.hold,
  ).not.toBeNull();
  await expect(
    f.service.owner(
      { request: { action: "consumer-release", ...exact(item) } },
      f.context(),
    ),
  ).rejects.toThrow("declared consumer");
  f.threads.set(CONSUMER, original);
  expect(
    (await f.service.request({ action: "review", ...adminExact(item) }))
      .allocations[0]?.hold?.message,
  ).toContain("declared use remains open");
  f.threads.set(CONSUMER, { ...original, archivedAt: 1000 });
  item = (await f.service.request({ action: "review", ...adminExact(item) }))
    .allocations[0]!;
  expect(item.phase).toBe("quarantined");
  expect(item.consumers[0]?.releasedAt).toBeNull();
  f.setClock(1000 + MANAGED_HOLDING_MS);
  f.threads.set(CONSUMER, { ...original, queuedMessageCount: 1 });
  expect(
    (await f.service.request({ action: "purge", ...adminExact(item) }))
      .allocations[0]?.phase,
  ).toBe("quarantined");
  item = (
    await f.service.owner(
      { request: { action: "consumer-release", ...exact(item) } },
      f.context(CONSUMER),
    )
  ).allocations[0]!;
  expect(item.consumers[0]?.releasedAt).not.toBeNull();
  expect(
    (await f.service.request({ action: "purge", ...adminExact(item) }))
      .allocations[0]?.phase,
  ).toBe("removed");
});

it("recovery preview reads only the selected host and never advances a grant", async () => {
  const f = await fixture();
  const item = await f.release(await f.allocate());

  const revoked = await f.native.managedOwnerDecision({
    ...exact(item),
    actorThreadId: OWNER,
    decision: { action: "owner-unarchived" },
  });

  f.calls.length = 0;

  const result = await f.service.request({
    action: "recovery-preview",
    hostId: HOST,
  });

  expect(result.allocations).toMatchObject([
    { id: item.id, revision: revoked.revision, grant: null },
  ]);
  expect(f.calls).toEqual(["managedList", "managedListErrors"]);
});

it("binds purge eligibility to owner activity so a blocked preview cannot later authorize a purge", async () => {
  const f = await fixture();
  const item = await f.release(await f.allocate());

  const q = (await f.service.request({ action: "review", ...adminExact(item) }))
    .allocations[0]!;

  f.setClock(1000 + MANAGED_HOLDING_MS);
  const items = [adminExact(q)];
  const owner = f.threads.get(OWNER)!;
  f.threads.set(OWNER, { ...owner, queuedMessageCount: 1 });
  const preview = await f.service.request({ action: "purge-preview", items });
  expect(preview.preview?.eligibleCount).toBe(0);
  expect(preview.allocations[0]?.hold?.message).toContain("queued");
  f.threads.set(OWNER, owner);
  await expect(
    f.service.request({
      action: "purge-batch",
      items,
      previewDigest: preview.preview!.digest,
    }),
  ).rejects.toThrow("preview changed");
  expect((await f.native.managedList())[0]?.phase).toBe("quarantined");
});

it("permits exact explicit purge with automatic expiry off, reports partial batch failures and serializes duplicate reconciliation", async () => {
  const f = await fixture();
  await f.configure({
    mode: "owner-approved",
    automaticExpiry: false,
    quarantineBudgetBytes: 100000,
  });
  await f.release(await f.allocate("keep-until-released", OWNER, "one"));
  await f.release(await f.allocate("keep-until-released", OWNER, "two"));
  await Promise.all([f.service.reconcile(), f.service.reconcile()]);
  expect(f.calls.filter((call) => call === "managedTransition")).toHaveLength(
    2,
  );
  const quarantined = (await f.service.state()).allocations;

  const early = await f.service.request({
    action: "purge",
    ...adminExact(quarantined[0]!),
  });

  expect(early.allocations[0]?.phase).toBe("quarantined");
  expect(early.allocations[0]?.hold).not.toBeNull();
  f.setClock(1000 + MANAGED_HOLDING_MS);
  const items = quarantined.map(adminExact);
  const preview = await f.service.request({ action: "purge-preview", items });
  f.fail(items[1]!.id);

  const result = await f.service.request({
    action: "purge-batch",
    items,
    previewDigest: preview.preview!.digest,
  });

  expect(result.allocations.map((item) => item.phase).sort()).toEqual([
    "quarantined",
    "removed",
  ]);
  expect(result.failures).toHaveLength(1);
  expect(result.policy.automaticExpiry).toBe(false);
});

it("rejects stale snapshots and cancellation before mutation, and exposes offline holds", async () => {
  const f = await fixture();
  const item = await f.release(await f.allocate());
  await fs.writeFile(path.join(item.path, "late.txt"), "preserve");
  await expect(
    f.service.request({ action: "review", ...adminExact(item) }),
  ).rejects.toThrow("changed");
  expect(await fs.readFile(path.join(item.path, "late.txt"), "utf8")).toBe(
    "preserve",
  );
  const controller = new AbortController();
  controller.abort();
  await expect(
    f.service.owner(
      {
        request: {
          action: "allocate",
          disposition: "keep-until-released",
          requestKey: "cancelled",
          storage: {
            role: "verification",
            budgetBytes: 1024 ** 2,
            minimumFreeBytes: 1024 ** 2,
            restoreInputs: [],
          },
          purpose: "fixture",
        },
      },
      f.context(OWNER, controller.signal),
    ),
  ).rejects.toThrow();
  f.offline();
  const state = await f.service.state();
  expect(state.failures[0]?.message).toContain("offline");
  expect(state.allocations).toEqual([]);
});

it("rejects stale closeout and accepts only a freshly inspected decision", async () => {
  const f = await fixture();
  const item = await f.allocate();
  const current = await f.inspect(item);
  const stale = { ...exact(current), revision: current.revision + 1 };

  const request = {
    action: "release",
    ...stale,
    reason: "Verification finished",
    closeout: { outcome: "success", retainedOutputs: [] },
  };

  await expect(f.service.owner({ request }, f.context())).rejects.toThrow(
    "Use the new revision",
  );
  expect(f.calls).not.toContain("managedOwnerDecision");
  const fresh = await f.inspect(item);

  const released = await f.service.owner(
    { request: { ...request, ...exact(fresh) } },
    f.context(),
  );

  expect(released.allocations[0]?.phase).toBe("proposed");
});

it("allocates directly on the owner host and keeps inventory diagnostics on list", async () => {
  const f = await fixture();
  const first = await f.allocate();
  await f.peer(true);
  f.failLocalList();
  f.calls.length = 0;
  const retry = await f.allocate();
  expect(retry.id).toBe(first.id);
  const next = await f.allocate("keep-until-released", OWNER, "next");
  expect(next.id).not.toBe(first.id);
  expect(f.calls).toEqual(["managedAllocate", "managedAllocate"]);
  await f.service.owner(
    {
      request: {
        action: "allocate",
        requestKey: "with-consumer",
        purpose: "Validate participant retention",
        disposition: "keep-until-released",
        storage: {
          role: "verification",
          budgetBytes: 1024 ** 2,
          minimumFreeBytes: 1024 ** 2,
          restoreInputs: [],
          consumerThreadIds: [OTHER],
        },
      },
    },
    f.context(),
  );
  expect(
    await f.host.api.storage.kv.get("managed-cleanup.participants.v1"),
  ).toEqual([OWNER, OTHER]);

  const inventory = await f.service.owner(
    { request: { action: "list" } },
    f.context(),
  );

  expect(inventory.failures).toContainEqual({
    hostId: HOST,
    message: "inventory-unavailable",
  });
  expect(f.calls.filter((call) => call === "managedList")).toHaveLength(2);
});

it("keeps owner operations scoped when the machine inventory is too large", async () => {
  const f = await fixture();
  const item = await f.allocate();
  f.failLocalList();
  expect((await f.service.reconcile()).failures).toContainEqual({
    hostId: HOST,
    message: "inventory-unavailable",
  });
  await expect(f.inspect(item, OTHER)).rejects.toThrow(
    "does not own or consume",
  );
  expect(f.calls).not.toContain("managedInspect");
  const released = await f.release(item);
  expect(released.phase).toBe("proposed");

  const review = await f.service.request({
    action: "review",
    ...adminExact(released),
  });

  expect(review.allocations[0]?.hold?.message).toContain(
    "inventory-unavailable",
  );
  expect(f.calls).not.toContain("managedTransition");
  f.failLocalList(false);
  expect((await f.service.state()).failures).toEqual([]);
});

it("distinguishes an unavailable machine from a confirmed ownership mismatch", async () => {
  const f = await fixture();
  const item = await f.allocate();
  await f.peer(false);
  await expect(f.inspect(item, OTHER)).rejects.toThrow(
    /does not own or consume.*leave it untouched/,
  );
  expect(f.calls).not.toContain("managedInspect");
  f.offline();
  await expect(f.inspect(item)).rejects.toThrow("inventory is unavailable");
});

it("checks participation again after inspecting a targeted allocation", async () => {
  const f = await fixture();
  const item = await f.allocate();
  f.overrideList([{ ...item, ownerThreadId: OTHER }]);
  await expect(f.inspect(item, OTHER)).rejects.toThrow(
    "does not own or consume",
  );
  expect(f.calls).toContain("managedInspect");
  expect(f.calls).not.toContain("managedOwnerDecision");
});

it("refuses ambiguous or misdirected host lookups before inspection", async () => {
  const f = await fixture();
  const item = await f.allocate();
  const peer = { ...item, hostId: "host_peer" };
  await f.peer(true, [peer]);
  await expect(f.inspect(item)).rejects.toThrow("Multiple machines");
  await f.peer(true);
  f.overrideList([peer]);
  await expect(f.inspect(item)).rejects.toThrow("inventory is unavailable");
  expect(f.calls).not.toContain("managedInspect");
});

it.each(["offline", "inventory-unavailable"])(
  "binds %s inventory diagnostics to an approved allocation without remote details",
  async (reason) => {
    const f = await fixture();
    await f.configure({
      mode: "review",
      automaticExpiry: false,
      quarantineBudgetBytes: 10 * 1024 ** 3,
      budgetScope: "shared",
    });
    const item = await f.release(await f.allocate());
    await f.peer(reason !== "offline");

    if (reason === "inventory-unavailable") f.failInventory();

    const state = await f.service.request({
      action: "review",
      ...adminExact(item),
    });

    const held = state.allocations.find((entry) => entry.id === item.id)!;
    expect(held.phase).toBe("approved");
    expect(held.grant).toEqual(item.grant);
    expect(held.hold?.message).toContain(`host_peer (${reason})`);
    expect(JSON.stringify(state)).not.toContain("Private transport details");
    expect(f.calls).not.toContain("managedTransition");
    await expect(fs.stat(item.path)).resolves.toBeDefined();
  },
);

it("holds an approved batch on a missing inventory without repeating a full host scan", async () => {
  const f = await fixture();
  await f.configure({
    mode: "review",
    automaticExpiry: false,
    quarantineBudgetBytes: 10 * 1024 ** 3,
    budgetScope: "shared",
  });
  const item = await f.release(await f.allocate());
  await f.peer(false);
  await f.service.request({ action: "review", ...adminExact(item) });
  f.calls.length = 0;
  const result = await f.service.reconcile();
  expect(f.calls.filter((name) => name === "managedList")).toHaveLength(1);
  expect(f.calls).not.toContain("managedTransition");
  expect(result.allocations[0]?.hold?.message).toContain("host_peer (offline)");
  expect(result.failures).toContainEqual({
    hostId: "host_peer",
    message: "offline",
  });
});

it("resumes the same approval after reconnect with fresh owner and global capacity checks", async () => {
  const f = await fixture();
  const allocated = await f.allocate();
  await fs.writeFile(path.join(allocated.path, "output.txt"), "fixture");
  const item = await f.release(allocated);
  await f.peer(false);
  await f.service.request({ action: "review", ...adminExact(item) });
  f.factReads.length = 0;
  await f.peer(true);
  const state = await f.service.reconcile();
  const resumed = state.allocations.find((entry) => entry.id === item.id)!;
  expect(resumed.phase).toBe("quarantined");
  expect(resumed.originalPath).toBe(item.originalPath);
  expect(resumed.snapshot?.logicalBytes).toBe(item.snapshot?.logicalBytes);
  expect(await fs.readFile(path.join(resumed.path, "output.txt"), "utf8")).toBe(
    "fixture",
  );
  expect(resumed.grant).toEqual(item.grant);
  expect(resumed.hold).toBeNull();
  expect(f.factReads).toContain(OWNER);
  expect(state.failures).toEqual([]);
  expect((await f.service.state()).failures).toEqual([]);
});

it("reserves shared capacity for an interrupted quarantine until the host reconciles it", async () => {
  const f = await fixture();
  await f.configure({
    mode: "review",
    automaticExpiry: false,
    quarantineBudgetBytes: 10 * 1024 ** 3,
    budgetScope: "shared",
  });
  const allocated = await f.allocate();
  await fs.writeFile(path.join(allocated.path, "output.txt"), "fixture");
  const item = await f.release(allocated);
  await f.peer(true, [
    {
      ...item,
      id: "00000000-0000-4000-8000-000000000001",
      hostId: "host_peer",
      phase: "quarantine-intent",
      snapshot: {
        ...item.snapshot!,
        logicalBytes: 10 * 1024 ** 3,
        allocatedBytes: 10 * 1024 ** 3,
      },
    },
  ]);

  const result = await f.service.request({
    action: "review",
    ...adminExact(item),
  });

  expect(result.allocations[0]?.phase).toBe("approved");
  expect(result.allocations[0]?.hold?.message).toContain("budget is full");
  expect(f.calls).not.toContain("managedTransition");
  await expect(fs.stat(item.path)).resolves.toBeDefined();
});

it("keeps the same approval held when reconnect reveals a full shared budget", async () => {
  const f = await fixture();
  await f.configure({
    mode: "review",
    automaticExpiry: false,
    quarantineBudgetBytes: 10 * 1024 ** 3,
    budgetScope: "shared",
  });
  const allocated = await f.allocate();
  await fs.writeFile(path.join(allocated.path, "output.txt"), "fixture");
  const item = await f.release(allocated);
  await f.peer(false);
  await f.service.request({ action: "review", ...adminExact(item) });
  await f.peer(true, [
    {
      ...item,
      id: "00000000-0000-4000-8000-000000000001",
      hostId: "host_peer",
      phase: "quarantined",
      snapshot: {
        ...item.snapshot!,
        logicalBytes: 10 * 1024 ** 3,
        allocatedBytes: 10 * 1024 ** 3,
      },
    },
  ]);

  const resumed = (await f.service.reconcile()).allocations.find(
    (entry) => entry.id === item.id,
  )!;

  expect(resumed.phase).toBe("approved");
  expect(resumed.hold?.message).toContain("budget is full");
  expect(f.calls).not.toContain("managedTransition");
  await expect(fs.stat(item.path)).resolves.toBeDefined();
});

it.each([OWNER, CONSUMER])(
  "rechecks changed participant %s before resuming a held approval",
  async (participant) => {
    const f = await fixture();
    await f.configure({
      mode: "review",
      automaticExpiry: false,
      quarantineBudgetBytes: 10 * 1024 ** 3,
      budgetScope: "shared",
    });
    let item = await f.inspect(await f.allocate());

    if (participant === CONSUMER) {
      item = (
        await f.service.owner(
          {
            request: {
              action: "consumer-register",
              ...exact(item),
              consumerThreadId: CONSUMER,
            },
          },
          f.context(),
        )
      ).allocations[0]!;
      f.threads.set(CONSUMER, {
        ...f.threads.get(CONSUMER)!,
        archivedAt: 1000,
      });
    }

    item = await f.release(item);
    await f.peer(false);
    await f.service.request({ action: "review", ...adminExact(item) });
    f.threads.set(participant, {
      ...f.threads.get(participant)!,
      queuedMessageCount: 1,
    });
    await f.peer(true);

    const resumed = (await f.service.reconcile()).allocations.find(
      (entry) => entry.id === item.id,
    )!;

    expect(resumed.phase).toBe("approved");
    expect(resumed.hold?.message).toContain(
      `${participant}: The chat has queued messages.`,
    );
    expect(f.calls).not.toContain("managedTransition");
    await expect(fs.stat(item.path)).resolves.toBeDefined();
  },
);

it("persists the interrupted allocation cursor at the deadline and resumes safely", async () => {
  const f = await fixture();
  await f.configure({
    mode: "review",
    automaticExpiry: false,
    quarantineBudgetBytes: 10 * 1024 ** 3,
    budgetScope: "shared",
  });
  const item = await f.release(await f.allocate());
  await f.peer(false);
  await f.service.request({ action: "review", ...adminExact(item) });
  await f.peer(true);
  const deadline = new AbortController();

  const timeout = vi
    .spyOn(AbortSignal, "timeout")
    .mockReturnValueOnce(deadline.signal);

  const started = f.pauseTransition();
  const pending = f.service.reconcile();
  await started;
  expect(timeout).toHaveBeenCalledWith(30_000);
  deadline.abort();
  const held = (await pending).allocations[0]!;
  expect(held.phase).toBe("approved");
  expect(held.hold?.message).toContain("reconciliation-deadline");
  expect(
    await f.host.api.storage.kv.get("managed-cleanup.reconcile-cursor.v1"),
  ).toBe(`${HOST}/${item.id}`);
  await expect(fs.stat(item.path)).resolves.toBeDefined();
  f.resumeTransitions();
  f.restart();
  f.setClock(1000 + 15 * 60_000 - 1);
  expect((await f.service.reconcile()).allocations[0]?.phase).toBe("approved");
  expect(f.calls.filter((name) => name === "managedTransition")).toHaveLength(
    1,
  );
  f.setClock(1000 + 15 * 60_000);
  const resumed = (await f.service.reconcile()).allocations[0]!;
  expect(resumed.id).toBe(item.id);
  expect(resumed.phase).toBe("quarantined");
});

it("binds a safe host operation failure to the allocation while retaining its approval", async () => {
  const f = await fixture();
  await f.configure({
    mode: "review",
    automaticExpiry: false,
    quarantineBudgetBytes: 10 * 1024 ** 3,
    budgetScope: "shared",
  });
  const item = await f.release(await f.allocate());
  await f.peer(false);
  await f.service.request({ action: "review", ...adminExact(item) });
  await f.peer(true);
  f.fail(item.id);
  const state = await f.service.reconcile();
  const held = state.allocations.find((entry) => entry.id === item.id)!;
  expect(held.phase).toBe("approved");
  expect(held.hold?.message).toContain(
    `${HOST} failed (host-operation-failed)`,
  );
  expect(state.failures).toContainEqual({
    hostId: HOST,
    allocationId: item.id,
    message: expect.stringContaining(
      `${item.id}: host-operation-failed during quarantine`,
    ),
  });
  expect(JSON.stringify(state)).not.toContain("Fixture transport failed");
  await expect(fs.stat(item.path)).resolves.toBeDefined();
});

it("skips terminal tickets and rotates fairly past a full batch of held owners", async () => {
  const f = await fixture();
  const template = await f.allocate();
  const items: ManagedAllocation[] = [];

  for (let index = 0; index < 212; index++) {
    const ownerThreadId = `thr_fixture_${index}`;
    f.threads.set(
      ownerThreadId,
      makeThreadResponse({
        id: ownerThreadId,
        projectId: PROJECT,
        work: settledWork(),
        queuedMessageCount: index === 211 ? 0 : 1,
      }),
    );
    items.push({
      ...template,
      id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
      ownerThreadId,
      phase: index < 110 ? "removed" : "kept",
    });
  }

  f.overrideList(items);
  const first = await f.service.reconcile();
  expect(first.allocations.filter((item) => item.hold !== null)).toHaveLength(
    100,
  );
  expect(f.factReads).not.toContain("thr_fixture_211");
  await f.service.reconcile();
  expect(f.factReads).toContain("thr_fixture_211");
  expect(f.factReads).not.toContain("thr_fixture_0");
});

it("reaches released disposable builds beyond the batch without skipping review or the restore window", async () => {
  const f = await fixture();

  const build = await f.release(
    await f.allocate("disposable-when-owner-ends", OWNER, "build", "build"),
  );

  const busy = Array.from({ length: 105 }, (_, i): ManagedAllocation => ({
    ...build,
    id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    ownerThreadId: OTHER,
    phase: "kept",
    grant: null,
  }));

  f.threads.set(OTHER, { ...f.threads.get(OTHER)!, queuedMessageCount: 1 });
  f.overrideList([...busy, build]);
  await f.service.reconcile();
  expect((await f.native.managedList())[0]?.phase).toBe("proposed");
  await f.configure({
    mode: "owner-approved",
    automaticExpiry: true,
    quarantineBudgetBytes: 100000,
  });
  await f.host.api.storage.kv.set("managed-cleanup.reconcile-cursor.v1", null);
  await f.service.reconcile();
  const quarantined = (await f.native.managedList())[0]!;
  expect(quarantined.phase).toBe("quarantined");
  expect(
    await f.host.api.storage.kv.get("managed-cleanup.reconcile-cursor.v1"),
  ).toBe(`${HOST}/${busy[98]!.id}`);
  f.overrideList([...busy, quarantined]);
  f.setClock(1000 + MANAGED_HOLDING_MS - 1);
  await f.service.reconcile();
  expect((await f.native.managedList())[0]?.phase).toBe("quarantined");
  f.setClock(1000 + MANAGED_HOLDING_MS);
  await f.host.api.storage.kv.set("managed-cleanup.reconcile-cursor.v1", null);
  expect(
    (await f.service.reconcile()).allocations.find((x) => x.id === build.id)
      ?.phase,
  ).toBe("removed");
  expect(await f.native.managedList()).toEqual([]);
});

it("revokes an unarchived owner's quarantined grant beyond a full unrelated held batch", async () => {
  const f = await fixture();
  let item = await f.release(await f.allocate());
  item = (await f.service.request({ action: "review", ...adminExact(item) }))
    .allocations[0]!;

  const heldItems = Array.from(
    { length: 105 },
    (_, index): ManagedAllocation => ({
      ...item,
      id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
      phase: "kept",
      grant: null,
      ownerThreadId: OTHER,
    }),
  );

  f.threads.set(OTHER, { ...f.threads.get(OTHER)!, queuedMessageCount: 1 });
  f.overrideList([...heldItems, item]);
  const original = f.threads.get(OWNER)!;
  await f.service.lifecycle("thread.unarchived", original);
  expect(
    (await f.native.managedList()).find((entry) => entry.id === item.id)?.grant,
  ).toBeNull();
});

it("cancels an administrative request in flight before the next physical effect", async () => {
  const f = await fixture();
  const item = await f.release(await f.allocate());
  const started = f.pauseReview();
  const controller = new AbortController();

  const request = f.service.request(
    { action: "review", ...adminExact(item) },
    controller.signal,
  );

  const rejected = expect(request).rejects.toThrow("cancelled");
  await started;
  controller.abort();
  await rejected;
  expect(f.calls.filter((call) => call === "managedTransition")).toHaveLength(
    0,
  );
  expect((await f.native.managedList())[0]?.phase).toBe("proposed");
});

it("keeps ended owners with recovery failures or missing work, while settled authoritative deletion need not retain a runtime error status", async () => {
  const f = await fixture();
  await f.allocate("disposable-when-owner-ends");
  const original = f.threads.get(OWNER)!;
  f.unavailable.add(OWNER);
  expect(
    (
      await f.service.lifecycle("thread.deleted", {
        ...original,
        status: "error",
        deletedAt: 1000,
        work: settledWork({
          failures: [
            {
              code: "recovery",
              text: "Unique recovery inputs remain.",
              sourceId: null,
            },
          ],
        }),
      })
    ).allocations[0]?.grant,
  ).toBeNull();
  expect(
    (
      await f.service.lifecycle("thread.deleted", {
        ...original,
        status: "error",
        deletedAt: 1000,
        work: null,
      })
    ).allocations[0]?.grant,
  ).toBeNull();
  expect(
    (
      await f.service.lifecycle("thread.deleted", {
        ...original,
        status: "error",
        deletedAt: 1000,
      })
    ).allocations[0]?.grant?.kind,
  ).toBe("owner-ended");
});

it("retains coordinator holds and background failures across state reads and restart, then clears them after success", async () => {
  const f = await fixture();
  await f.configure({
    mode: "owner-approved",
    automaticExpiry: false,
    quarantineBudgetBytes: 100000,
  });
  const item = await f.release(await f.allocate());
  const owner = f.threads.get(OWNER)!;
  f.threads.set(OWNER, { ...owner, queuedMessageCount: 1 });
  await f.service.reconcile();
  f.restart();
  expect((await f.service.state()).allocations[0]?.hold?.message).toContain(
    "queued",
  );
  f.threads.set(OWNER, owner);
  await f.release(item);
  f.fail(item.id);
  await f.service.reconcile();
  f.restart();
  const failed = await f.service.state();
  expect(failed.failures[0]?.message).toContain("host-operation-failed");
  expect(failed.allocations[0]?.hold?.message).toContain("failed");
  await f.release(failed.allocations[0]!);
  f.fail(null);
  await f.service.reconcile();
  const completed = await f.service.state();
  expect(completed.failures).toEqual([]);
  expect(completed.allocations[0]?.hold).toBeNull();
  expect(completed.allocations[0]?.phase).toBe("quarantined");
});

it("requires a live recovery listener for physical cleanup and reuses it on reconnect", async () => {
  const f = await fixture();
  const item = await f.release(await f.allocate());
  f.service.startParticipantMonitor(new AbortController().signal);
  expect(f.subscriptions.size).toBe(1);
  f.stopRecovery();
  expect(f.subscriptions.size).toBe(0);

  const result = await f.service.request({
    action: "purge",
    ...adminExact(item),
    override: true,
  });

  expect(result.allocations[0]?.hold?.message).toContain(
    "monitor participating chats",
  );
  expect(f.calls).not.toContain("managedTransition");
  expect(f.calls).not.toContain("managedReview");
  await expect(fs.stat(item.path)).resolves.toBeDefined();
});

it("synchronously cancels an in-flight transition when the owner unarchives before the queued lifecycle handler runs", async () => {
  const f = await fixture();
  const item = await f.release(await f.allocate());
  const started = f.pauseTransition();
  const request = f.service.request({ action: "review", ...adminExact(item) });
  const rejected = expect(request).rejects.toThrow("cancelled");
  await started;

  const lifecycle = f.service.lifecycle(
    "thread.unarchived",
    f.threads.get(OWNER)!,
  );

  await rejected;
  await lifecycle;
  expect((await f.native.managedList())[0]?.grant).toBeNull();
  expect((await f.native.managedList())[0]?.phase).toBe("kept");
  expect(f.calls.filter((call) => call === "managedTransition")).toHaveLength(
    1,
  );
  expect(f.subscriptions.size).toBe(1);
});

it("cancels only matching transitions and stops listening when the service is disposed", async () => {
  const f = await fixture();
  let item = await f.inspect(await f.allocate());
  item = (
    await f.service.owner(
      {
        request: {
          action: "consumer-register",
          ...exact(item),
          consumerThreadId: CONSUMER,
        },
      },
      f.context(),
    )
  ).allocations[0]!;
  item = await f.release(item);
  f.threads.set(CONSUMER, { ...f.threads.get(CONSUMER)!, archivedAt: 1000 });
  const started = f.pauseTransition();
  const request = f.service.request({ action: "review", ...adminExact(item) });
  const rejected = expect(request).rejects.toThrow("cancelled");
  await started;
  f.emitChange(OTHER);
  expect(f.subscriptions.size).toBe(1);
  f.emitChange(CONSUMER);
  await rejected;
  expect((await f.native.managedList())[0]?.phase).toBe("approved");
  expect(f.subscriptions.size).toBe(1);
  await f.host.harness.dispose();
  expect(f.subscriptions.size).toBe(0);
});

it("holds physical effects when unarchive arrives before the transition begins", async () => {
  const f = await fixture();
  const item = await f.release(await f.allocate());
  const started = f.pauseReview();
  const request = f.service.request({ action: "review", ...adminExact(item) });
  await started;

  const lifecycle = f.service.lifecycle(
    "thread.unarchived",
    f.threads.get(OWNER)!,
  );

  f.resumeReview();
  expect((await request).allocations[0]?.hold?.message).toContain("resumed");
  await lifecycle;
  expect(f.calls.filter((call) => call === "managedTransition")).toHaveLength(
    0,
  );
  expect((await f.native.managedList())[0]?.grant).toBeNull();
});

it("consumes an archived owner's advance disposition once and preserves restore until a fresh native decision or owner end", async () => {
  const f = await fixture();
  await f.configure({
    mode: "owner-approved",
    automaticExpiry: false,
    quarantineBudgetBytes: 100000,
  });
  await f.allocate("disposable-when-owner-ends");
  const archived = { ...f.threads.get(OWNER)!, archivedAt: 1000 };
  f.threads.set(OWNER, archived);

  let item = (await f.service.lifecycle("thread.archived", archived))
    .allocations[0]!;

  expect(item.phase).toBe("quarantined");
  item = (await f.service.request({ action: "restore", ...adminExact(item) }))
    .allocations[0]!;
  f.restart();
  item = (await f.service.reconcile()).allocations[0]!;
  expect(item.phase).toBe("kept");
  expect(item.grant).toBeNull();
  item = await f.release(item);
  expect(item.grant?.kind).toBe("native-release");
  item = (await f.service.reconcile()).allocations[0]!;
  expect(item).toMatchObject({
    phase: "proposed",
    grant: { recovery: true },
    reviewedAt: null,
  });
  item = (await f.service.request({ action: "review", ...adminExact(item) }))
    .allocations[0]!;
  expect(item.phase).toBe("quarantined");
  item = (await f.service.request({ action: "restore", ...adminExact(item) }))
    .allocations[0]!;
  const unarchived = { ...archived, archivedAt: null };
  f.threads.set(OWNER, unarchived);
  await f.service.lifecycle("thread.unarchived", unarchived);
  const nextEnd = { ...archived, archivedAt: 1000 };
  f.threads.set(OWNER, nextEnd);
  item = (await f.service.lifecycle("thread.archived", nextEnd))
    .allocations[0]!;
  expect(item.phase).toBe("quarantined");
  expect(item.grant).toEqual({ kind: "owner-ended", at: 1000 });
});

it("keeps a changed quarantine revoked for the consumed owner end and accepts only a new native release or admin override", async () => {
  const f = await fixture();
  await f.configure({
    mode: "owner-approved",
    automaticExpiry: true,
    quarantineBudgetBytes: 100000,
  });
  const allocated = await f.allocate("disposable-when-owner-ends");
  await fs.writeFile(path.join(allocated.path, "proof.txt"), "original");
  const archived = { ...f.threads.get(OWNER)!, archivedAt: 1000 };
  f.threads.set(OWNER, archived);

  let item = (await f.service.lifecycle("thread.archived", archived))
    .allocations[0]!;

  await fs.writeFile(path.join(item.path, "proof.txt"), "changed unique bytes");
  item = await f.inspect(item);
  expect(item.grant).toBeNull();
  f.setClock(1000 + MANAGED_HOLDING_MS * 2);
  item = (await f.service.reconcile()).allocations[0]!;
  expect(item.phase).toBe("quarantined");
  expect(item.grant).toBeNull();
  expect(await fs.readFile(path.join(item.path, "proof.txt"), "utf8")).toBe(
    "changed unique bytes",
  );
  item = await f.release(item);
  expect(item.grant?.kind).toBe("native-release");
});

it("uses the same deletion token for current metadata and the later authoritative 404 proof", async () => {
  const f = await fixture();
  await f.configure({
    mode: "owner-approved",
    automaticExpiry: false,
    quarantineBudgetBytes: 100000,
  });
  await f.allocate("disposable-when-owner-ends");
  const deleted = { ...f.threads.get(OWNER)!, deletedAt: 1000 };
  f.threads.set(OWNER, deleted);
  let item = (await f.service.reconcile()).allocations[0]!;
  expect(item.phase).toBe("quarantined");
  item = (await f.service.request({ action: "restore", ...adminExact(item) }))
    .allocations[0]!;
  f.setClock(2000);
  f.unavailable.add(OWNER);
  item = (await f.service.lifecycle("thread.deleted", deleted)).allocations[0]!;
  f.restart();
  item = (await f.service.reconcile()).allocations[0]!;
  expect(item.phase).toBe("kept");
  expect(item.grant).toBeNull();
  item = (
    await f.service.lifecycle("thread.deleted", { ...deleted, deletedAt: 500 })
  ).allocations[0]!;
  expect(item.phase).toBe("kept");
  expect(item.grant).toBeNull();
});

it("keeps a native release across ordinary work and detects missed reopen events from core", async () => {
  const f = await fixture();
  const owner = f.threads.get(OWNER)!;

  const setRevision = (revision?: number) =>
    f.threads.set(OWNER, {
      ...owner,
      work: settledWork({ unarchiveRevision: revision }),
    });

  setRevision(0);
  const proposal = await f.release(await f.allocate());
  f.restart();
  setRevision();
  const held = (await f.service.reconcile()).allocations[0]!;
  expect(held.grant).toEqual(proposal.grant);
  expect(held.hold?.message).toContain("reopen history");
  setRevision(0);
  expect((await f.service.reconcile()).allocations[0]?.grant).toEqual(
    proposal.grant,
  );
  setRevision(1);

  const reviewed = await f.service.request({
    action: "review",
    ...adminExact(proposal),
  });

  expect(reviewed.allocations[0]?.hold?.message).toContain("lifecycle changed");
  expect((await f.service.reconcile()).allocations[0]?.grant).toBeNull();
  expect(f.calls).not.toContain("managedTransition");
});

it("revokes an old grant before an offline reopen can renew a quarantine without review", async () => {
  const f = await fixture({ omitInlineWork: true });

  await f.configure({
    mode: "owner-approved",
    automaticExpiry: true,
    quarantineBudgetBytes: 100000,
  });
  const owner = f.threads.get(OWNER)!;

  const setRevision = (unarchiveRevision: number) =>
    f.threads.set(OWNER, {
      ...owner,
      work: settledWork({ unarchiveRevision }),
    });

  setRevision(2);
  const proposal = await f.release(await f.allocate());
  f.restart();
  setRevision(1);
  await expect(f.release(proposal)).rejects.toThrow("reopen history");
  setRevision(2);
  const quarantined = (await f.service.reconcile()).allocations[0]!;
  expect(quarantined.phase).toBe("quarantined");
  f.restart();
  setRevision(3);
  const renewedAt = 1000 + MANAGED_HOLDING_MS;
  f.setClock(renewedAt);
  await expect(f.release(quarantined)).rejects.toThrow(
    "prior grant was revoked",
  );
  const revoked = await f.inspect(quarantined);
  expect(revoked.grant).toBeNull();
  expect(await f.release(revoked)).toMatchObject({
    grant: { recovery: true },
    reviewedAt: null,
    quarantinedAt: renewedAt,
  });
  f.setClock(renewedAt + MANAGED_HOLDING_MS);
  expect((await f.service.reconcile()).allocations[0]).toMatchObject({
    phase: "quarantined",
    reviewedAt: null,
  });
});

it("detects an offline reopen from a changed archive timestamp before using a native grant", async () => {
  const f = await fixture();
  const proposal = await f.release(await f.allocate());
  const archived = { ...f.threads.get(OWNER)!, archivedAt: 1000 };
  f.threads.set(OWNER, archived);
  await f.service.lifecycle("thread.archived", archived);
  f.restart();
  f.threads.set(OWNER, { ...archived, archivedAt: 2000 });

  const result = await f.service.request({
    action: "review",
    ...adminExact(proposal),
  });

  expect(result.allocations[0]?.hold?.message).toContain("lifecycle changed");
  expect((await f.service.reconcile()).allocations[0]?.grant).toBeNull();
  expect(f.calls).not.toContain("managedTransition");
});

it("carries offline unarchive revocation across rearchive before renewing the genuinely new end", async () => {
  const f = await fixture();
  await f.configure({
    mode: "owner-approved",
    automaticExpiry: false,
    quarantineBudgetBytes: 100000,
  });
  await f.allocate("disposable-when-owner-ends");
  const archived = { ...f.threads.get(OWNER)!, archivedAt: 1000 };
  f.threads.set(OWNER, archived);

  const first = (await f.service.lifecycle("thread.archived", archived))
    .allocations[0]!;

  const decisions = f.calls.filter(
    (method) => method === "managedOwnerDecision",
  ).length;

  f.offline();
  const unarchived = { ...archived, archivedAt: null };
  f.threads.set(OWNER, unarchived);
  await f.service.lifecycle("thread.unarchived", unarchived);
  f.setClock(2000);
  const rearchived = { ...archived, archivedAt: 2000 };
  f.threads.set(OWNER, rearchived);
  await f.service.lifecycle("thread.archived", rearchived);
  f.online();
  f.restart();
  const current = (await f.service.reconcile()).allocations[0]!;
  expect(current.phase).toBe("quarantined");
  expect(current.grant).toEqual({ kind: "owner-ended", at: 2000 });
  expect(current.revision).toBeGreaterThan(first.revision);
  expect(
    f.calls.filter((method) => method === "managedOwnerDecision").length -
      decisions,
  ).toBe(2);
});

it("does not manufacture an automatic generation from legacy deleted proof or restored legacy allocation state", async () => {
  const f = await fixture();
  await f.configure({
    mode: "owner-approved",
    automaticExpiry: false,
    quarantineBudgetBytes: 100000,
  });
  const allocation = await f.allocate("disposable-when-owner-ends");
  await f.host.api.storage.kv.set("managed-cleanup.authoritative-ends.v1", {
    [OWNER]: { kind: "deleted", at: 1000, settled: true, sequence: 1 },
  });
  f.unavailable.add(OWNER);
  let item = (await f.service.reconcile()).allocations[0]!;
  expect(item.grant).toBeNull();
  expect(item.hold?.message).toContain("generation timestamp");
  f.unavailable.delete(OWNER);
  const deleted = { ...f.threads.get(OWNER)!, deletedAt: 1000 };
  f.threads.set(OWNER, deleted);
  item = (await f.service.lifecycle("thread.deleted", deleted)).allocations[0]!;
  expect(item.phase).toBe("quarantined");
  item = (await f.service.request({ action: "restore", ...adminExact(item) }))
    .allocations[0]!;
  await f.host.api.storage.kv.set(
    "managed-cleanup.consumed-owner-end.v1:" + allocation.id,
    null,
  );
  f.restart();
  item = (await f.service.reconcile()).allocations[0]!;
  expect(item.phase).toBe("quarantined");
  expect(item.grant?.kind).toBe("owner-ended");
});

it.each(["before", "after"] as const)(
  "recovers the exact owner-end decision after losing the host response %s its save",
  async (stage) => {
    const f = await fixture();
    await f.configure({
      mode: "owner-approved",
      automaticExpiry: false,
      quarantineBudgetBytes: 100000,
    });
    const allocation = await f.allocate("disposable-when-owner-ends");
    const original = f.threads.get(OWNER)!;
    await f.service.lifecycle("thread.unarchived", original);
    f.failOwnerEnd(stage);
    const archived = { ...original, archivedAt: 1000 };
    f.threads.set(OWNER, archived);

    const first = await f.service.lifecycle("thread.archived", archived);
    expect(first.failures).toContainEqual({
      hostId: HOST,
      allocationId: allocation.id,
      message: expect.stringContaining(
        `${allocation.id}: host-operation-failed during owner-ended`,
      ),
    });
    expect(f.calls).not.toContain("managedTransition");

    f.failOwnerEnd(null);
    f.restart();
    const retryStart = f.calls.length;
    const item = (await f.service.reconcile()).allocations[0]!;
    expect(
      f.calls.slice(retryStart).filter((method) => method === "managedInspect"),
    ).toHaveLength(stage === "before" ? 0 : 1);
    expect(item.id).toBe(allocation.id);
    expect(item.grant?.kind).toBe("owner-ended");
    expect(item.phase).toBe("quarantined");
    expect(
      f.calls.filter((method) => method === "managedOwnerDecision"),
    ).toHaveLength(stage === "before" ? 2 : 1);
    expect(
      await f.host.api.storage.kv.get(
        "managed-cleanup.owner-end-intent.v1:" + allocation.id,
      ),
    ).toBeUndefined();

    f.restart();
    expect((await f.service.reconcile()).allocations[0]?.revision).toBe(
      item.revision,
    );
    expect(
      f.calls.filter((method) => method === "managedTransition"),
    ).toHaveLength(1);
  },
);

it.each(["before", "after"] as const)(
  "protects changed files after losing the owner-end response %s the host save",
  async (stage) => {
    const f = await fixture();
    await f.configure({
      mode: "owner-approved",
      automaticExpiry: false,
      quarantineBudgetBytes: 100000,
    });
    const allocation = await f.allocate("disposable-when-owner-ends");
    const archived = { ...f.threads.get(OWNER)!, archivedAt: 1000 };
    f.threads.set(OWNER, archived);
    f.failOwnerEnd(stage);
    expect((await f.service.reconcile()).failures).toHaveLength(1);

    const artifact = path.join(allocation.path, "new-output");
    await fs.writeFile(artifact, "keep");
    f.failOwnerEnd(null);
    f.restart();

    for (let pass = 0; pass < 2; pass++) {
      const result = await f.service.reconcile();
      expect(result.failures).toEqual([]);
      expect(result.allocations[0]).toMatchObject({
        grant: null,
        hold: { code: "coordinator-hold" },
      });
    }

    expect(f.calls).not.toContain("managedReview");
    expect(f.calls).not.toContain("managedTransition");
    expect(await fs.readFile(artifact, "utf8")).toBe("keep");
    expect(
      await f.host.api.storage.kv.get(
        "managed-cleanup.owner-end-intent.v1:" + allocation.id,
      ),
    ).toBeUndefined();
  },
);

it("rejects a pending owner end if the project changed behind the listing", async () => {
  const f = await fixture();
  const allocation = await f.allocate("disposable-when-owner-ends");
  f.threads.set(OWNER, { ...f.threads.get(OWNER)!, archivedAt: 1000 });
  f.failOwnerEnd("before");
  expect((await f.service.reconcile()).failures).toHaveLength(1);
  f.failOwnerEnd(null);
  f.restart();
  f.overrideList(await f.native.managedList());

  const file = path.join(
    f.directory,
    "data",
    "managed-cleanup",
    "allocations",
    allocation.id + ".json",
  );

  const manifest = JSON.parse(await fs.readFile(file, "utf8"));
  manifest.projectId = "proj_other";
  await fs.writeFile(file, JSON.stringify(manifest));

  const result = await f.service.reconcile();
  expect(result.allocations[0]?.hold?.code).toBe("coordinator-hold");
  expect((await f.native.managedList({ id: allocation.id }))[0]).toMatchObject({
    projectId: "proj_other",
    grant: null,
    revision: manifest.revision,
  });
  expect(f.calls).not.toContain("managedReview");
  expect(f.calls).not.toContain("managedTransition");
});

it.each(["reopened", "new-consumer"] as const)(
  "does not resume an interrupted owner end after %s",
  async (scenario) => {
    const f = await fixture();
    await f.configure({
      mode: "owner-approved",
      automaticExpiry: false,
      quarantineBudgetBytes: 100000,
    });
    const allocation = await f.allocate("disposable-when-owner-ends");
    const original = f.threads.get(OWNER)!;
    const archived = { ...original, archivedAt: 1000 };

    f.threads.set(OWNER, archived);
    f.failOwnerEnd(scenario === "reopened" ? "after" : "before");
    const first = await f.service.lifecycle("thread.archived", archived);
    expect(first.failures).toHaveLength(1);

    if (scenario === "reopened") f.threads.set(OWNER, original);
    else {
      const current = await f.inspect(allocation);

      await f.service.owner(
        {
          request: {
            action: "consumer-register",
            ...exact(current),
            consumerThreadId: CONSUMER,
          },
        },
        f.context(),
      );
    }

    f.failOwnerEnd(null);
    f.restart();

    for (let pass = 0; pass < 2; pass++) {
      const item = (await f.service.reconcile()).allocations[0]!;
      expect(item.grant).toBeNull();
      expect(item.path).toBe(allocation.path);
    }

    expect(f.calls).not.toContain("managedTransition");
  },
);

it("admits a recorded consumer deletion only with authoritative settled proof and preserves an ordinary missing consumer hold", async () => {
  const f = await fixture();
  let item = await f.inspect(await f.allocate());
  item = (
    await f.service.owner(
      {
        request: {
          action: "consumer-register",
          ...exact(item),
          consumerThreadId: CONSUMER,
        },
      },
      f.context(),
    )
  ).allocations[0]!;
  item = await f.release(item);
  const consumer = f.threads.get(CONSUMER)!;
  f.unavailable.add(CONSUMER);
  expect(
    (await f.service.request({ action: "review", ...adminExact(item) }))
      .allocations[0]?.hold?.message,
  ).toContain("unknown");
  await f.service.lifecycle("thread.deleted", { ...consumer, deletedAt: 1000 });
  item = (await f.service.request({ action: "review", ...adminExact(item) }))
    .allocations[0]!;
  expect(item.phase).toBe("quarantined");
  expect(item.consumers[0]?.releasedAt).toBeNull();
});

it("recovers a missed unarchive from a metadata-only owner end and keeps the quarantined allocation restorable", async () => {
  const f = await fixture();
  await f.configure({
    mode: "owner-approved",
    automaticExpiry: false,
    quarantineBudgetBytes: 100000,
  });
  const allocated = await f.allocate("disposable-when-owner-ends");
  await fs.writeFile(
    path.join(allocated.path, "proof.txt"),
    "preserve after reopen",
  );
  const open = f.threads.get(OWNER)!;
  f.threads.set(OWNER, { ...open, archivedAt: 1000 });
  let item = (await f.service.reconcile()).allocations[0]!;
  expect(item.phase).toBe("quarantined");
  f.threads.set(OWNER, open);
  f.restart();
  item = (await f.service.reconcile()).allocations[0]!;
  expect(item.phase).toBe("quarantined");
  expect(item.grant).toBeNull();
  expect(await fs.readFile(path.join(item.path, "proof.txt"), "utf8")).toBe(
    "preserve after reopen",
  );
  item = await f.release(item);
  item = (await f.service.reconcile()).allocations[0]!;
  expect(item.grant?.kind).toBe("native-release");
  expect(item.phase).toBe("quarantined");
});

it("revokes native grants when current metadata proves a known ended owner reopened without a lifecycle event", async () => {
  const f = await fixture();
  await f.configure({
    mode: "owner-approved",
    automaticExpiry: false,
    quarantineBudgetBytes: 100000,
  });
  await f.release(await f.allocate());
  const open = f.threads.get(OWNER)!;
  const archived = { ...open, archivedAt: 1000 };
  f.threads.set(OWNER, archived);

  let item = (await f.service.lifecycle("thread.archived", archived))
    .allocations[0]!;

  expect(item.grant?.kind).toBe("native-release");
  f.threads.set(OWNER, open);
  f.restart();
  item = (await f.service.reconcile()).allocations[0]!;
  expect(item.phase).toBe("quarantined");
  expect(item.grant).toBeNull();
});

it("records an inferred unarchive before acknowledging a fresh native decision and preserves ordinary live native grants", async () => {
  const f = await fixture();
  await f.configure({
    mode: "owner-approved",
    automaticExpiry: false,
    quarantineBudgetBytes: 100000,
  });
  await f.allocate("disposable-when-owner-ends");
  const open = f.threads.get(OWNER)!;
  const archived = { ...open, archivedAt: 1000 };
  f.threads.set(OWNER, archived);

  let item = (await f.service.lifecycle("thread.archived", archived))
    .allocations[0]!;

  f.threads.set(OWNER, open);
  f.restart();
  const inspected = await f.inspect(item);
  expect(inspected.grant).toBeNull();
  expect(inspected.revocation?.reason).toBe("owner-unarchived");
  item = await f.release(item);
  expect(item.grant?.recovery).toBe(true);
  item = (await f.service.reconcile()).allocations[0]!;
  expect(item.grant?.kind).toBe("native-release");

  const ends = await f.host.api.storage.kv.get(
    "managed-cleanup.authoritative-ends.v1",
  );

  expect(ends).toMatchObject({ [OWNER]: { kind: "unarchived" } });
  const live = await fixture();
  await live.configure({
    mode: "owner-approved",
    automaticExpiry: false,
    quarantineBudgetBytes: 100000,
  });
  const ordinary = await live.release(await live.allocate());
  const current = await live.service.reconcile();
  expect(
    current.allocations.find((entry) => entry.id === ordinary.id)?.grant?.kind,
  ).toBe("native-release");
  expect(
    await live.host.api.storage.kv.get("managed-cleanup.authoritative-ends.v1"),
  ).toBeUndefined();
});

it("revokes legacy grants without an epoch acknowledgment even when the current epoch is zero", async () => {
  const f = await fixture();
  await f.configure({
    mode: "owner-approved",
    automaticExpiry: false,
    quarantineBudgetBytes: 100000,
  });
  await f.release(await f.allocate());
  expect((await f.service.reconcile()).allocations[0]?.phase).toBe(
    "quarantined",
  );
  await f.host.api.storage.kv.set("managed-cleanup.unarchive-acks.v1", {});
  f.restart();
  const item = (await f.service.reconcile()).allocations[0]!;
  expect(item.phase).toBe("quarantined");
  expect(item.grant).toBeNull();
  expect(item.revocation?.reason).toBe("owner-ack-missing");
});

it("preserves persisted native-release grants across coordinator restarts without requiring in-memory freshNativeGrants", async () => {
  const f = await fixture();
  await f.configure({
    mode: "owner-approved",
    automaticExpiry: false,
    quarantineBudgetBytes: 100000,
  });
  await f.release(await f.allocate());
  let item = (await f.service.reconcile()).allocations[0]!;
  expect(item.grant?.kind).toBe("native-release");
  const open = f.threads.get(OWNER)!;
  f.threads.set(OWNER, { ...open, archivedAt: 1000 });
  f.threads.set(OWNER, open);
  f.restart();
  item = (await f.service.reconcile()).allocations[0]!;
  expect(item.phase).toBe("quarantined");
  expect(item.grant?.kind).toBe("native-release");
});

it.each(["unavailable", "moved", "deleting"] as const)(
  "holds a reviewed quarantine while owner facts are %s, then rechecks before expiry",
  async (scenario) => {
    const f = await fixture();
    await f.configure({
      mode: "owner-approved",
      automaticExpiry: true,
      quarantineBudgetBytes: 100000,
    });
    const item = await f.allocate("disposable-when-owner-ends");
    await fs.writeFile(path.join(item.path, "proof"), "original");
    const archived = { ...f.threads.get(OWNER)!, archivedAt: 1000 };
    f.threads.set(OWNER, archived);
    const original = (await f.service.reconcile()).allocations[0]!;
    expect(original.phase).toBe("quarantined");
    f.setClock(1000 + MANAGED_HOLDING_MS);
    f.restart();
    f.calls.length = 0;

    if (scenario === "unavailable") f.unavailable.add(OWNER);
    else if (scenario === "moved")
      f.threads.set(OWNER, { ...archived, projectId: "proj_moved" });
    else
      f.threads.set(OWNER, {
        ...archived,
        deletedAt: 2000,
        queuedMessageCount: 1,
      });

    const paused = (await f.service.reconcile()).allocations[0]!;
    expect(paused).toMatchObject({
      phase: "quarantined",
      grant: original.grant,
      revision: original.revision,
      reviewedAt: original.reviewedAt,
      quarantinedAt: original.quarantinedAt,
      hold: { code: "coordinator-hold" },
    });

    const manual = await f.service.request({
      action: "purge",
      ...adminExact(original),
    });

    expect(manual.allocations[0]?.hold?.code).toBe("coordinator-hold");
    expect(f.calls).not.toContain("managedOwnerDecision");
    expect(f.calls).not.toContain("managedTransition");
    expect(await fs.readFile(path.join(paused.path, "proof"), "utf8")).toBe(
      "original",
    );

    f.unavailable.delete(OWNER);
    f.threads.set(
      OWNER,
      scenario === "deleting" ? { ...archived, deletedAt: 2000 } : archived,
    );
    f.restart();
    expect((await f.service.reconcile()).allocations[0]?.phase).toBe("removed");
    expect(f.calls).not.toContain("managedOwnerDecision");
  },
);

it("requires a fresh producer closeout for a revoked keeper across a new archive", async () => {
  const f = await fixture();
  await f.configure({
    mode: "owner-approved",
    automaticExpiry: true,
    quarantineBudgetBytes: 100000,
  });
  const allocated = await f.allocate("disposable-when-owner-ends");
  const source = path.join(allocated.path, "proof");
  const copy = path.join(f.directory, "copy");
  await fs.writeFile(source, "evidence");
  await fs.copyFile(source, copy);
  await f.release(allocated, [
    {
      path: copy,
      sourceRelativePath: "proof",
      reason: "Evidence",
      removalCondition: "Review ends",
    },
  ]);
  const owner = f.threads.get(OWNER)!;
  f.threads.set(OWNER, { ...owner, archivedAt: 1000 });
  const sealed = (await f.service.reconcile()).allocations[0]!;
  expect(sealed.phase).toBe("quarantined");
  f.threads.set(OWNER, owner);

  const reopened = (await f.service.lifecycle("thread.unarchived", owner))
    .allocations[0]!;

  expect(reopened.revocation?.reason).toBe("owner-unarchived");
  f.restart();
  f.calls.length = 0;
  f.threads.set(OWNER, { ...owner, archivedAt: 2000 });
  f.setClock(2000 + MANAGED_HOLDING_MS);
  const current = (await f.service.reconcile()).allocations[0]!;
  expect(current.grant).toBeNull();
  expect(current.hold?.message).toContain("explicit producer closeout");
  expect(f.calls).not.toContain("managedOwnerDecision");
  expect(f.calls).not.toContain("managedTransition");
});

it("preserves a pending owner-end acknowledgment through a failed lookup", async () => {
  const f = await fixture();
  await f.configure({
    mode: "owner-approved",
    automaticExpiry: false,
    quarantineBudgetBytes: 100000,
  });
  await f.allocate("disposable-when-owner-ends");
  const archived = { ...f.threads.get(OWNER)!, archivedAt: 1000 };
  f.threads.set(OWNER, archived);
  f.failOwnerEnd("after");
  expect((await f.service.reconcile()).failures).toHaveLength(1);
  const saved = (await f.native.managedList())[0]!;
  f.failOwnerEnd(null);
  f.unavailable.add(OWNER);
  f.calls.length = 0;
  f.restart();
  expect((await f.service.reconcile()).allocations[0]).toMatchObject({
    grant: saved.grant,
    revision: saved.revision,
    hold: { code: "coordinator-hold" },
  });
  f.unavailable.delete(OWNER);
  f.restart();
  expect((await f.service.reconcile()).allocations[0]).toMatchObject({
    phase: "quarantined",
    grant: saved.grant,
  });
  expect(f.calls).not.toContain("managedOwnerDecision");
});

it("requires explicit review of a renewed quarantine and starts a fresh restore window", async () => {
  const f = await fixture();
  await f.configure({
    mode: "owner-approved",
    automaticExpiry: true,
    quarantineBudgetBytes: 100000,
  });
  await f.allocate("disposable-when-owner-ends");
  const owner = f.threads.get(OWNER)!;
  f.threads.set(OWNER, { ...owner, archivedAt: 1000 });
  expect((await f.service.reconcile()).allocations[0]?.phase).toBe(
    "quarantined",
  );
  f.threads.set(OWNER, owner);

  const reopened = (await f.service.lifecycle("thread.unarchived", owner))
    .allocations[0]!;

  const renewedAt = 1000 + MANAGED_HOLDING_MS;
  f.setClock(renewedAt);
  const renewed = await f.release(reopened);
  expect(renewed).toMatchObject({
    phase: "quarantined",
    grant: { kind: "native-release", recovery: true },
    reviewedAt: null,
    quarantinedAt: renewedAt,
  });
  f.restart();
  f.calls.length = 0;
  f.setClock(renewedAt + MANAGED_HOLDING_MS - 1);
  expect((await f.service.reconcile()).allocations[0]?.reviewedAt).toBeNull();
  expect(f.calls).not.toContain("managedReview");
  expect(f.calls).not.toContain("managedTransition");

  const approved = await f.service.request({
    action: "review",
    ...adminExact(renewed),
  });

  expect(approved.allocations[0]?.reviewedAt).not.toBeNull();
  expect((await f.service.reconcile()).allocations[0]?.phase).toBe(
    "quarantined",
  );
  f.setClock(renewedAt + MANAGED_HOLDING_MS);
  expect((await f.service.reconcile()).allocations[0]?.phase).toBe("removed");
});

it("preserves reloaded grants bound to the exact current consumed owner-end token", async () => {
  const f = await fixture();
  await f.configure({
    mode: "owner-approved",
    automaticExpiry: false,
    quarantineBudgetBytes: 100000,
  });
  await f.allocate("disposable-when-owner-ends");
  f.threads.set(OWNER, { ...f.threads.get(OWNER)!, archivedAt: 1000 });
  let item = (await f.service.reconcile()).allocations[0]!;
  expect(item.grant?.kind).toBe("owner-ended");
  f.restart();
  item = (await f.service.reconcile()).allocations[0]!;
  expect(item.phase).toBe("quarantined");
  expect(item.grant?.kind).toBe("owner-ended");
  item = await f.release(item);
  f.restart();
  item = (await f.service.reconcile()).allocations[0]!;
  expect(item.grant?.kind).toBe("native-release");
});

it("preserves a persisted native-release grant when a later native release loses its response", async () => {
  const f = await fixture();
  await f.configure({
    mode: "owner-approved",
    automaticExpiry: false,
    quarantineBudgetBytes: 100000,
  });
  await f.release(await f.allocate());
  const item = (await f.service.reconcile()).allocations[0]!;
  f.failNativeRelease();
  await expect(f.release(item)).rejects.toThrow("outcome is unknown");
  const current = (await f.service.reconcile()).allocations[0]!;
  expect(current.grant?.kind).toBe("native-release");
});

it("resolves an interrupted rename before checking active owner admission and permits explicit restore with bytes preserved", async () => {
  let interrupt = true;

  const f = await fixture({
    fault: (stage) => {
      if (interrupt && stage === "after-rename") {
        interrupt = false;
        throw new Error("Fixture interruption after quarantine rename.");
      }
    },
  });

  const allocation = await f.allocate();
  await fs.writeFile(
    path.join(allocation.path, "proof.txt"),
    "recoverable bytes",
  );
  const released = await f.release(allocation);

  const interrupted = (
    await f.service.request({ action: "review", ...adminExact(released) })
  ).allocations[0]!;

  expect(interrupted.phase).toBe("quarantine-intent");
  await expect(fs.stat(allocation.path)).rejects.toMatchObject({
    code: "ENOENT",
  });
  const active = { ...f.threads.get(OWNER)!, status: "active" as const };
  f.threads.set(OWNER, active);

  const recovered = (await f.service.lifecycle("thread.unarchived", active))
    .allocations[0]!;

  expect(recovered.phase).toBe("quarantined");
  expect(recovered.path).not.toBe(allocation.path);
  expect(recovered.hold?.message).toContain("not idle");
  expect(
    await fs.readFile(path.join(recovered.path, "proof.txt"), "utf8"),
  ).toBe("recoverable bytes");
  expect(
    f.calls.filter((method) => method === "managedTransition"),
  ).toHaveLength(1);

  const restored = (
    await f.service.request({ action: "restore", ...adminExact(recovered) })
  ).allocations[0]!;

  expect(restored.phase).toBe("kept");
  expect(restored.path).toBe(allocation.path);
  expect(restored.grant).toBeNull();
  expect(await fs.readFile(path.join(restored.path, "proof.txt"), "utf8")).toBe(
    "recoverable bytes",
  );
  await expect(fs.stat(recovered.path)).rejects.toMatchObject({
    code: "ENOENT",
  });
});

it("holds a missing proposal without spending its approval or failing unrelated work", async () => {
  const f = await fixture();
  await f.configure({
    mode: "owner-approved",
    automaticExpiry: false,
    quarantineBudgetBytes: 100000,
  });
  const missing = await f.release(await f.allocate());

  const other = await f.release(
    await f.allocate("keep-until-released", OWNER, "other"),
  );

  const moved = missing.path + "-moved";
  await fs.rename(missing.path, moved);
  const state = await f.service.reconcile();
  expect(state.failures).toEqual([]);
  expect(state.allocations.find((x) => x.id === missing.id)).toMatchObject({
    phase: "proposed",
    reviewedAt: null,
    grant: missing.grant,
    snapshot: missing.snapshot,
    hold: { code: "path-missing" },
  });
  expect(state.allocations.find((x) => x.id === other.id)?.phase).toBe(
    "quarantined",
  );
  await expect(fs.stat(missing.path)).rejects.toMatchObject({ code: "ENOENT" });
  await expect(fs.stat(moved)).resolves.toBeDefined();
  f.restart();
  expect(
    (await f.service.state()).allocations.find((x) => x.id === missing.id),
  ).toBeUndefined();
});

it("yields between records before the hard deadline and resumes at the next allocation", async () => {
  const f = await fixture();
  const first = await f.allocate();
  const second = await f.allocate("keep-until-released", OWNER, "second");
  const items = [first, second].sort((a, b) => a.id.localeCompare(b.id));
  f.factReads.length = 0;

  const timer = vi
    .spyOn(performance, "now")
    .mockImplementation(() => (f.factReads.length ? 28_000 : 0));

  try {
    expect((await f.service.reconcile()).failures).toEqual([]);
    expect(
      await f.host.api.storage.kv.get("managed-cleanup.reconcile-cursor.v1"),
    ).toBe(`${HOST}/${items[0]!.id}`);
    f.factReads.length = 0;
    expect((await f.service.reconcile()).failures).toEqual([]);
    expect(
      await f.host.api.storage.kv.get("managed-cleanup.reconcile-cursor.v1"),
    ).toBe(`${HOST}/${items[1]!.id}`);
  } finally {
    timer.mockRestore();
  }
});

it("reports incomplete inventory instead of denying the native owner identity", async () => {
  const f = await fixture();
  const item = await f.allocate();
  f.offline();
  await expect(f.inspect(item)).rejects.toThrow("inventory");
});

it.each([0, 1])(
  "rechecks an old shared hold beyond a full batch under machine scope with %i queued messages",
  async (queuedMessageCount) => {
    const f = await fixture();
    await f.configure({
      mode: "review",
      automaticExpiry: false,
      quarantineBudgetBytes: 100000,
      budgetScope: "shared",
    });
    const released = await f.release(await f.allocate());
    await f.peer(false);
    await f.service.request({ action: "review", ...adminExact(released) });
    const approved = (await f.native.managedList())[0]!;
    expect(approved.phase).toBe("approved");
    expect((await f.service.state()).allocations[0]?.hold?.message).toContain(
      "host_peer (offline)",
    );
    await f.configure({
      mode: "owner-approved",
      automaticExpiry: false,
      quarantineBudgetBytes: 100000,
      budgetScope: "machine",
    });

    const busy = Array.from({ length: 105 }, (_, i): ManagedAllocation => ({
      ...approved,
      id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
      ownerThreadId: OTHER,
      phase: "kept",
      grant: null,
    }));

    f.overrideList([...busy, approved]);
    f.threads.set(OWNER, { ...f.threads.get(OWNER)!, queuedMessageCount });
    f.calls.length = 0;

    const next = (await f.service.reconcile()).allocations.find(
      (x) => x.id === approved.id,
    )!;

    if (queuedMessageCount) {
      expect(next.hold?.message).toContain("queued messages");
      expect(f.calls).not.toContain("managedTransition");
    } else {
      expect(next.phase).toBe("quarantined");
      expect(next.hold).toBeNull();
    }
  },
);

it("enforces the full local budget independently of offline peers only after explicit selection", async () => {
  const f = await fixture();
  await f.configure({
    mode: "owner-approved",
    automaticExpiry: false,
    quarantineBudgetBytes: 5,
    budgetScope: "machine",
  });
  await f.peer(false);

  for (const key of ["one", "two"]) {
    const item = await f.allocate("keep-until-released", OWNER, key);
    await fs.writeFile(path.join(item.path, "output"), "12345");
    await f.release(item);
    const state = await f.service.reconcile();
    const result = state.allocations.find((x) => x.id === item.id)!;
    expect(state.failures).toContainEqual({
      hostId: "host_peer",
      message: "offline",
    });
    expect(result.phase).toBe(key === "one" ? "quarantined" : "approved");

    if (key === "two") expect(result.hold?.message).toContain("budget is full");
  }
});

it("preserves a released disposable grant across restart and moves to quarantine", async () => {
  const f = await fixture();
  await f.configure({
    mode: "owner-approved",
    automaticExpiry: true,
    quarantineBudgetBytes: 100000,
  });
  const item = await f.release(await f.allocate("disposable-when-owner-ends"));
  f.restart();
  const quarantined = (await f.service.reconcile()).allocations[0]!;
  expect(quarantined.id).toBe(item.id);
  expect(quarantined.phase).toBe("quarantined");
  expect(quarantined.grant?.kind).toBe("native-release");
});

it("protects an explicitly kept or missing-owner allocation across restarts", async () => {
  const f = await fixture();
  await f.configure({
    mode: "owner-approved",
    automaticExpiry: true,
    quarantineBudgetBytes: 100000,
  });
  const item = await f.inspect(await f.allocate("keep-until-released"));
  await f.service.owner(
    {
      request: {
        action: "keep",
        ...exact(item),
        reason: "Preserve the result.",
      },
    },
    f.context(),
  );
  f.restart();
  f.setClock(2000);
  f.threads.set(OWNER, { ...f.threads.get(OWNER)!, archivedAt: 2000 });
  const next = (await f.service.reconcile()).allocations[0]!;
  expect(next.phase).toBe("kept");
  expect(next.grant).toBeNull();
  expect(f.calls).not.toContain("managedTransition");
});

it("prunes missing approved payloads instead of looping on path-missing tombstones", async () => {
  const f = await fixture();
  await f.configure({
    mode: "review",
    automaticExpiry: false,
    quarantineBudgetBytes: 10 * 1024 ** 3,
    budgetScope: "shared",
  });
  const released = await f.release(await f.allocate());
  await f.peer(false);
  await f.service.request({ action: "review", ...adminExact(released) });
  const moved = released.path + "-moved";
  await fs.rename(released.path, moved);
  await f.peer(true);
  const missing = (await f.service.reconcile()).allocations[0]!;
  expect(missing.hold?.code).toBe("path-missing");
  f.calls.length = 0;
  const next = await f.service.reconcile();
  expect(next.allocations).toEqual([]);
  expect(await f.native.managedList()).toEqual([]);
  expect(f.calls).not.toContain("managedTransition");
});

it("makes room with expired verification payloads beyond a full rotation while preserving the restore floor", async () => {
  const f = await fixture();
  await f.configure({
    mode: "owner-approved",
    automaticExpiry: true,
    quarantineBudgetBytes: 100000,
  });
  await f.release(await f.allocate());
  const quarantined = (await f.service.reconcile()).allocations[0]!;
  expect(quarantined.phase).toBe("quarantined");

  const busy = Array.from({ length: 105 }, (_, index): ManagedAllocation => ({
    ...quarantined,
    id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    ownerThreadId: OTHER,
    phase: "kept",
    grant: null,
  }));

  f.threads.set(OTHER, { ...f.threads.get(OTHER)!, queuedMessageCount: 1 });
  f.overrideList([...busy, quarantined]);

  for (const offset of [-1, 0]) {
    f.setClock(1000 + MANAGED_HOLDING_MS + offset);
    await f.host.api.storage.kv.set(
      "managed-cleanup.reconcile-cursor.v1",
      null,
    );
    await f.service.reconcile();
    const listed = await f.native.managedList();

    if (offset === 0) expect(listed).toEqual([]);
    else expect(listed[0]?.phase).toBe("quarantined");
  }
});

it("acknowledges a persisted owner-end grant after the coordinator stops before updating its lifecycle checkpoint", async () => {
  const f = await fixture();
  await f.configure({
    mode: "owner-approved",
    automaticExpiry: false,
    quarantineBudgetBytes: 100000,
  });
  const allocation = await f.allocate("disposable-when-owner-ends");
  const owner = { ...f.threads.get(OWNER)!, archivedAt: 1000 };
  f.threads.set(OWNER, owner);

  const storage = f.host.api.storage.kv;
  const set = storage.set.bind(storage);

  const failure = vi
    .spyOn(storage, "set")
    .mockImplementation(async (key, value) => {
      if (key === "managed-cleanup.unarchive-acks.v1")
        throw new Error(
          "Fixture stopped before saving its lifecycle checkpoint.",
        );

      return set(key, value);
    });

  const first = await f.service.lifecycle("thread.archived", owner);
  expect(first.failures).toHaveLength(1);
  expect(f.calls).not.toContain("managedTransition");
  expect((await f.native.managedList())[0]).toMatchObject({
    phase: "proposed",
    grant: { kind: "owner-ended" },
  });
  failure.mockRestore();

  f.restart();
  const recovered = (await f.service.reconcile()).allocations[0]!;
  expect(recovered.id).toBe(allocation.id);
  expect(recovered.phase).toBe("quarantined");
  expect(
    f.calls.filter((method) => method === "managedOwnerDecision"),
  ).toHaveLength(1);
});

it.each(["proposed", "approved"] as const)(
  "keeps a %s archive grant across deletion while review or capacity is pending",
  async (phase) => {
    const f = await fixture();
    const mode = phase === "proposed" ? "review" : "owner-approved";
    await f.configure({
      mode,
      automaticExpiry: true,
      quarantineBudgetBytes: 1,
    });
    const item = await f.allocate("disposable-when-owner-ends");
    await fs.writeFile(path.join(item.path, "proof"), "recover");
    const archived = { ...f.threads.get(OWNER)!, archivedAt: 1000 };
    f.threads.set(OWNER, archived);

    const original = (await f.service.lifecycle("thread.archived", archived))
      .allocations[0]!;

    expect(original.phase).toBe(phase);
    expect(original.grant?.kind).toBe("owner-ended");

    f.setClock(2000);
    f.unavailable.add(OWNER);
    f.restart();
    f.calls.length = 0;
    await f.service.lifecycle("thread.deleted", {
      ...archived,
      deletedAt: 2000,
    });
    f.restart();
    const waiting = (await f.service.reconcile()).allocations[0]!;
    expect(waiting).toMatchObject({
      phase,
      revision: original.revision,
      reviewedAt: original.reviewedAt,
      grant: original.grant,
      quarantinedAt: null,
    });
    expect(f.calls).not.toContain("managedTransition");

    f.setClock(3000);
    await f.configure({
      mode,
      automaticExpiry: true,
      quarantineBudgetBytes: 1000,
    });
    const ready = (await f.service.reconcile()).allocations[0]!;

    if (phase === "proposed") {
      expect(ready.phase).toBe("proposed");
      await f.service.request({ action: "review", ...adminExact(ready) });
    }

    expect((await f.native.managedList())[0]).toMatchObject({
      phase: "quarantined",
      grant: original.grant,
      quarantinedAt: 3000,
      purgeEligibleAt: 3000 + MANAGED_HOLDING_MS,
    });
    expect(f.calls).not.toContain("managedOwnerDecision");
  },
);

it.each(["changed", "missing keeper"] as const)(
  "never moves a %s allocation when a held archive approval reaches deletion",
  async (scenario) => {
    const f = await fixture();
    const policy = { mode: "owner-approved", automaticExpiry: true } as const;
    await f.configure({ ...policy, quarantineBudgetBytes: 1 });
    const item = await f.allocate("disposable-when-owner-ends");
    const proof = path.join(item.path, "proof");
    const keeper = path.join(f.directory, "keeper");
    await fs.writeFile(proof, "recover");

    if (scenario === "missing keeper") {
      await fs.copyFile(proof, keeper);
      await f.release(item, [
        { path: keeper, reason: "Evidence", removalCondition: "Review ends" },
      ]);
      f.restart();
      await f.service.reconcile();
    }

    f.setClock(2000);
    const archived = { ...f.threads.get(OWNER)!, archivedAt: 2000 };
    f.threads.set(OWNER, archived);

    const approved = (await f.service.lifecycle("thread.archived", archived))
      .allocations[0]!;

    expect(approved.phase).toBe("approved");

    if (scenario === "missing keeper") await fs.unlink(keeper);
    else await fs.writeFile(proof, "new bytes");

    f.restart();
    f.unavailable.add(OWNER);
    f.setClock(3000);
    await f.configure({ ...policy, quarantineBudgetBytes: 1000 });
    await f.service.lifecycle("thread.deleted", {
      ...archived,
      deletedAt: 3000,
    });
    f.restart();
    const held = (await f.service.reconcile()).allocations[0]!;
    expect(held.quarantinedAt).toBeNull();
    expect(held.hold).not.toBeNull();
    expect(await fs.readFile(proof, "utf8")).toBe(
      scenario === "missing keeper" ? "recover" : "new bytes",
    );
  },
);

it("carries an archived owner's reviewed quarantine through settled deletion without revoking it on restart", async () => {
  const f = await fixture();
  await f.configure({
    mode: "owner-approved",
    automaticExpiry: true,
    quarantineBudgetBytes: 1000,
    budgetScope: "machine",
  });
  const item = await f.allocate("disposable-when-owner-ends");
  await fs.writeFile(path.join(item.path, "proof"), "recover");
  const archived = { ...f.threads.get(OWNER)!, archivedAt: 1000 };
  f.threads.set(OWNER, archived);

  const sealed = (await f.service.lifecycle("thread.archived", archived))
    .allocations[0]!;

  expect(sealed.phase).toBe("quarantined");
  f.setClock(2000);
  f.unavailable.add(OWNER);
  f.restart();
  f.calls.length = 0;

  const settled = await f.service.lifecycle("thread.deleted", {
    ...archived,
    deletedAt: 2000,
  });

  expect(settled.allocations[0]).toMatchObject({
    revision: sealed.revision,
    grant: sealed.grant,
    reviewedAt: sealed.reviewedAt,
    quarantinedAt: 1000,
    hold: null,
  });
  expect(f.calls).not.toContain("managedOwnerDecision");
  f.restart();
  f.setClock(1000 + MANAGED_HOLDING_MS - 1);
  expect((await f.service.reconcile()).allocations[0]?.phase).toBe(
    "quarantined",
  );
  expect(await fs.readFile(path.join(sealed.path, "proof"), "utf8")).toBe(
    "recover",
  );
  f.setClock(1000 + MANAGED_HOLDING_MS);
  expect((await f.service.reconcile()).allocations[0]).toMatchObject({
    phase: "removed",
    removedLogicalBytes: 7,
  });
});

it.each(["shelved", "changed"] as const)(
  "protects a %s archived allocation on deletion",
  async (scenario) => {
    const f = await fixture();
    await f.configure({
      mode: "owner-approved",
      automaticExpiry: true,
      quarantineBudgetBytes: 1000,
    });
    const item = await f.allocate("disposable-when-owner-ends");
    await fs.writeFile(path.join(item.path, "proof"), "before");
    const archived = { ...f.threads.get(OWNER)!, archivedAt: 1000 };
    f.threads.set(OWNER, archived);

    const sealed = (await f.service.lifecycle("thread.archived", archived))
      .allocations[0]!;

    if (scenario === "changed")
      await fs.writeFile(path.join(sealed.path, "proof"), "after");

    const deleted = {
      ...archived,
      deletedAt: 2000,
      shelvedAt: scenario === "shelved" ? 1500 : null,
    };

    f.threads.set(OWNER, deleted);
    f.restart();
    f.setClock(1000 + MANAGED_HOLDING_MS);
    await f.service.lifecycle("thread.deleted", deleted);
    const current = (await f.service.reconcile()).allocations[0]!;
    expect(current.phase).toBe("quarantined");
    expect(current.removedLogicalBytes).toBe(0);
    expect(await fs.readFile(path.join(sealed.path, "proof"), "utf8")).toBe(
      scenario === "changed" ? "after" : "before",
    );
  },
);

it("keeps a safe reconciliation failure through unrelated idle passes until the affected allocation recovers", async () => {
  const f = await fixture();
  await f.configure({
    mode: "owner-approved",
    automaticExpiry: true,
    quarantineBudgetBytes: 1000,
  });
  const allocated = await f.allocate("disposable-when-owner-ends");
  const archived = { ...f.threads.get(OWNER)!, archivedAt: 1000 };
  f.threads.set(OWNER, archived);
  const log = vi.spyOn(f.host.api.log, "warn");
  f.failOwnerEnd("before");
  const first = await f.service.lifecycle("thread.archived", archived);
  expect(first.failures[0]?.message).toContain(allocated.id);
  f.restart();
  const other = await f.allocate("keep-until-released", OTHER, "other");
  const observed = await f.inspect(other, OTHER);
  await f.service.owner(
    {
      request: {
        action: "release",
        ...exact(observed),
        reason: "done",
        closeout: { outcome: "success", retainedOutputs: [] },
      },
    },
    f.context(OTHER),
  );
  const idle = await f.service.lifecycle("thread.idle", f.threads.get(OTHER)!);
  expect(idle.allocations.find((x) => x.id === other.id)?.phase).toBe(
    "quarantined",
  );
  f.restart();
  const pending = await f.service.state();
  expect(pending.failures).toEqual(first.failures);
  expect(pending.failures[0]?.message).toContain("owner-ended");
  expect(JSON.stringify(log.mock.calls)).toContain(allocated.id);
  expect(JSON.stringify([pending, log.mock.calls])).not.toContain(
    "Fixture owner-end",
  );
  f.failOwnerEnd(null);
  const recovered = await f.service.reconcile();
  expect(recovered.failures).toEqual([]);
  expect(recovered.allocations.find((x) => x.id === allocated.id)?.phase).toBe(
    "quarantined",
  );
  expect((await f.service.state()).failures).toEqual([]);
});

it("records the failing lifecycle checkpoint without leaking storage error details", async () => {
  const f = await fixture();
  const item = await f.allocate();
  const kv = f.host.api.storage.kv;
  const get = kv.get.bind(kv);

  const injection = vi.spyOn(kv, "get").mockImplementation(async (key) => {
    if (key === "managed-cleanup.consumed-owner-end.v1:" + item.id)
      throw Object.assign(new Error("private /home/owner"), { code: "EIO" });

    return get(key);
  });

  const result = await f.service.reconcile();
  expect(result.failures[0]?.message).toContain("advance");
  expect(result.failures[0]?.message).toContain("EIO");
  expect(JSON.stringify(result)).not.toContain("private /home");
  injection.mockRestore();
  expect((await f.service.reconcile()).failures).toEqual([]);
});

it("passes over approvals larger than available capacity without repeating full inventories or starving a fit", async () => {
  const f = await fixture();
  await f.configure({
    mode: "owner-approved",
    automaticExpiry: true,
    quarantineBudgetBytes: 5,
    budgetScope: "machine",
  });
  const first = await f.allocate();
  await fs.writeFile(path.join(first.path, "bytes"), "1234");
  await f.release(first);
  const sealed = (await f.service.reconcile()).allocations[0]!;
  const waiting: ManagedAllocation[] = [];

  for (let i = 0; i < 10; i++)
    waiting.push(await f.allocate("keep-until-released", OWNER, "wait-" + i));
  waiting.sort((a, b) => a.id.localeCompare(b.id));
  const approved: ManagedAllocation[] = [];

  for (const entry of waiting) {
    await fs.writeFile(
      path.join(entry.path, "bytes"),
      entry === waiting.at(-1) ? "1" : "12",
    );
    const release = await f.release(entry);
    approved.push(await f.native.managedReview(exact(release)));
  }

  const backlog = Array.from({ length: 105 }, (_, i): ManagedAllocation => ({
    ...sealed,
    id: "00000000-0000-4000-8000-" + String(i).padStart(12, "0"),
    phase: "kept",
    ownerThreadId: OTHER,
    grant: null,
  }));

  f.overrideList([...backlog, ...approved, sealed]);
  f.calls.length = 0;
  const pass = await f.service.reconcile();
  expect(
    pass.allocations.find((x) => x.id === approved.at(-1)!.id)?.phase,
  ).toBe("quarantined");
  expect(pass.allocations.find((x) => x.id === sealed.id)?.quarantinedAt).toBe(
    1000,
  );
  expect(pass.allocations.find((x) => x.id === approved[0]!.id)?.phase).toBe(
    "approved",
  );
  expect(f.calls.filter((x) => x === "managedList")).toHaveLength(1);
  expect(f.calls.filter((x) => x === "managedTransition")).toHaveLength(1);
  expect(pass.failures).toEqual([]);
  f.overrideList(await f.native.managedList());
  f.calls.length = 0;
  const full = await f.service.reconcile();
  expect(
    full.allocations.find((x) => x.id === approved[0]!.id)?.hold?.message,
  ).toContain("0 bytes available");
  expect(f.calls.filter((x) => x === "managedList")).toHaveLength(1);
  expect(f.calls).not.toContain("managedTransition");
});

it("reports an interrupted reconciliation as protected when a participant resumes", async () => {
  const f = await fixture();
  await f.configure({
    mode: "owner-approved",
    automaticExpiry: true,
    quarantineBudgetBytes: 1000,
  });
  const allocated = await f.allocate();
  await fs.writeFile(path.join(allocated.path, "work"), "active");
  await f.release(allocated);
  const started = f.pauseTransition();
  const running = f.service.reconcile();
  await started;
  f.threads.set(OWNER, { ...f.threads.get(OWNER)!, queuedMessageCount: 1 });
  f.emitChange(OWNER);
  const deferred = await running;
  expect(deferred.failures).toEqual([]);
  expect(deferred.allocations[0]?.hold?.message).toContain(
    "participating chat changed",
  );
  f.resumeTransitions();
  f.calls.length = 0;
  expect((await f.service.reconcile()).allocations[0]?.hold?.message).toContain(
    "queued",
  );
  expect(f.calls).not.toContain("managedTransition");
  expect(await fs.readFile(path.join(allocated.path, "work"), "utf8")).toBe(
    "active",
  );
});

it("passes the latest expiry enablement to the host on automatic removal", async () => {
  const f = await fixture();

  const policy = {
    mode: "owner-approved",
    automaticExpiry: false,
    quarantineBudgetBytes: 1000,
  } satisfies ManagedPolicyDraft;

  await f.configure(policy);
  await f.release(await f.allocate());
  const sealed = (await f.service.reconcile()).allocations[0]!;
  expect(sealed.phase).toBe("quarantined");
  const enabled = 1000 + MANAGED_HOLDING_MS;
  f.setClock(enabled);
  await f.configure({ ...policy, automaticExpiry: true });
  const transition = vi.spyOn(f.native, "managedTransition");
  f.setClock(enabled + MANAGED_HOLDING_MS - 1);
  expect((await f.service.reconcile()).allocations[0]?.phase).toBe(
    "quarantined",
  );
  expect(transition).not.toHaveBeenCalled();
  f.setClock(enabled + MANAGED_HOLDING_MS);
  expect((await f.service.reconcile()).allocations[0]?.phase).toBe("removed");
  expect(transition.mock.calls[0]?.[0]).toMatchObject({
    action: "purge",
    expiryEnabledAt: enabled,
  });
});

it("records a timed out capacity refresh without leaking host details or using a partial inventory", async () => {
  const f = await fixture();
  await f.configure({
    mode: "owner-approved",
    automaticExpiry: true,
    budgetScope: "machine",
    quarantineBudgetBytes: 1000,
  });
  await f.release(await f.allocate());
  f.calls.length = 0;
  f.failLocalList(true);
  const failed = await f.service.reconcile();
  expect(failed.failures[0]?.message).toContain("inventory-unavailable");
  expect(JSON.stringify(failed)).not.toContain("Private detail");
  expect(f.calls).not.toContain("managedTransition");
  f.failLocalList(false);
  const recovered = await f.service.reconcile();
  expect(recovered.failures).toEqual([]);
  expect(recovered.allocations[0]?.phase).toBe("quarantined");
});

it("surfaces a legacy hold whose failure summary was lost until the exact allocation is checked", async () => {
  const f = await fixture();
  const item = await f.allocate();

  const hold = {
    code: "coordinator-hold",
    message: `Managed reconciliation on ${HOST} failed (host-operation-failed). The allocation remains held.`,
    at: 1000,
  };

  await f.host.api.storage.kv.set("managed-cleanup.observations.v1", {
    holds: [{ hostId: HOST, ...exact(item), hold }],
    failures: [],
  });
  f.restart();
  const recovered = await f.service.state();
  expect(recovered.failures).toEqual([
    {
      hostId: HOST,
      allocationId: item.id,
      message: expect.stringContaining("host-operation-failed"),
    },
  ]);
  expect(recovered.allocations[0]?.hold).toEqual(hold);
  expect((await f.service.reconcile()).failures).toEqual([]);
  expect((await f.service.state()).failures).toEqual([]);
});

it.each(["restored", "revoked"] as const)(
  "does not regrant %s files when deletion completes the same archive generation",
  async (scenario) => {
    const f = await fixture();
    await f.configure({
      mode: "owner-approved",
      automaticExpiry: true,
      quarantineBudgetBytes: 1000,
    });
    const scratchItem = await f.allocate("disposable-when-owner-ends");
    await fs.writeFile(path.join(scratchItem.path, "file"), "first");
    const archived = { ...f.threads.get(OWNER)!, archivedAt: 1000 };
    f.threads.set(OWNER, archived);

    let item = (await f.service.lifecycle("thread.archived", archived))
      .allocations[0]!;

    expect(item.phase).toBe("quarantined");

    if (scenario === "restored")
      item = (
        await f.service.request({ action: "restore", ...adminExact(item) })
      ).allocations[0]!;
    const file = path.join(item.path, "file");
    await fs.writeFile(file, "replacement");

    if (scenario === "revoked") item = await f.inspect(item);
    expect(item.grant).toBeNull();
    f.restart();
    f.setClock(2000);
    f.calls.length = 0;
    const deleted = { ...archived, deletedAt: 2000 };
    f.unavailable.add(OWNER);
    await f.service.lifecycle("thread.deleted", deleted);
    f.restart();
    f.setClock(2000 + MANAGED_HOLDING_MS);
    const final = (await f.service.reconcile()).allocations[0]!;
    expect(f.calls).not.toContain("managedOwnerDecision");
    expect(final).toMatchObject({
      phase: item.phase,
      grant: null,
      removedLogicalBytes: 0,
    });
    expect(await fs.readFile(file, "utf8")).toBe("replacement");
  },
);

it("preserves failures and current host visibility beyond one full batch", async () => {
  const f = await fixture();
  const item = await f.allocate();
  const kv = f.host.api.storage.kv;

  const prior = Array.from({ length: 100 }, (_, i) => ({
    hostId: HOST,
    allocationId: "00000000-0000-4000-8000-" + String(i).padStart(12, "0"),
    message: "Earlier failure " + i,
  }));

  await kv.set("managed-cleanup.observations.v1", {
    holds: [],
    failures: prior,
  });
  await f.peer(false);
  const get = kv.get.bind(kv);

  const injected = vi.spyOn(kv, "get").mockImplementation(async (key) => {
    if (key === "managed-cleanup.consumed-owner-end.v1:" + item.id)
      throw new Error("failed");

    return get(key);
  });

  await f.service.reconcile();
  injected.mockRestore();
  f.restart();
  const { failures } = await f.service.state();
  expect(failures).toContainEqual({ hostId: "host_peer", message: "offline" });
  expect(failures).toContainEqual(prior[0]);
  expect(failures).toContainEqual(
    expect.objectContaining({ allocationId: item.id }),
  );
  expect(failures).toHaveLength(102);
});

it("keeps receipts within the SDK byte limit by prioritizing failures over ordinary holds", async () => {
  const f = await fixture();
  const item = await f.allocate();
  const kv = f.host.api.storage.kv;
  const key = "managed-cleanup.observations.v1";

  const allocations = Array.from({ length: 100 }, (_, i) => ({
    ...item,
    id: "00000000-0000-4000-8000-" + String(i).padStart(12, "0"),
  }));

  f.overrideList(allocations);
  f.threads.set(OWNER, { ...f.threads.get(OWNER)!, pinnedAt: 1000 });

  const failure = {
    hostId: HOST,
    allocationId: item.id,
    message: "pending fault",
  };

  const row = {
    hostId: HOST,
    ...exact(item),
    hold: { code: "coordinator-hold", message: "測".repeat(90), at: 1000 },
  };

  const id = "10000000-0000-4000-8000-";
  const size = Buffer.byteLength(JSON.stringify(row)) + 1;

  const holds = Array.from({ length: Math.floor(255000 / size) }, (_, i) => ({
    ...row,
    id: id + String(i).padStart(12, "0"),
  }));

  await kv.set(key, { holds, failures: [failure] });
  const warn = vi.spyOn(f.host.api.log, "warn");
  const pass = await f.service.reconcile();
  expect(pass.allocations).toHaveLength(100);
  expect(pass.failures).toContainEqual(failure);
  expect(
    Buffer.byteLength(JSON.stringify(await kv.get(key))),
  ).toBeLessThanOrEqual(256 * 1024);
  expect(warn).toHaveBeenCalledWith(expect.stringContaining("omitted"));
  f.restart();
  const visible = await f.service.state();
  expect(visible.failures).toContainEqual(failure);
  expect(
    visible.allocations.every((x) => x.hold?.message.includes("pinned")),
  ).toBe(true);
});

it("only charges present quarantines and counts a returning folder again", async () => {
  const f = await fixture();
  await f.configure({
    mode: "owner-approved",
    automaticExpiry: false,
    quarantineBudgetBytes: 5,
    budgetScope: "machine",
  });

  async function add(key: string) {
    const item = await f.allocate("keep-until-released", OWNER, key);
    await fs.writeFile(path.join(item.path, "output"), "12345");
    await f.release(item);
    const state = await f.service.reconcile();

    return state.allocations.find((x) => x.id === item.id)!;
  }

  const first = await add("first");
  expect(first.phase).toBe("quarantined");
  const container = path.dirname(first.path);
  await fs.rename(container, container + ".aside");

  const missing = (await f.native.managedList()).find(
    (x) => x.id === first.id,
  )!;

  expect(missing.hold?.code).toBe("quarantine-missing");
  expect(missing.snapshot).toEqual(first.snapshot);
  expect(missing.removedLogicalBytes).toBe(0);
  const second = await add("second");
  expect(second.phase).toBe("quarantined");
  await fs.rename(container + ".aside", container);
  await fs.rename(
    path.dirname(second.path),
    path.dirname(second.path) + ".aside",
  );

  const returned = (await f.native.managedList()).find(
    (x) => x.id === first.id,
  )!;

  expect(returned.hold).toBeNull();
  expect((await add("third")).hold?.message).toContain("budget is full");
  expect(await fs.readFile(path.join(first.path, "output"), "utf8")).toBe(
    "12345",
  );
});

it("WP-8B: isolates offline hosts under default machine budget scope and avoids redundant managedList per quarantine", async () => {
  const f = await fixture();
  await f.peer(false);
  const item = await f.release(await f.allocate());
  await f.configure({
    mode: "owner-approved",
    automaticExpiry: false,
    quarantineBudgetBytes: 100000,
  });
  f.calls.length = 0;
  const result = await f.service.reconcile();
  expect(result.allocations.find((a) => a.id === item.id)?.phase).toBe(
    "quarantined",
  );
  expect(f.calls.filter((call) => call === "managedList")).toHaveLength(1);
});

it("WP-8B: hasKeeperInDirectory fails closed on target-host error/listErrors while ignoring offline peer hosts", async () => {
  const f = await fixture();
  await f.peer(false);
  expect(await f.service.hasKeeperInDirectory(HOST, "/tmp/thr_archived")).toBe(
    false,
  );
  f.failInventory();
  expect(
    await f.service.hasKeeperInDirectory("host_peer", "/tmp/thr_archived"),
  ).toBe(true);
});

it("WP-8B: surfaces per-item corrupt manifests in failures and fails closed for budget admission", async () => {
  const f = await fixture();
  const item = await f.release(await f.allocate());
  const brokenId = "88c98341-9005-455f-b4f3-7819571354f6";
  await fs.writeFile(
    path.join(
      f.directory,
      "data",
      "managed-cleanup",
      "allocations",
      `${brokenId}.json`,
    ),
    "{",
  );
  await f.configure({
    mode: "owner-approved",
    automaticExpiry: false,
    quarantineBudgetBytes: 100000,
  });
  const state = await f.service.reconcile();
  expect(state.allocations.some((entry) => entry.id === item.id)).toBe(true);
  expect(state.failures).toContainEqual(
    expect.objectContaining({
      hostId: HOST,
      allocationId: brokenId,
      message: `${brokenId}: invalid-record`,
    }),
  );
  expect(state.allocations.find((entry) => entry.id === item.id)?.phase).toBe(
    "approved",
  );
  expect(await f.service.hasKeeperInDirectory(HOST, "/tmp/thr_archived")).toBe(
    true,
  );
});

it("WP-8B: models explicit 3-state active | trash | deleted transitions", () => {
  const active = managedLifecycleState({
    phase: "allocated",
    quarantinedAt: null,
    purgeEligibleAt: null,
    removedLogicalBytes: 0,
  });

  expect(active).toEqual({ kind: "active", phase: "allocated" });

  const trash = transitionManagedLifecycle(active, {
    type: "enter-trash",
    quarantinedAt: 1000,
  });

  expect(trash).toEqual({
    kind: "trash",
    phase: "quarantined",
    quarantinedAt: 1000,
    purgeEligibleAt: 1000 + MANAGED_HOLDING_MS,
  });
  expect(
    managedLifecycleState({
      phase: "quarantined",
      quarantinedAt: null,
      purgeEligibleAt: null,
      removedLogicalBytes: 0,
    }),
  ).toEqual({
    kind: "trash",
    phase: "quarantined",
    quarantinedAt: null,
    purgeEligibleAt: null,
  });
  expect(transitionManagedLifecycle(trash, { type: "restore" })).toEqual({
    kind: "active",
    phase: "kept",
  });

  const deleted = transitionManagedLifecycle(trash, {
    type: "purge",
    removedLogicalBytes: 512,
  });

  expect(deleted).toEqual({
    kind: "deleted",
    phase: "removed",
    removedLogicalBytes: 512,
  });
  expect(transitionManagedLifecycle(deleted, { type: "restore" })).toEqual(
    deleted,
  );
});

it("stops an override purge if a process appears after the quarantine move", async () => {
  const f = await fixture({
    inspectProcesses: async (target) =>
      path.basename(target) === "quarantine"
        ? { kind: "busy", message: "Still in use" }
        : { kind: "idle" },
  });

  const held = await f.inspect(await f.allocate());

  const result = await f.service.request({
    action: "purge",
    ...adminExact(held),
    override: true,
  });

  expect(result.allocations[0]).toMatchObject({
    phase: "quarantined",
    hold: { code: "process-busy" },
  });
  expect(f.calls.filter((call) => call === "managedTransition")).toHaveLength(
    1,
  );
});

it.each(["approve", "purge"] as const)(
  "stops after a held keeper review during override %s",
  async (action) => {
    const f = await fixture();
    await f.configure({
      mode: "review",
      automaticExpiry: false,
      quarantineBudgetBytes: 1,
    });
    const allocated = await f.allocate();
    const proof = path.join(allocated.path, "proof");
    const keeper = path.join(f.directory, "keeper");
    await fs.writeFile(proof, "evidence");
    await fs.copyFile(proof, keeper);

    const released = await f.release(allocated, [
      {
        path: keeper,
        sourceRelativePath: "proof",
        reason: "Evidence",
        removalCondition: "Review ends",
      },
    ]);

    const approved = (
      await f.service.request({ action: "review", ...adminExact(released) })
    ).allocations[0]!;

    expect(approved.phase).toBe("approved");
    await fs.unlink(keeper);
    f.calls.length = 0;

    const result = await f.service.request({
      action,
      ...adminExact(approved),
      override: true,
    });

    expect(result.allocations[0]?.hold?.code).toMatch(/^keeper-/);
    expect(f.calls).toContain("managedReview");
    expect(f.calls).not.toContain("managedTransition");
    expect(await fs.readFile(proof, "utf8")).toBe("evidence");
  },
);

it("WP-8B: admin override approve/purge clears stuck held allocations through managedService.request", async () => {
  const f = await fixture();
  const allocated = await f.allocate("keep-until-released");
  const held = await f.inspect(allocated);
  expect(held.grant).toBeNull();

  f.host.harness.sdk.stub("subscribe", () => {
    throw new Error("Caller-scoped SDK subscriptions are unavailable");
  });

  const approved = await f.service.request({
    action: "approve",
    ...adminExact(held),
    override: true,
  });

  expect(approved.allocations[0]?.phase).toBe("quarantined");
  expect(approved.allocations[0]?.grant?.kind).toBe("admin-override");

  const purged = await f.service.request({
    action: "purge",
    ...adminExact(approved.allocations[0]!),
    override: true,
  });

  expect(purged.allocations[0]?.phase).toBe("removed");
  expect(await f.native.managedList()).toEqual([]);
});

it("does not let revoked quarantined allocations deadlock the quarantine budget", async () => {
  const f = await fixture();
  await f.configure({
    mode: "owner-approved",
    automaticExpiry: true,
    quarantineBudgetBytes: 5,
    budgetScope: "machine",
  });
  const first = await f.allocate("keep-until-released", OWNER, "first");
  await fs.writeFile(path.join(first.path, "proof.txt"), "12345");
  const firstReleased = await f.release(first);

  const firstQuarantined = (
    await f.service.request({
      action: "review",
      ...adminExact(firstReleased),
    })
  ).allocations[0]!;

  expect(firstQuarantined.phase).toBe("quarantined");
  await fs.writeFile(path.join(firstQuarantined.path, "proof.txt"), "123456");
  const revoked = await f.inspect(firstQuarantined);
  expect(revoked.phase).toBe("quarantined");
  expect(revoked.grant).toBeNull();

  const second = await f.allocate("keep-until-released", OWNER, "second");
  await fs.writeFile(path.join(second.path, "proof.txt"), "abcde");
  const secondReleased = await f.release(second);

  const secondResult = (
    await f.service.request({
      action: "review",
      ...adminExact(secondReleased),
    })
  ).allocations[0]!;

  expect(secondResult.phase).toBe("quarantined");
  expect(secondResult.hold).toBeNull();
});

it("excludes keeper-changed held quarantine from budget while keeping quarantine-unverified reserved", async () => {
  const f = await fixture();
  await f.configure({
    mode: "owner-approved",
    automaticExpiry: true,
    quarantineBudgetBytes: 5,
    budgetScope: "machine",
  });
  const first = await f.allocate("keep-until-released", OWNER, "first");
  const keeper = path.join(f.directory, "kept-output.txt");
  await fs.writeFile(path.join(first.path, "proof.txt"), "12345");
  await fs.writeFile(keeper, "12345");

  const firstReleased = await f.release(first, [
    { path: keeper, reason: "Final proof", removalCondition: "Retired" },
  ]);

  const firstQuarantined = (
    await f.service.request({
      action: "review",
      ...adminExact(firstReleased),
    })
  ).allocations[0]!;

  expect(firstQuarantined.phase).toBe("quarantined");
  await fs.writeFile(keeper, "tampered");
  f.setClock(1000 + MANAGED_HOLDING_MS);

  const heldFirst = (await f.service.reconcile()).allocations.find(
    (entry) => entry.id === first.id,
  )!;

  expect(heldFirst.hold?.code).toBe("keeper-changed");

  const second = await f.allocate("keep-until-released", OWNER, "second");
  await fs.writeFile(path.join(second.path, "proof.txt"), "abcde");
  const secondReleased = await f.release(second);

  const secondQuarantined = (
    await f.service.request({
      action: "review",
      ...adminExact(secondReleased),
    })
  ).allocations[0]!;

  expect(secondQuarantined.phase).toBe("quarantined");

  await f.configure({
    mode: "owner-approved",
    automaticExpiry: true,
    quarantineBudgetBytes: 5,
    budgetScope: "shared",
  });
  await f.peer(true, [
    {
      ...secondQuarantined,
      id: "00000000-0000-4000-8000-000000000099",
      hostId: "host_peer",
      phase: "quarantined",
      hold: {
        code: "quarantine-unverified",
        message: "unverified",
        at: 1000,
      },
      snapshot: {
        ...secondQuarantined.snapshot!,
        logicalBytes: 5,
        allocatedBytes: 5,
      },
    },
  ]);

  const third = await f.allocate("keep-until-released", OWNER, "third");
  await fs.writeFile(path.join(third.path, "proof.txt"), "vwxyz");
  const thirdReleased = await f.release(third);

  const thirdResult = (
    await f.service.request({
      action: "review",
      ...adminExact(thirdReleased),
    })
  ).allocations.find((entry) => entry.id === third.id)!;

  expect(thirdResult.phase).toBe("approved");
  expect(thirdResult.hold?.message).toContain("budget is full");
});

it.runIf(process.platform !== "win32")(
  "uses allocatedBytes for sparse files when enforcing the quarantine budget",
  async () => {
    const f = await fixture();
    const budget = 64 * 1024;
    const logical = 1024 * 1024;
    await f.configure({
      mode: "owner-approved",
      automaticExpiry: true,
      quarantineBudgetBytes: budget,
      budgetScope: "machine",
    });

    const sparse = await f.allocate("keep-until-released", OWNER, "sparse");
    const filePath = path.join(sparse.path, "disk.img");
    const handle = await fs.open(filePath, "w");

    try {
      await handle.truncate(logical);
    } finally {
      await handle.close();
    }

    const stats = await fs.lstat(filePath, { bigint: true });

    if (stats.blocks * 512n >= BigInt(budget)) return;

    const released = await f.release(sparse);
    expect(released.snapshot?.logicalBytes).toBe(logical);
    expect(released.snapshot?.allocatedBytes).toBeDefined();
    expect(released.snapshot!.allocatedBytes!).toBeLessThan(logical);
    expect(released.snapshot!.allocatedBytes!).toBeLessThanOrEqual(budget);

    const result = (
      await f.service.request({ action: "review", ...adminExact(released) })
    ).allocations[0]!;

    expect(result.phase).toBe("quarantined");
    expect(result.hold).toBeNull();
  },
);

it("allows admin override purge for quarantined legacy allocations with live edited outputs while holding missing keepers", async () => {
  const f = await fixture();
  const dir = path.join(f.directory, "data", "managed-cleanup", "allocations");

  const makeQuarantinedLegacy = async (label: string, content: string) => {
    const allocated = await f.allocate("keep-until-released", OWNER, label);
    const keeper = path.join(f.directory, `${label}-output.txt`);
    await fs.writeFile(path.join(allocated.path, "scratch.tmp"), label);
    await fs.writeFile(keeper, content);

    const released = await f.release(allocated, [
      { path: keeper, reason: "Final output", removalCondition: "Retired" },
    ]);

    const quarantined = (
      await f.service.request({ action: "review", ...adminExact(released) })
    ).allocations[0]!;

    expect(quarantined.phase).toBe("quarantined");
    const manifestPath = path.join(dir, `${allocated.id}.json`);
    const raw = JSON.parse(await fs.readFile(manifestPath, "utf8"));
    delete raw.outputVerification;
    raw.hold = {
      code: "keeper-changed",
      message: "An output changed or lacks a content receipt.",
      at: 1000,
    };
    await fs.writeFile(manifestPath, JSON.stringify(raw));
    f.restart();

    return { allocated, keeper, item: await f.inspect(quarantined) };
  };

  const live = await makeQuarantinedLegacy("svc-legacy-live", "before");
  await fs.writeFile(live.keeper, "after-edit");

  const purged = await f.service.request({
    action: "purge",
    ...adminExact(live.item),
    override: true,
  });

  expect(purged.allocations[0]?.phase).toBe("removed");
  expect(await fs.readFile(live.keeper, "utf8")).toBe("after-edit");

  const missing = await makeQuarantinedLegacy("svc-legacy-missing", "gone");
  await fs.unlink(missing.keeper);

  const held = await f.service.request({
    action: "purge",
    ...adminExact(missing.item),
    override: true,
  });

  expect(held.allocations[0]?.phase).toBe("quarantined");
  expect(held.allocations[0]?.hold?.code).toBe("keeper-missing");
});

it("lets admin override finish a partial-purge allocation through managedTransition without calling managedReview", async () => {
  let interrupt = true;

  const f = await fixture({
    fault: (stage) => {
      if (interrupt && stage === "after-unlink") {
        interrupt = false;
        throw new Error("Fixture interruption mid-purge.");
      }
    },
  });

  const allocated = await f.allocate("keep-until-released", OWNER, "partial");
  await fs.writeFile(path.join(allocated.path, "a.tmp"), "A");
  await fs.writeFile(path.join(allocated.path, "b.tmp"), "B");

  const released = await f.release(allocated);

  const quarantined = (
    await f.service.request({ action: "review", ...adminExact(released) })
  ).allocations[0]!;

  expect(quarantined.phase).toBe("quarantined");

  const partial = (
    await f.service.request({
      action: "purge",
      ...adminExact(quarantined),
      override: true,
    })
  ).allocations[0]!;

  expect(partial.phase).toBe("purge-intent");
  f.calls.length = 0;

  const finished = (
    await f.service.request({
      action: "purge",
      ...adminExact(partial),
      override: true,
    })
  ).allocations[0]!;

  expect(finished.phase).toBe("removed");
  expect(f.calls).not.toContain("managedReview");
  expect(f.calls).toContain("managedTransition");
});

it("passes five-minute RPC timeouts for large-tree inspection and review calls", async () => {
  const f = await fixture();
  await f.configure({
    mode: "review",
    automaticExpiry: false,
    quarantineBudgetBytes: 10 * 1024 ** 3,
    budgetScope: "shared",
  });
  const allocated = await f.allocate("keep-until-released", OWNER, "timeouts");
  const released = await f.release(allocated);
  f.callTimeouts.length = 0;

  await f.service.request({
    action: "inspect",
    hostId: HOST,
    id: released.id,
  });

  expect(
    f.callTimeouts.filter((entry) => entry.method === "managedInspect"),
  ).toEqual([{ method: "managedInspect", timeoutMs: 5 * 60_000 }]);

  f.callTimeouts.length = 0;
  await f.service.request({ action: "review", ...adminExact(released) });

  expect(
    f.callTimeouts.filter((entry) => entry.method === "managedReview"),
  ).toEqual([{ method: "managedReview", timeoutMs: 5 * 60_000 }]);
});

describe("managed tree recovery", () => {
  const entryCount = largeTreeRoot ? 137_508 : 130;

  it(
    `captures a pending owner end once across duplicate retries and holds changed files at expiry (${entryCount} entries)`,
    largeTreeRoot ? { timeout: 5 * 60_000 } : {},
    async () => {
      const f = await fixture({ scratchRoot: largeTreeRoot });
      await f.configure({
        mode: "review",
        automaticExpiry: true,
        quarantineBudgetBytes: 1024 ** 3,
      });
      const allocation = await f.allocate("disposable-when-owner-ends");
      await fs.writeFile(path.join(allocation.path, "output"), "original");

      for (let offset = 2; offset < entryCount; offset += 128) {
        const dir = path.join(allocation.path, String(offset));
        await fs.mkdir(dir);
        await Promise.all(
          Array.from(
            { length: Math.min(127, entryCount - offset - 1) },
            (_, i) => fs.writeFile(path.join(dir, String(i)), ""),
          ),
        );
      }

      const archived = { ...f.threads.get(OWNER)!, archivedAt: 1000 };
      f.threads.set(OWNER, archived);
      f.failOwnerEnd("before");

      const interrupted = await f.service.lifecycle(
        "thread.archived",
        archived,
      );

      expect(interrupted.failures[0]?.message).toContain("during owner-ended");
      f.failOwnerEnd(null);
      f.restart();

      const opened = vi.spyOn(fs, "opendir");

      const [retry, duplicate] = await Promise.all([
        f.service.reconcile(),
        f.service.reconcile(),
      ]);

      expect(retry.failures).toEqual([]);
      expect(duplicate.failures).toEqual([]);
      const proposed = retry.allocations[0]!;
      expect(proposed).toMatchObject({
        phase: "proposed",
        grant: { kind: "owner-ended" },
        snapshot: { entryCount },
      });
      expect(duplicate.allocations[0]?.revision).toBe(proposed.revision);
      expect(
        opened.mock.calls.filter(([dir]) => dir === allocation.path),
      ).toHaveLength(1);
      opened.mockRestore();

      const reviewed = await f.service.request({
        action: "review",
        ...adminExact(proposed),
      });

      const sealed = reviewed.allocations[0]!;
      expect(sealed.phase).toBe("quarantined");
      const output = path.join(sealed.path, "output");
      await fs.writeFile(output, "changed after review");
      f.setClock(1000 + MANAGED_HOLDING_MS);
      const expiry = await f.service.reconcile();
      expect(expiry.allocations[0]).toMatchObject({
        phase: "quarantined",
        hold: { code: "snapshot-changed" },
        removedLogicalBytes: 0,
      });
      expect(await fs.readFile(output, "utf8")).toBe("changed after review");
    },
  );
});
