import { it, expect } from "vitest";
import { fixture, permitted, fact } from "./bot-memory-fixture.js";
import { saveSettings } from "./bot-memory-turn.js";
import { reflectionOwner } from "./bot-reflection.js";

it("requires owner policy and current sources before staging a reversible split", () => {
  const f = fixture();
  const { db, store } = f.library;

  try {
    f.save(fact("build", "one\ntwo"));

    const owner = reflectionOwner(store, {
      owner: () => ({
        access: f.access,
        assignmentRevision: 1,
        membershipGeneration: 0,
        project: "Web",
        name: "Reviewer",
        allowed: permitted,
      }),
    });

    const scope = {
      ...f.access.scope,
      ownerId: "me",
      profileId: "reviewer",
      assignmentRevision: 1,
      roleRevision: 1,
      audienceId: "me",
      audienceEpoch: 0,
    };

    expect(() => owner.read(scope, null)).toThrow();
    saveSettings(db, f.access, permitted, 0, permitted);
    expect(() =>
      owner.read({ ...scope, assignmentRevision: 2 }, null),
    ).toThrow();
    expect(() => owner.read({ ...scope, audienceEpoch: 1 }, null)).toThrow();
    expect(() => owner.read({ ...scope, generation: 2 }, null)).toThrow();
    const { policy, groups } = owner.read(scope, null)!;

    const { id, version, deletionGeneration, value, sources } =
      groups[0]!.facts[0]!;

    const split = {
      applyId: "first",
      operation: "split" as const,
      members: [{ id, version, deletionGeneration, before: value }],
      after: ["one", "two"],
      reason: "Keep each command separate",
      citations: sources,
    };

    const stage = (ok = true) => owner.stage(scope, policy, [split], () => ok);
    expect(() => stage(false)).toThrow();
    expect(() =>
      owner.stage(
        scope,
        policy,
        [{ ...split, after: ["three", "four"] }],
        () => true,
      ),
    ).toThrow();
    expect(stage()).toBe("staged");
    expect(db.prepare("SELECT status FROM bot_candidates").all()).toEqual([
      { status: "pending" },
    ]);
    expect(owner.read(scope, null)?.groups).toEqual(groups);
    f.revoked.add("build");
    expect(() => stage()).toThrow();
    f.revoked.clear();
    saveSettings(db, f.access, permitted, 1, {
      ...permitted,
      reflection: false,
    });
    expect(() => stage()).toThrow();
    expect(() => owner.read(scope, null)).toThrow();
  } finally {
    db.close();
  }
});

