import Database from "better-sqlite3";
import { createMigratedConnection } from "@omnyo/db/test-helpers";
import {
  workInvestigationFence,
  investigationAdmission,
  investigationHomeDelivery,
  investigationCallbackMigration,
  runInvestigation,
  type InvestigationWorker,
} from "../../src/services/threads/pr-investigation-runtime.js";
import { afterEach, describe, expect, it } from "vitest";
import {
  createInvestigationOwner,
  investigationMigration,
  type InvestigationPorts,
} from "../../src/services/threads/pr-investigation.js";
import {
  type Investigation,
  type LaunchCommand,
  type LiveEvidence,
  type Submission,
} from "../../src/services/threads/pr-investigation-contract.js";
import { createInvestigationReceipts } from "../../src/services/threads/pr-investigation-receipts.js";

const head = "a".repeat(40);

const digest = "f".repeat(64);

const check = {
  stream: "web",
  provider: "actions" as const,
  id: 8,
  runId: 7,
  name: "test",
  attempt: 2,
  revision: digest,
  conclusion: "failure" as const,
  pending: false as const,
  url: "https://github.com/acme/web/actions/runs/7/job/8",
};

const target = { repositoryId: 1, repo: "acme/web", prNumber: 34, head };

const decision = {
  experimental_caller: { kind: "client" as const },
  experimental_callerUser: { userId: "owner", role: "owner" as const },
  experimental_humanActionContext: {
    ownerInteractive: true as const,
    ownerAdminInteractive: false,
    sessionId: "session",
    ownerKey: "workspace",
    expiresAt: Number.MAX_SAFE_INTEGER,
  },
  callerSurface: "app" as const,
  experimental_signal: new AbortController().signal,
};

function request(work = false): Investigation {
  const checkout = {
    path: "/checkout",
    identity: "dir",
    head,
    placementId: "p",
  };

  return {
    ...target,
    ownerId: "owner",
    workspaceId: "workspace",
    projectId: "project",
    connection: "app",
    reference: work
      ? { kind: "work", taskId: "task", generation: 1, attemptId: "work" }
      : {
          kind: "private",
          assignmentId: "a",
          generation: 1,
          requestId: "private",
        },
    assignmentId: "a",
    generation: 1,
    audience: "owner",
    grantRevision: 1,
    watchId: "watch",
    epoch: 1,
    grantId: "grant",
    assignmentRevision: 2,
    authorityRevision: "r1",
    destination: work
      ? { kind: "home", id: "private-home" }
      : { kind: "detail", id: "detail" },
    checks: [check],
    slices: [
      { kind: "log", revision: digest, id: "log-8", checkRevision: digest },
    ],
    confinement: work
      ? {
          kind: "approved-edit",
          checkout,
          files: ["fixture.json"],
          tests: [["test"]],
          retain: "patch",
        }
      : { kind: "read-only", checkout: null, tests: [] },
    hostId: "host",
    hostIdentity: "device",
    provider: "codex",
    model: "model",
    limits: { starts: 1, wallMs: 20000, reads: 4 },
    decisionId: work ? "review2" : "review",
  };
}

const report = {
  kind: "report" as const,
  observed: "File missing",
  likelyCause: "Missing setup",
  uncertainty: "Only the log is available",
  next: "Check setup",
  classification: "ci-configuration" as const,
  reproduction: { kind: "skipped" as const, reason: "Requires writable setup" },
};

const patch = {
  kind: "patch" as const,
  files: ["fixture.json"],
  diffDigest: digest,
  tree: "b".repeat(40),
  retained: "patch",
  tests: [{ argv: ["test"], outcome: "passed" as const, tree: "b".repeat(40) }],
};

const open: Database.Database[] = [];

afterEach(() => {
  for (const db of open.splice(0)) if (db.open) db.close();
});

function sqlite(bytes?: Buffer) {
  const db = new Database(bytes ?? ":memory:");
  open.push(db);

  return db;
}

