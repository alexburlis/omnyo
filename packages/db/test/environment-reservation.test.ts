import { expect, it } from "vitest";
import {
  getEnvironment,
  getPreparingEnvironment,
  reserveEnvironment,
  updatePreparingEnvironment,
} from "../src/data/environments.js";
import { createDbTestFixture } from "./helpers/event-fixtures.js";

function fixture() {
  const { db, host, project, thread } = createDbTestFixture({
    status: "pending",
  });

  const input = {
    projectId: project.id,
    ownerThreadId: thread.id,
    hostId: host.id,
    status: "creating" as const,
    environmentProviderId: "temporary-copy",
    environmentProviderPluginId: "copy-plugin",
    attempt: 1,
  };

  const old = reserveEnvironment(db, input);

  const closed = {
    ...old,
    status: "destroyed" as const,
    teardownStatus: "removed" as const,
    teardownAttempt: 1,
  };

  const next = {
    ...input,
    attempt: 2,
    environmentProviderId: "project-checkout",
    environmentProviderPluginId: "checkout-plugin",
  };

  return { db, closed, next, input };
}

it("replaces a retired reservation atomically and fences old results", () => {
  const { db, closed, next } = fixture();

  try {
    expect(updatePreparingEnvironment(db, closed)).toBe(true);
    expect(() =>
      reserveEnvironment(db, { ...next, hostId: "missing-host" }),
    ).toThrow();
    expect(getPreparingEnvironment(db, next.ownerThreadId)?.id).toBe(closed.id);
    const fresh = reserveEnvironment(db, next);

    expect(fresh.id).not.toBe(closed.id);
    expect(getEnvironment(db, closed.id)).toMatchObject({
      ownerThreadId: null,
      environmentProviderPluginId: "copy-plugin",
    });
    expect(updatePreparingEnvironment(db, closed)).toBe(false);
    expect(getPreparingEnvironment(db, next.ownerThreadId)).toMatchObject({
      id: fresh.id,
      attempt: 2,
      teardownStatus: null,
    });
  } finally {
    db.$client.close();
  }
});

it("refuses ambiguous retirement, preserves same-provider identity and rejects plugin takeover", () => {
  const { db, closed, next, input } = fixture();

  try {
    for (const change of [
      { teardownMessage: "Files left on machine" },
      { claimPath: "/old" },
      { resource: { exists: true } },
      { retireAt: Date.now() },
      { environmentProviderPluginId: null },
    ]) {
      expect(updatePreparingEnvironment(db, { ...closed, ...change })).toBe(
        true,
      );
      expect(() => reserveEnvironment(db, next)).toThrow();
      expect(getPreparingEnvironment(db, input.ownerThreadId)?.id).toBe(
        closed.id,
      );
    }

    expect(updatePreparingEnvironment(db, closed)).toBe(true);
    expect(() =>
      reserveEnvironment(db, {
        ...input,
        attempt: 2,
        environmentProviderPluginId: "other",
      }),
    ).toThrow();
    expect(reserveEnvironment(db, { ...input, attempt: 2 }).id).toBe(closed.id);
    expect(updatePreparingEnvironment(db, closed)).toBe(false);
  } finally {
    db.$client.close();
  }
});
