import { expect, it } from "vitest";
import { fixture, owner, initial, watch } from "../testing/watch.js";
import { WatchHold } from "../bot-checks.js";

it("persists one private finding, deduplicates reads and invalidates only the selected check across reruns", async () => {
  const f = fixture();
  const first = await f.row(watch);
  const { watchId, epoch } = first;
  const refresh = { kind: "refresh", watchId } as const;
  const [a, b] = [...first.evidence!.checks].sort((x, y) => x.name.localeCompare(y.name));
  const verify = (key: string) => f.service.verifyAttempts("owner", watchId, initial, epoch, [key]);
  await Promise.all([f.row(refresh), f.row(refresh)]);
  expect(f.requests).toHaveLength(2);
  f.restart();
  expect((await f.row()).evidence).toEqual(first.evidence);
  expect(f.db.prepare("SELECT count(*) FROM bot_pr_findings").pluck().get()).toBe(1);
  expect(f.db.pragma("foreign_key_check")).toEqual([]);
  await expect(verify(a!.revision)).resolves.toMatchObject({ head: initial });
  f.state.attempt = 2;
  f.state.conclusion = null;
  f.state.now += 12000;
  await expect(verify(a!.revision)).rejects.toThrow(WatchHold);
  await expect(verify(b!.revision)).resolves.toBeTruthy();
  const pending = await f.row();
  expect(pending.evidence?.checks).toContainEqual(b);
  expect(pending.evidence?.checks).toContainEqual(
    expect.objectContaining({ name: "A", attempt: 2, conclusion: "queued", failure: false }),
  );
  f.state.conclusion = "success";
  expect((await f.row(refresh)).evidence?.checks.find((c) => c.name === "A")?.failure).toBe(false);
  f.state.conclusion = "failure";
  f.state.attempt = 3;
  const failed = (await f.row(refresh)).evidence!.checks.find((c) => c.name === "A")!;
  expect(failed.failure).toBe(true);
  expect(failed.revision).not.toBe(a!.revision);
  await expect(verify(a!.revision)).rejects.toThrow(WatchHold);
  expect(f.calls.every((p) => /^(pulls\/84|actions\/runs|commits\/)/.test(p))).toBe(true);
  expect(f.notify.mock.calls.every(([user]) => user === "owner")).toBe(true);
  f.db.close();
});

it("keeps a dismissed draft dated through an incomplete refresh, then requires head review", async () => {
  const f = fixture();
  f.state.draft = true;
  const { watchId, epoch, evidence, completeAt } = await f.row(watch);
  const refresh = { kind: "refresh", watchId } as const;
  const key = evidence!.checks.find((c) => c.name === "A")!.revision;
  await expect(f.service.verifyAttempts("owner", watchId, initial, epoch, [key])).rejects.toThrow();
  await f.run({ kind: "dismiss", watchId, epoch, head: initial, revision: key });
  f.restart();
  expect((await f.row()).evidence?.checks.find((c) => c.name === "B")?.dismissed).toBe(false);
  f.state.partial = true;
  f.state.now += 6000;
  const partial = await f.row(refresh);
  expect(partial).toMatchObject({
    completeAt,
    attemptedAt: f.state.now,
    hold: expect.stringMatching(/incomplete/),
  });
  expect(partial.evidence?.checks.find((c) => c.revision === key)?.dismissed).toBe(true);
  f.state.partial = false;
  f.state.draft = false;
  f.state.attempt = 2;
  const ready = await f.row(refresh);
  expect(ready.reviewRequired).toBe(true);
  expect(ready.evidence?.checks.find((c) => c.name === "A")).toMatchObject({
    dismissed: false,
    attempt: 2,
  });
  f.state.head = "b".repeat(40);
  const next = await f.row(refresh);
  expect(next.evidence?.history.some((c) => c.head === initial)).toBe(true);
  await expect(
    f.row({ kind: "review", watchId, epoch: ready.epoch, head: initial }),
  ).rejects.toThrow();
  await f.row({ kind: "review", watchId, epoch: next.epoch, head: f.state.head });
  const attempt = next.evidence!.checks[0]!.revision;
  await expect(
    f.service.verifyAttempts("owner", watchId, f.state.head, next.epoch, [attempt]),
  ).resolves.toBeTruthy();
  await f.row({ kind: "stop", watchId });
  f.restart();
  const reads = f.calls.length;
  await f.service.sync(owner.experimental_signal);
  await expect(
    f.service.verifyAttempts("owner", watchId, f.state.head, next.epoch, [attempt]),
  ).rejects.toThrow();
  expect(f.calls).toHaveLength(reads);
  expect(await f.row()).toMatchObject({ state: "stopped", evidence: { head: f.state.head } });
  f.db.close();
});