function fixture() {
  let core = createMigratedConnection().$client;
  open.push(core);
  let privateDb = sqlite();
  let workDb = sqlite();
  privateDb.exec(investigationMigration("automations"));
  workDb.exec(investigationMigration("tasks"));
  const charges: Submission[] = [];
  let homes = sqlite();
  homes.exec(investigationCallbackMigration);
  const delivered: string[] = [];
  const claimed: LaunchCommand[] = [];
  let token: string | null = null;
  let issued = false;

  const live: LiveEvidence = {
    ...target,
    ownerId: "owner",
    workspaceId: "workspace",
    checks: [check],
    authorityRevision: "r1",
    hostIdentity: "device",
    active: true,
    assignmentRevision: 2,
    generation: 1,
    grantRevision: 1,
    workGeneration: 1,
    placement: { path: "/checkout", identity: "dir", head, placementId: "p" },
    canRead: true,
    destination: true,
    confined: true,
    withinLimits: true,
  };

  const receipts = () => createInvestigationReceipts(core);

  const ports: InvestigationPorts = {
    inspect: async () => structuredClone(live),
    approved: async () => true,
    async launch(command) {
      claimed.push(command);

      if (command.action === "reserve") {
        if (token) return { kind: "busy" };
        token = "unique";

        return { kind: "reserved", token };
      }

      if (!token || token !== command.token) throw new Error("Wrong owner");

      if (command.action === "issue") {
        if (issued) return { kind: "consumed" };
        issued = true;

        return { kind: "issued" };
      }

      if (command.action === "settle") {
        token = null;
        issued = false;
      }

      return { kind: "recorded" };
    },
    async submit(submission, recheck) {
      return admission().submit(submission, recheck);
    },
    async lookup(submission) {
      return admission().lookup(submission);
    },
    async deliverHome(input) {
      return investigationHomeDelivery(
        homes,
        () => live.destination,
        (event) => {
          delivered.push(event.deliveryId);

          return true;
        },
      )(input);
    },
  };

  function admission() {
    return investigationAdmission(core, {
      async submit(input, verify, bind) {
        await verify();
        core.transaction(() =>
          bind(charges.length === 0 ? "worker" : "worker-" + charges.length),
        )();
        charges.push(input);
      },
      verifiedNonstart: async () => false,
    });
  }

  function owner(work = false) {
    return createInvestigationOwner(
      work ? "tasks" : "automations",
      work ? workDb : privateDb,
      ports,
    );
  }

  function reopen(db: Database.Database) {
    const bytes = db.serialize();
    db.close();

    return sqlite(bytes);
  }

  return {
    owner,
    ports,
    live,
    receipts,
    charges,
    delivered,
    claimed,
    restart() {
      core = reopen(core);
      homes = reopen(homes);
      privateDb = reopen(privateDb);
      workDb = reopen(workDb);
    },
  };
}

function barrier() {
  let release!: () => void;

  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });

  return { promise, resolve: release };
}

