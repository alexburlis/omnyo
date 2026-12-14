import { expect, it } from "vitest";
import { fixture, grant, initial, watch, owner } from "../testing/watch.js";
import { WatchHold } from "../bot-checks.js";
import { watchAccess, type WatchDirectory } from "../bot-watch.js";

it("returns only canonical, independently verifiable failures to a protected owner", async () => {
  const f = fixture();
  const { watchId, epoch, evidence } = await f.row(watch);

  const changedOwner = {
    ...owner,
    experimental_humanActionContext: {
      ...owner.experimental_humanActionContext!,
      ownerKey: "other",
    },
  };

  await expect(f.run(watch, changedOwner)).rejects.toThrow(WatchHold);
  expect((await f.run({ kind: "status" }, changedOwner)).watches).toEqual([]);
  const a = evidence!.checks.find((c) => c.name === "A")!;
  const b = evidence!.checks.find((c) => c.name === "B")!;

  const verify = (revisions: string[]) =>
    f.service.verifyAttempts("owner", watchId, initial, epoch, revisions);

  const selected = await verify([a.revision]);
  expect(selected).toMatchObject({
    target: { repo: "acme/web", repositoryId: 37, number: 84 },
    scope: grant.scope,
    grantId: grant.grantId,
    grantRevision: grant.grantRevision,
    connectionRevision: grant.connectionRevision,
    epoch,
    head: initial,
    node: "node",
    watchId,
  });
  expect(selected.checks).toEqual([
    {
      provider: "actions",
      name: "A",
      stream: expect.stringMatching(/^[a-f0-9]{64}$/),
      attempt: 1,
      runId: 14,
      id: 1,
      pending: false,
      conclusion: "failure",
      url: a.url,
      revision: a.revision,
    },
  ]);
  f.restart();
  expect(await verify([a.revision])).toEqual(selected);
  const reads = f.requests.length;
  await expect(verify([])).rejects.toThrow(WatchHold);
  await expect(verify([a.revision, a.revision])).rejects.toThrow(WatchHold);
  await expect(verify(Array.from({ length: 101 }, (_, index) => String(index)))).rejects.toThrow(
    WatchHold,
  );
  expect(f.requests).toHaveLength(reads);
  expect(f.service.reviewEvidence("guest", watchId)).toBeNull();
  expect(f.service.reviewEvidence("owner", "missing")).toBeNull();
  await f.row({ kind: "dismiss", watchId, epoch, head: initial, revision: a.revision });
  await expect(verify([a.revision, b.revision])).rejects.toThrow(WatchHold);
  expect((await verify([b.revision])).checks.map((c) => c.name)).toEqual(["B"]);
  f.state.revoked = true;
  expect(f.service.reviewEvidence("owner", watchId)).toBeNull();
  await expect(verify([b.revision])).rejects.toThrow(WatchHold);
  f.db.close();
});

it("refuses a renamed attempt even when its stored revision still matches", async () => {
  const f = fixture();
  const { watchId, epoch, evidence } = await f.row(watch);
  const key = evidence!.checks[0]!.revision;
  f.db
    .prepare(
      "UPDATE bot_pr_check_attempts SET checkJson=json_set(checkJson,'$.name','unrelated') WHERE revision=?",
    )
    .run(key);
  f.restart();
  await expect(f.service.verifyAttempts("owner", watchId, initial, epoch, [key])).rejects.toThrow(
    WatchHold,
  );
  f.db.close();
});

it("requests a read from Automations by grant identity without supplying the issuer connection", async () => {
  const f = fixture();
  const requests: Parameters<WatchDirectory["read"]>[0][] = [];

  const directory: WatchDirectory = {
    register: () => {
      throw new Error("Cannot replace the adapter");
    },
    async read(request) {
      requests.push(request);

      return { state: "held" };
    },
  };

  expect(watchAccess(directory)).toBeUndefined();
  const access = watchAccess({ ...directory, githubWatch: f.access })!;
  const { scope, grantId, grantRevision, connectionRevision } = grant;
  const operationKey = "read-1";
  const request = { scope, grantId, grantRevision, operationKey };
  expect(access.current(grant)).toBe(true);
  await expect(access.read({ ...request, connectionRevision })).resolves.toEqual({ state: "held" });
  expect(requests).toEqual([request]);
  f.state.revoked = true;
  expect(access.current(grant)).toBe(false);
  f.db.close();
});
