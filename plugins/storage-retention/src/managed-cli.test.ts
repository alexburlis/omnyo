import {
  cliCommand,
  defineCli,
  PLUGIN_CLI_OUTPUT_MAX_BYTES,
} from "@omnyo/plugin-sdk";
import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import { expect, it } from "vitest";
import { managedCliCommands } from "./managed-cli.js";
import { defaultManagedPolicy, type ManagedState } from "./managed-contract.js";
import type { ManagedService } from "./managed-service.js";

function fixture() {
  const host = createFakePluginHost({ pluginId: "storage-retention" });

  const state: ManagedState = {
    policy: defaultManagedPolicy,
    allocations: [],
    failures: [],
    preview: null,
  };

  const requests: unknown[] = [];

  const service: ManagedService = {
    state: async () => state,
    request: async (input) => {
      requests.push(input);

      return state;
    },
    owner: async () => {
      throw new Error("The CLI cannot call native owner operations.");
    },
    lifecycle: async () => state,
    reconcile: async () => state,
  };

  host.api.cli.register(
    defineCli({
      name: "storage",
      summary: "Storage",
      root: cliCommand({
        summary: "Help",
        run: ({ help }) => ({ exitCode: 0, stdout: help }),
      }),
      commands: managedCliCommands(service),
    }),
  );

  return { host, requests, state };
}

it("uses account administrative exact references while ignoring forwarded CLI thread identity for owner decisions", async () => {
  const f = fixture();
  const id = "d5d7fc72-16ef-40e3-89ae-283750283837";
  const snapshot = "a".repeat(64);

  const args = [
    "managed",
    "review",
    "--machine",
    "host_test",
    "--id",
    id,
    "--revision",
    "4",
    "--snapshot-digest",
    snapshot,
  ];

  try {
    expect((await f.host.harness.runCli(args)).exitCode).toBe(1);
    expect(f.requests).toEqual([]);
    expect(
      (
        await f.host.harness.runCli([...args, "--yes"], {
          threadId: "thr_spoofed",
        })
      ).exitCode,
    ).toBe(0);
    expect(f.requests).toEqual([
      {
        action: "review",
        hostId: "host_test",
        id,
        revision: 4,
        snapshotDigest: snapshot,
      },
    ]);
    expect(
      (await f.host.harness.runCli(["managed", "release", "--yes"])).exitCode,
    ).toBe(1);
    expect(
      (await f.host.harness.runCli(["managed", "allocate", "--yes"])).exitCode,
    ).toBe(1);
    expect(
      (await f.host.harness.runCli(["managed", "list", "--id", id])).exitCode,
    ).toBe(1);
    expect(f.requests).toHaveLength(1);
  } finally {
    await f.host.harness.dispose();
  }
});

it("requires explicit confirmation and an exact digest for namespace reanchoring", async () => {
  const f = fixture();

  try {
    expect(
      (
        await f.host.harness.runCli([
          "managed",
          "namespace-preview",
          "--machine",
          "host_test",
        ])
      ).exitCode,
    ).toBe(0);
    expect(
      (
        await f.host.harness.runCli([
          "managed",
          "namespace-reanchor",
          "--machine",
          "host_test",
          "--preview-digest",
          "a".repeat(64),
        ])
      ).exitCode,
    ).toBe(1);
    expect(
      (
        await f.host.harness.runCli([
          "managed",
          "namespace-reanchor",
          "--machine",
          "host_test",
          "--preview-digest",
          "a".repeat(64),
          "--yes",
        ])
      ).exitCode,
    ).toBe(0);
    expect(f.requests).toEqual([
      { action: "namespace-preview", hostId: "host_test" },
      {
        action: "namespace-reanchor",
        hostId: "host_test",
        previewDigest: "a".repeat(64),
      },
    ]);
  } finally {
    await f.host.harness.dispose();
  }
});

it("requires policy preview compare-and-set and accepts only exact bounded purge batches", async () => {
  const f = fixture();
  const preview = "b".repeat(64);

  try {
    expect(
      (
        await f.host.harness.runCli([
          "managed-policy",
          "--automatic-expiry",
          "true",
          "--budget-scope",
          "machine",
        ])
      ).exitCode,
    ).toBe(0);
    expect(f.requests[0]).toEqual({
      action: "policy-preview",
      policy: {
        budgetScope: "machine",
        mode: "review",
        automaticExpiry: true,
        quarantineBudgetBytes: defaultManagedPolicy.quarantineBudgetBytes,
      },
    });
    expect(
      (
        await f.host.harness.runCli([
          "managed-policy",
          "--automatic-expiry",
          "true",
          "--save",
          "--yes",
        ])
      ).exitCode,
    ).toBe(1);
    expect(
      (
        await f.host.harness.runCli([
          "managed-policy",
          "--automatic-expiry",
          "true",
          "--save",
          "--yes",
          "--expected-revision",
          "0",
          "--preview-digest",
          preview,
        ])
      ).exitCode,
    ).toBe(0);
    expect(f.requests[1]).toMatchObject({
      action: "configure",
      expectedRevision: 0,
      previewDigest: preview,
    });

    const items = [
      {
        hostId: "host_test",
        id: "d5d7fc72-16ef-40e3-89ae-283750283837",
        revision: 4,
        snapshotDigest: "a".repeat(64),
      },
    ];

    expect(
      (
        await f.host.harness.runCli([
          "managed",
          "purge-batch",
          "--items",
          JSON.stringify(items),
          "--preview-digest",
          preview,
          "--yes",
        ])
      ).exitCode,
    ).toBe(0);
    expect(f.requests[2]).toEqual({
      action: "purge-batch",
      items,
      previewDigest: preview,
    });
    expect(
      (
        await f.host.harness.runCli([
          "managed",
          "purge-batch",
          "--items",
          "[]",
          "--preview-digest",
          preview,
          "--yes",
        ])
      ).exitCode,
    ).toBe(1);
    expect(
      (await f.host.harness.runCli(["managed-policy", "--yes"])).exitCode,
    ).toBe(1);
    expect(
      (
        await f.host.harness.runCli([
          "managed",
          "purge-preview",
          "--items",
          "not-json",
        ])
      ).exitCode,
    ).toBe(1);
  } finally {
    await f.host.harness.dispose();
  }
});