describe("private pull request investigation", () => {
  it("never substitutes a rule for a Work decision or a different private destination", async () => {
    const f = fixture();

    for (const work of [true, false]) {
      const input = request(work);
      input.audience = "private";

      if (!work) input.destination = { kind: "detail", id: "other" };
      expect(await f.owner(work).startRule(input, () => true)).toMatchObject({
        kind: "held",
      });
    }

    expect(f.claimed).toEqual([]);
    expect(f.charges).toEqual([]);
  });
  it.each([false, true])(
    "binds dispatch and results to the initiating workspace (work=%s)",
    async (work) => {
      const f = fixture();
      const input = request(work);

      const other = {
        ...decision,
        experimental_humanActionContext: {
          ...decision.experimental_humanActionContext,
          ownerKey: "another-workspace",
        },
      };

      const authorized = {
        ...decision,
        experimental_humanActionContext: {
          ...decision.experimental_humanActionContext,
          sessionId: "reconnected",
        },
      };

      const owner = f.owner(work);
      await expect(owner.start(other, input)).rejects.toThrow(/owner app/);
      expect(f.claimed).toEqual([]);
      await owner.start(authorized, input);
      expect(f.charges).toHaveLength(1);
      f.restart();
      await expect(
        f.owner(work).inspect(other, input.reference),
      ).rejects.toThrow(/owner app/);
      expect(f.charges).toHaveLength(1);
    },
  );

  it.each([true, false])(
    "only the winning owner starts and recovers after lost acceptance (work=%s)",
    async (work) => {
      const f = fixture();
      const winner = request(work);
      const loser = request(!work);
      const submit = f.ports.submit;
      const reserved = barrier();
      const resume = barrier();
      f.ports.submit = async (input, checkLive) => {
        reserved.resolve();
        await resume.promise;
        await submit(input, checkLive);
        f.receipts().finish(input, "worker", "settled", {
          outcome: "completed",
          result: work ? patch : report,
        });
        throw new Error("lost acceptance");
      };

      const pending = f.owner(work).start(decision, winner);
      await reserved.promise;
      expect(await f.owner(!work).start(decision, loser)).toEqual({
        kind: "busy",
      });
      await f.owner(work).start(decision, winner);
      expect(f.charges).toHaveLength(0);
      resume.resolve();
      await expect(pending).rejects.toThrow("lost acceptance");

      for (let i = 0; i < 2; i++) {
        f.restart();
        expect(await f.owner(work).reconcile(winner.reference)).toMatchObject({
          kind: "delivered",
          result: work ? patch : report,
          historical: false,
        });
      }

      expect(f.charges).toHaveLength(1);
      expect(f.charges[0]?.intent).toEqual(winner);
      expect(f.delivered.length).toBe(work ? 1 : 0);
      expect(f.claimed.filter((c) => c.action === "settle")).toHaveLength(1);
      expect(await f.owner(!work).reconcile(loser.reference)).toEqual({
        kind: "busy",
      });
    },
  );
});