it.each(["closed", "merged"] as const)(
  "ends a %s watch and needs a new review on reopen",
  async (state) => {
    const f = fixture();
    const { watchId } = await f.row(watch);
    f.state.closed = true;
    f.state.merged = state === "merged";
    await f.service.sync(owner.experimental_signal);
    expect((await f.row()).state).toBe(state);
    f.state.closed = false;
    f.state.merged = false;
    await expect(f.row({ kind: "refresh", watchId })).rejects.toThrow();
    expect((await f.row(watch)).watchId).not.toBe(watchId);
    f.db.close();
  },
);

it("recovers a lost receipt without a repeated read, persists backoff, and fences revoked delivery", async () => {
  const f = fixture();
  f.state.lose = true;
  const { watchId, hold } = await f.row(watch);
  expect(hold).toBeTruthy();
  const reads = f.calls.length;
  f.restart();
  f.state.lose = false;
  f.state.now += 12000;
  const refresh = { kind: "refresh", watchId } as const;
  await expect(
    f.service.verifyAttempts("owner", watchId, initial, 1, ["unreviewed"]),
  ).rejects.toThrow(/recovered/);
  expect(await f.row()).toMatchObject({ hold: null, completeAt: f.state.now - 12000 });
  expect(f.calls.length).toBe(reads);
  f.state.rate = true;
  expect((await f.row(refresh)).retryAt).toBe(f.state.now + 5000);
  f.restart();
  const prior = f.calls.length;
  await f.row(refresh);
  expect(f.calls).toHaveLength(prior);
  f.state.rate = false;
  f.state.now += 6000;
  await f.row(refresh);
  expect(f.calls.length).toBeGreaterThan(prior);
  f.state.revoked = true;
  expect((await f.row()).evidence).toBeNull();
  await f.row({ kind: "stop", watchId });
  f.db.close();
});

it("rejects unverified and non-owner callers, a binding without a grant and revocation during a read", async () => {
  const f = fixture();
  await expect(f.run(watch, { ...owner, callerSurface: "agent" })).rejects.toThrow();
  await expect(f.run(watch, { ...owner, experimental_humanActionContext: null })).rejects.toThrow();
  await expect(
    f.run(watch, { ...owner, experimental_callerUser: { userId: "other", role: "owner" } }),
  ).rejects.toThrow();
  await expect(f.run({ ...watch, projectId: "other" })).rejects.toThrow();
  await expect(f.run({ ...watch, grantRevision: 2 })).rejects.toThrow();
  expect(f.calls).toEqual([]);
  f.get.mockImplementationOnce(async () => {
    f.state.revoked = true;
    throw new Error("Revoked");
  });
  expect((await f.row(watch)).evidence).toBeNull();
  expect(f.calls).toEqual([]);
  f.db.close();
});

function barrier() {
  let resolve!: () => void;

  const promise = new Promise<void>((done) => {
    resolve = done;
  });

  return { promise, resolve };
}

it("fences an in-flight reply when the owner stops observation", async () => {
  const f = fixture();
  const first = await f.row(watch);
  const started = barrier();
  const release = barrier();
  f.get.mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;

    return f.get("pulls/84");
  });
  f.state.head = "c".repeat(40);
  const pending = f.row({ kind: "refresh", watchId: first.watchId });
  await started.promise;
  await f.row({ kind: "stop", watchId: first.watchId });
  release.resolve();
  const result = await pending;
  expect(result).toMatchObject({ state: "stopped", evidence: { head: initial } });
  expect(f.requests).toHaveLength(2);
  expect(await f.service.adapter.reconcile(f.requests[1]!)).toBe("cancelled");
  f.db.close();
});

it("rejects older jobs when the pull request returns to an earlier head", async () => {
  const f = fixture();
  f.state.attempt = 2;
  f.state.conclusion = "success";
  const { watchId } = await f.row(watch);
  const refresh = { kind: "refresh", watchId } as const;
  f.state.now++;
  f.state.head = "b".repeat(40);
  await f.row(refresh);
  f.restart();
  f.state.now++;
  f.state.head = initial;
  f.state.attempt = 1;
  f.state.conclusion = "failure";
  const delayed = await f.row(refresh);
  expect(delayed.hold).toBeTruthy();
  expect(f.service.reviewEvidence("owner", watchId)?.attempts).toEqual([]);
  f.db.close();
});