it("keeps every inventory row when indentation exceeds the CLI byte limit", async () => {
  const { host, state } = fixture();

  try {
    state.failures = Array.from({ length: 1000 }, (_, i) => ({
      hostId: "host_" + i,
      message: "é".repeat(500),
    }));
    expect(Buffer.byteLength(JSON.stringify(state, null, 2))).toBeGreaterThan(
      PLUGIN_CLI_OUTPUT_MAX_BYTES,
    );

    const result = await host.harness.runCli(["managed", "list"]);
    expect(result.exitCode).toBe(0);
    const stdout = result.stdout ?? "";
    expect(Buffer.byteLength(stdout)).toBeLessThanOrEqual(
      PLUGIN_CLI_OUTPUT_MAX_BYTES,
    );
    expect(JSON.parse(stdout)).toEqual(state);
  } finally {
    await host.harness.dispose();
  }
});

it("pages oversized UTF-8 inventories without losing any rows or repeating a policy request", async () => {
  const { host, state, requests } = fixture();

  try {
    state.failures = [{ hostId: "host_other", message: "offline" }];
    state.preview = {
      digest: "a".repeat(64),
      affectedCount: 698,
      eligibleCount: 0,
      quarantinedCount: 0,
    };
    state.allocations = Array.from({ length: 698 }, (_, i) => ({
      id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
      hostId: "host_test",
      ownerThreadId: "thr_test",
      projectId: null,
      purpose: "é".repeat(900),
      disposition: "disposable-when-owner-ends",
      storage: null,
      closeout: null,
      createdAt: i,
      revision: 1,
      phase: "allocated",
      path: "/scratch",
      originalPath: "/scratch",
      snapshot: null,
      grant: null,
      reviewedAt: null,
      quarantinedAt: null,
      purgeEligibleAt: null,
      hold: null,
      consumers: [],
      removedLogicalBytes: 0,
      reason: null,
    }));
    const expected = [...state.allocations];
    expect(Buffer.byteLength(JSON.stringify(state))).toBeGreaterThan(
      PLUGIN_CLI_OUTPUT_MAX_BYTES,
    );

    const read = async (args: string[]) => {
      const { exitCode, stdout } = await host.harness.runCli(args);
      expect(exitCode).toBe(0);
      expect(Buffer.byteLength(stdout)).toBeLessThanOrEqual(
        PLUGIN_CLI_OUTPUT_MAX_BYTES,
      );
      const result = JSON.parse(stdout);
      expect(result.policy).toEqual(state.policy);
      expect(result.preview).toEqual(state.preview);
      expect(result.failures).toEqual(state.failures);
      expect(result.page.total).toBe(expected.length);

      return result;
    };

    const first = await read(["managed-policy", "--automatic-expiry", "true"]);
    expect(first.page.offset).toBe(0);
    expect(first.page.nextCursor).toBeTruthy();
    expect(first.allocations.length).toBeGreaterThan(0);
    const rows = [...first.allocations];
    state.allocations.reverse();
    let cursor = first.page.nextCursor;
    expect((await read(["managed", "list"])).page.nextCursor).toBe(cursor);
    state.preview = null;

    while (cursor !== null) {
      const next = await read(["managed", "list", "--cursor", cursor]);
      expect(next.page.offset).toBe(rows.length);
      expect(next.allocations.length).toBeGreaterThan(0);
      rows.push(...next.allocations);
      expect(rows.length).toBeLessThanOrEqual(expected.length);
      cursor = next.page.nextCursor;
    }

    expect(rows).toEqual(expected);

    for (const request of requests.slice(1))
      expect(request).toEqual({ action: "list" });

    state.allocations[0]!.revision++;

    const stale = await host.harness.runCli([
      "managed",
      "list",
      "--cursor",
      first.page.nextCursor,
    ]);

    expect(stale.exitCode).toBe(1);
    expect(stale.stderr).toContain("cursor");
    expect(
      (await host.harness.runCli(["managed", "list", "--cursor", "bad"]))
        .exitCode,
    ).toBe(1);
    expect(
      (
        await host.harness.runCli([
          "managed",
          "inspect",
          "--cursor",
          first.page.nextCursor,
        ])
      ).exitCode,
    ).toBe(1);
  } finally {
    await host.harness.dispose();
  }
});