describe("review and recovery boundaries", () => {
  it.each([false, true])(
    "settles the original claim without disclosing stale content after lost acceptance (work=%s)",
    async (work) => {
      const f = fixture();
      const input = request(work);
      const submit = f.ports.submit;
      f.ports.submit = async (submission, verify) => {
        await submit(submission, verify);
        throw new Error("lost acceptance");
      };

      await expect(f.owner(work).start(decision, input)).rejects.toThrow(
        "lost acceptance",
      );
      f.receipts().finish(f.charges[0]!, "worker", "terminal", {
        outcome: "completed",
        result: work ? patch : report,
      });

      if (work) f.live.workGeneration = 2;
      else f.live.canRead = false;
      f.ports.beforeDelivery = async () => {
        throw new Error("must not read or deliver a restricted result");
      };

      f.restart();
      expect(
        await f.owner(work).inspect(decision, input.reference),
      ).toMatchObject({ kind: "held" });
      expect(f.claimed.map((c) => c.action)).toEqual([
        "reserve",
        "issue",
        "attach",
        "settle",
      ]);
      expect(f.owner(work).read(input.reference).state.phase).toBe(
        "delivering",
      );
      f.restart();
      expect(await f.owner(work).recoverReceipts()).toEqual({ held: 0 });
      expect(f.charges).toHaveLength(1);
      expect(f.delivered).toEqual([]);
      expect(f.claimed.filter((c) => c.action === "settle")).toHaveLength(1);
    },
  );

  it.each([false, true])(
    "recovers only evidenced attempts without an active reader on restart (work=%s)",
    async (work) => {
      const f = fixture();
      const input = request(work);
      const submit = f.ports.submit;
      f.ports.submit = async (submission, verify) => {
        await submit(submission, verify);
        throw new Error("lost acceptance");
      };

      await expect(f.owner(work).start(decision, input)).rejects.toThrow(
        "lost acceptance",
      );
      f.ports.inspect = async () => {
        throw new Error("no active reader");
      };

      f.restart();
      const lookup = f.ports.lookup;
      f.ports.lookup = async () => null;
      expect(await f.owner(work).recoverReceipts()).toEqual({ held: 1 });
      expect(f.claimed.map((c) => c.action)).toEqual(["reserve", "issue"]);
      f.ports.lookup = lookup;
      expect(await f.owner(work).recoverReceipts()).toEqual({ held: 0 });
      expect(f.claimed.map((c) => c.action)).toEqual([
        "reserve",
        "issue",
        "attach",
      ]);
      f.receipts().finish(f.charges[0]!, "worker", "terminal", {
        outcome: "completed",
        result: work ? patch : report,
      });
      f.restart();
      expect(await f.owner(work).recoverReceipts()).toEqual({ held: 0 });
      expect(f.claimed.map((c) => c.action)).toEqual([
        "reserve",
        "issue",
        "attach",
        "settle",
      ]);
      expect(f.charges).toHaveLength(1);
      expect(f.delivered).toEqual([]);
    },
  );

  it("only releases a lost nonstart after the issuer confirms the original token", async () => {
    const f = fixture();
    const input = request();
    const launch = f.ports.launch;
    f.ports.submit = async () => "verified-nonstart";
    f.ports.launch = async (command) => {
      if (command.action === "settle") throw new Error("owner disconnected");

      return launch(command);
    };

    await expect(f.owner().start(decision, input)).rejects.toThrow(
      "owner disconnected",
    );
    f.restart();
    expect(await f.owner().recoverReceipts()).toEqual({ held: 1 });
    expect(f.owner().read(input.reference).state.phase).toBe("nonstart");
    f.ports.launch = launch;
    f.live.canRead = false;
    expect(await f.owner().recoverReceipts()).toEqual({ held: 0 });
    expect(f.owner().read(input.reference).state.phase).toBe("declined");
    expect(f.charges).toEqual([]);
    expect(f.delivered).toEqual([]);
  });

  it.each(["in_progress", "success", "failure"])(
    "rejects a selected rerun at dispatch (%s)",
    async (conclusion) => {
      const f = fixture();
      const submit = f.ports.submit;
      f.ports.submit = async (input, verify) => {
        f.live.checks = [
          {
            ...check,
            attempt: 3,
            conclusion,
            pending: conclusion === "in_progress",
          },
        ];
        await submit(input, verify);
      };

      await expect(f.owner().start(decision, request())).rejects.toThrow(
        "no longer approved",
      );
      expect(f.charges).toHaveLength(0);
      expect(f.claimed.some((c) => c.action === "settle")).toBe(false);
    },
  );

  it("releases a revoked reservation before submission but never converts a Work attempt", async () => {
    const f = fixture();
    const launch = f.ports.launch;
    f.ports.launch = async (command) => {
      const result = await launch(command);

      if (command.action === "reserve") f.live.workGeneration = null;

      return result;
    };

    await expect(
      f.owner(true).start(decision, request(true)),
    ).resolves.toMatchObject({ kind: "held" });
    await expect(f.owner().start(decision, request(true))).rejects.toThrow(
      "owner",
    );
    expect(f.claimed.map((c) => c.action)).toEqual(["reserve", "settle"]);
    expect(f.charges).toHaveLength(0);
    expect(await f.owner().start(decision, request())).toEqual({
      kind: "running",
    });
  });

  it("refuses machine sessions, revoked decisions, changed assignments and unavailable confinement", async () => {
    const f = fixture();
    const run = () => f.owner().start(decision, request());
    await expect(
      f
        .owner()
        .start(
          { ...decision, experimental_humanActionContext: null },
          request(),
        ),
    ).rejects.toThrow("owner");

    for (const change of [
      { active: false },
      { generation: 2 },
      { confined: false },
      { workspaceId: "another-workspace" },
      { ownerId: "another-user" },
      { hostIdentity: "replacement" },
      { withinLimits: false },
      { grantRevision: 2 },
      { destination: false },
      { canRead: false },
    ]) {
      const saved = structuredClone(f.live);
      Object.assign(f.live, change);
      expect(await run()).toMatchObject({ kind: "held" });
      Object.assign(f.live, saved);
    }

    f.ports.approved = async () => false;
    expect(await run()).toMatchObject({ kind: "held" });
    expect(f.claimed).toEqual([]);
  });

  it("keeps a detached command and a lost reply held through restart and late failure", async () => {
    const f = fixture();
    f.live.checks.push({ ...check, stream: "unrelated", pending: true });
    const input = request();
    await f.owner().start(decision, input);
    const sub = f.charges[0]!;
    f.receipts().registerEffect(sub, "worker", "build");
    f.restart();
    const answer = { outcome: "completed" as const, result: report };
    expect(() => f.receipts().finish(sub, "worker", "done", answer)).toThrow(
      "settlement",
    );
    expect(await f.owner().reconcile(input.reference)).toEqual({
      kind: "running",
    });
    expect(f.claimed.map((c) => c.action)).toEqual([
      "reserve",
      "issue",
      "attach",
    ]);
    expect(() =>
      f.receipts().settleEffect(sub, "other", "build", "failed"),
    ).toThrow("Unmatched");
    f.receipts().settleEffect(sub, "worker", "build", "failed");
    f.receipts().settleEffect(sub, "worker", "build", "failed");
    expect(() => f.receipts().finish(sub, "worker", "done", answer)).toThrow(
      "settlement",
    );
    f.receipts().finish(sub, "worker", "done", {
      outcome: "failed",
      result: null,
    });
    f.restart();
    expect(await f.owner().reconcile(input.reference)).toMatchObject({
      outcome: "failed",
      result: null,
    });
    expect(f.charges).toHaveLength(1);
  });

  it("keeps old results historical and refuses a fix for the old head", async () => {
    const f = fixture();
    const i = request();
    await f.owner().start(decision, i);
    const sub = f.charges[0]!;

    const falseProof = {
      ...report,
      reproduction: { kind: "reproduced" as const, command: patch.tests[0]! },
    };

    expect(() =>
      f.receipts().finish(sub, "worker", "done", {
        outcome: "completed",
        result: falseProof,
      }),
    ).toThrow("reproduction");
    f.receipts().finish(sub, "worker", "done", {
      outcome: "completed",
      result: report,
    });
    f.live.head = "e".repeat(40);
    expect(await f.owner().reconcile(i.reference)).toMatchObject({
      historical: true,
      head,
      result: report,
    });
    expect(await f.owner(true).start(decision, request(true))).toMatchObject({
      kind: "held",
    });
    f.live.canRead = false;
    expect(await f.owner().reconcile(i.reference)).not.toHaveProperty("result");
  });

  it("keeps a cancelled patch private and rejects unreviewed output, stale trees and obsolete delivery", async () => {
    const f = fixture();
    const i = request(true);
    await f.owner(true).start(decision, i);
    const sub = f.charges[0]!;

    for (const result of [
      { ...patch, files: ["another"] },
      { ...patch, tree: head },
    ]) {
      expect(() =>
        f
          .receipts()
          .finish(sub, "worker", "done", { outcome: "completed", result }),
      ).toThrow("patch");
    }

    f.receipts().finish(sub, "worker", "done", {
      outcome: "stopped",
      result: patch,
    });
    f.live.workGeneration = 2;
    expect(await f.owner(true).reconcile(i.reference)).not.toHaveProperty(
      "result",
    );
    expect(f.delivered.length).toBe(0);
  });

  it("binds the GitHub callback to the persisted intent and authenticated plugin", async () => {
    const f = fixture();
    const owner = f.owner();
    const reserve = f.ports.launch;

    const caller = {
      experimental_caller: {
        kind: "plugin" as const,
        pluginId: "workspace-github",
      },
    };

    f.ports.launch = async (command) => {
      await expect(
        owner.resolveGithubLaunchIntent(command, decision),
      ).rejects.toThrow("Workspace GitHub");
      const resolved = await owner.resolveGithubLaunchIntent(command, caller);
      expect(resolved).toMatchObject({
        head,
        mode: "diagnose",
        destination: "detail",
        watchId: "watch",
        epoch: 1,
        revisions: [digest],
        evidence: {
          kind: command.action === "attach" ? "accepted" : "eligible",
        },
      });

      return reserve(command);
    };

    await owner.start(decision, request());
    await expect(
      owner.start(decision, { ...request(), model: "different" }),
    ).rejects.toThrow("changed");
    await expect(
      owner.verifyDispatch({ ...f.charges[0]!, token: "loser" }),
    ).rejects.toThrow("approved");
  });
});