it("reconciles independent proposals by apply ID through restart, rejection and undo", () => {
  const f = fixture();
  const { db, store } = f.library;

  try {
    for (const name of ["web", "api", "docs"]) f.save(fact(name, "one\ntwo"));
    saveSettings(db, f.access, permitted, 0, permitted);

    const owner = reflectionOwner(store, {
      owner: () => ({
        access: f.access,
        assignmentRevision: 1,
        membershipGeneration: 0,
        project: "Web",
        name: "Reviewer",
        allowed: permitted,
      }),
    });

    const scope = {
      ...f.access.scope,
      ownerId: "me",
      profileId: "reviewer",
      assignmentRevision: 1,
      roleRevision: 1,
      audienceId: "me",
      audienceEpoch: 0,
    };

    const { policy, groups } = owner.read(scope, null)!;

    const proposals = groups.map(({ facts }) => {
      const { id, version, deletionGeneration, value, sources } = facts[0]!;

      return {
        applyId: sources[0]!.object,
        operation: "split" as const,
        members: [{ id, version, deletionGeneration, before: value }],
        after: ["one", "two"],
        reason: "Keep each command separate",
        citations: sources,
      };
    });

    const stage = () => owner.stage(scope, policy, proposals, () => true);
    expect(stage()).toBe("staged");
    expect(stage()).toBe("staged");
    expect(
      store
        .list(f.access)
        .pending.map((p) => p.id)
        .sort(),
    ).toEqual(["api", "docs", "web"]);

    const accept = {
      kind: "decide" as const,
      candidateId: "web",
      accept: true,
    };

    expect(() => f.commit({ ...accept, edited: ["only one"] })).toThrow();
    expect(() =>
      f.commit({ ...accept, accept: false, edited: ["one", "two"] }),
    ).toThrow();
    const digest = store.preview(f.access, accept).digest;
    const original = store.confirm(f.access, "web-key", accept, digest);
    const reopened = fixture(db.serialize());

    try {
      const current = reopened.library.store;
      expect(
        current.confirm(reopened.access, "web-key", accept, digest),
      ).toEqual(original);
      expect(() => reopened.commit(accept)).toThrow();
      reopened.commit({
        ...accept,
        candidateId: "api",
        edited: ["first", "second"],
      });
      reopened.commit({ ...accept, candidateId: "docs", accept: false });
      reopened.commit({ kind: "revert", changeId: original.changeId });
      const data = current.list(reopened.access);
      expect(
        data.items.map((o) => [o.fact.subject, o.fact.value]).sort(),
      ).toEqual([
        ["api", "first"],
        ["api", "second"],
        ["docs", "one\ntwo"],
        ["web", "one\ntwo"],
      ]);
      expect(data.pending).toEqual([]);
      expect(data.rejected).toEqual([]);
      expect(
        current.history(reopened.access).rejected.map((p) => p.id),
      ).toEqual(["docs"]);
    } finally {
      reopened.library.db.close();
    }
  } finally {
    db.close();
  }
});

it("keeps declined tags private to their proposal and requires an exact verified correction", () => {
  const f = fixture();
  const { db, store } = f.library;

  try {
    f.save(fact("build", "obsolete"));
    saveSettings(db, f.access, permitted, 0, permitted);
    f.access.verifiedValue = (e) => (e.object === "build" ? "verified" : null);

    const owner = reflectionOwner(store, {
      owner: () => ({
        access: f.access,
        assignmentRevision: 1,
        membershipGeneration: 0,
        project: "Web",
        name: "Reviewer",
        allowed: permitted,
      }),
    });

    const scope = {
      ...f.access.scope,
      ownerId: "me",
      profileId: "reviewer",
      assignmentRevision: 1,
      roleRevision: 1,
      audienceId: "me",
      audienceEpoch: 0,
    };

    const { policy, groups } = owner.read(scope, null)!;

    const { id, version, deletionGeneration, value, sources } =
      groups[0]!.facts[0]!;

    expect(sources).toMatchObject([{ value: "verified" }]);

    const stale = {
      operation: "stale" as const,
      applyId: "tag",
      members: [{ id, version, deletionGeneration, before: value }],
      after: [value],
      reason: "Check if this is current",
      citations: sources.map(({ issuer, object, revision }) => ({
        issuer,
        object,
        revision,
      })),
    };

    expect(owner.stage(scope, policy, [stale], () => true)).toBe("staged");
    f.commit({ kind: "decide", candidateId: "tag", accept: false });
    expect(store.list(f.access).items.map((v) => v.fact.value)).toEqual([
      "obsolete",
    ]);
    expect(owner.stage(scope, policy, [stale], () => true)).toBe("suppressed");

    const replace = (value: string) =>
      owner.stage(
        scope,
        policy,
        [
          {
            ...stale,
            operation: "correct",
            applyId: "correction",
            after: [value],
          },
        ],
        () => true,
      );

    expect(() => replace("invented")).toThrow();
    expect(replace("verified")).toBe("staged");
    f.commit({ kind: "decide", candidateId: "correction", accept: true });
    expect(store.list(f.access).items.map((v) => v.fact.value)).toEqual([
      "verified",
    ]);
  } finally {
    db.close();
  }
});