it.each(["revoked", "superseded"])(
  "rechecks the private result after a delayed home acknowledgment (%s)",
  async (change) => {
    const f = fixture();
    const intent = request(true);
    await f.owner(true).start(decision, intent);
    f.receipts().finish(f.charges[0]!, "worker", "done", {
      outcome: "completed",
      result: patch,
    });
    const recorded = barrier();
    const resume = barrier();
    const deliver = f.ports.deliverHome;
    f.ports.deliverHome = async (input) => {
      const acknowledgment = await deliver(input);
      recorded.resolve();
      await resume.promise;

      return acknowledgment;
    };

    const pending = f.owner(true).inspect(decision, intent.reference);
    await recorded.promise;

    if (change === "revoked") f.live.workGeneration = 2;
    else f.live.head = "c".repeat(40);
    resume.resolve();

    const result = await pending;

    if (change === "revoked") {
      expect(result.kind).toBe("held");
      expect(result).not.toHaveProperty("result");
    } else {
      expect(result).toMatchObject({
        kind: "delivered",
        historical: true,
        head,
      });
    }

    f.restart();
    f.live.workGeneration = 1;
    expect(
      await f.owner(true).inspect(decision, intent.reference),
    ).toMatchObject({
      kind: "delivered",
      result: patch,
      historical: change === "superseded",
    });
    expect(f.charges).toHaveLength(1);
    expect(f.delivered).toHaveLength(1);
  },
);

it("recovers a lost home acknowledgment without waking twice", async () => {
  const f = fixture();
  const i = request(true);
  await f.owner(true).start(decision, i);
  f.receipts().finish(f.charges[0]!, "worker", "done", {
    outcome: "completed",
    result: patch,
  });
  const deliver = f.ports.deliverHome;
  f.ports.deliverHome = async (input) => {
    await deliver(input);
    throw new Error("lost callback");
  };

  await expect(f.owner(true).reconcile(i.reference)).rejects.toThrow(
    "lost callback",
  );
  f.restart();
  f.ports.deliverHome = deliver;
  await expect(
    f.owner(true).inspect(decision, i.reference),
  ).resolves.toMatchObject({ kind: "delivered" });
  expect(f.delivered).toHaveLength(1);
  await expect(
    f.owner(true).inspect({ ...decision, callerSurface: "agent" }, i.reference),
  ).rejects.toThrow("owner");
});

it("supplies only selected logs and rejects model claims of unverified reproduction or broader edits", async () => {
  const f = fixture();
  const i = request();
  const owner = f.owner();
  await owner.start(decision, i);
  const responses: string[] = [];
  let applied = 0;
  let answer = JSON.stringify(report);

  const worker: InvestigationWorker = {
    verifyDispatch: owner.verifyDispatch,
    issueWorker: (input) => f.receipts().issueWorker(input, "worker"),
    read: async (_input, selected) => ({
      ...selected,
      head,
      text: "Missing file in job 8",
    }),
    async respond(input) {
      responses.push(input.text);

      return answer;
    },
    async reproduce() {
      throw new Error("Unapproved command");
    },
    async applyAndRetain() {
      applied++;

      return { outcome: "completed", result: patch };
    },
  };

  const submission = f.charges[0]!;
  const invalid = fixture();
  await invalid.owner().start(decision, request());
  await expect(
    runInvestigation(invalid.charges[0]!, {
      ...worker,
      issueWorker: (input) => invalid.receipts().issueWorker(input, "worker"),
      verifyDispatch: invalid.owner().verifyDispatch,
    }),
  ).rejects.toThrow();
  const { observed, likelyCause, uncertainty, next, classification } = report;
  answer = JSON.stringify({
    observed,
    likelyCause,
    uncertainty,
    next,
    classification,
  });
  expect(await runInvestigation(submission, worker)).toMatchObject({
    result: { observed, reproduction: { kind: "skipped" } },
  });
  f.restart();
  await expect(
    runInvestigation(submission, {
      ...worker,
      verifyDispatch: f.owner().verifyDispatch,
    }),
  ).rejects.toThrow("already started");
  expect(responses).toHaveLength(2);
  expect(responses[0]).toContain("Missing file in job 8");
  expect(responses[0]).not.toContain("private-home");
  const work = fixture();
  const workOwner = work.owner(true);
  await workOwner.start(decision, request(true));
  const edit = work.charges[0]!;
  worker.verifyDispatch = workOwner.verifyDispatch;
  answer = JSON.stringify({ changes: [{ file: "other", content: "changed" }] });
  const invalidEdit = fixture();
  await invalidEdit.owner(true).start(decision, request(true));
  await expect(
    runInvestigation(invalidEdit.charges[0]!, {
      ...worker,
      issueWorker: (input) =>
        invalidEdit.receipts().issueWorker(input, "worker"),
      verifyDispatch: invalidEdit.owner(true).verifyDispatch,
    }),
  ).rejects.toThrow("scope");
  worker.issueWorker = (input) => work.receipts().issueWorker(input, "worker");
  expect(applied).toBe(0);
  answer = JSON.stringify({
    changes: [{ file: "fixture.json", content: "{}" }],
  });
  expect(await runInvestigation(edit, worker)).toMatchObject({ result: patch });
  expect(applied).toBe(1);
});

it("requires a fresh decision for a changed head and keeps the old detail", async () => {
  const f = fixture();
  const old = request();
  await f.owner().start(decision, old);
  f.receipts().finish(f.charges[0]!, "worker", "old", {
    outcome: "completed",
    result: report,
  });
  await f.owner().reconcile(old.reference);
  const updated = request();
  updated.reference = {
    kind: "private",
    generation: 1,
    assignmentId: "a",
    requestId: "later",
  };
  updated.head = f.live.head = "c".repeat(40);
  updated.checks = [{ ...check, attempt: 3, revision: "d".repeat(64) }];
  updated.slices = [
    { ...updated.slices[0]!, checkRevision: updated.checks[0]!.revision },
  ];
  f.live.checks = updated.checks;
  f.ports.approved = async (intent) =>
    intent.decisionId === "fresh" && intent.grantId === "new grant";
  expect(await f.owner().start(decision, updated)).toMatchObject({
    kind: "held",
  });
  expect(f.charges).toHaveLength(1);
  updated.grantId = "new grant";
  updated.decisionId = "fresh";
  expect(await f.owner().start(decision, updated)).toEqual({ kind: "running" });
  expect(f.charges).toHaveLength(2);
  f.receipts().finish(f.charges[1]!, "worker-1", "next", {
    outcome: "completed",
    result: report,
  });
  f.restart();
  expect(await f.owner().inspect(decision, updated.reference)).toMatchObject({
    head: updated.head,
    historical: false,
    checks: updated.checks,
  });
  expect(await f.owner().inspect(decision, old.reference)).toMatchObject({
    head: old.head,
    historical: true,
    checks: old.checks,
  });
});

it("binds a Work attempt to the private worker and waits for its own settlement", async () => {
  const f = fixture();
  const intent = request(true);
  await f.owner(true).start(decision, intent);
  const input = f.charges[0]!;
  const calls: string[] = [];

  const fence = workInvestigationFence(input, "worker", "profile", {
    bindPrivateAttempt(binding, details) {
      expect(binding).toEqual({
        taskId: "task",
        generation: 1,
        attemptId: "work",
        threadId: "worker",
      });
      expect(details).toEqual({
        intent: input.intentDigest,
        submission: input.operationId,
        destination: "private-home",
        profileId: "profile",
      });
      calls.push("bound");
    },
    assertAttempt(binding) {
      if (binding.generation !== f.live.workGeneration)
        throw new Error("Fenced");
      calls.push("current");
    },
    settlePrivateAttempt() {
      calls.push("settled");
    },
  });

  fence.bind();
  fence.beforeEffect();
  expect(() => fence.settle(f.receipts())).toThrow("settlement");
  f.receipts().finish(input, "worker", "done", {
    outcome: "completed",
    result: patch,
  });
  fence.settle(f.receipts());
  f.live.workGeneration = 2;
  expect(() => fence.beforeEffect()).toThrow("Fenced");
  expect(calls).toEqual(["bound", "current", "settled"]);
});
