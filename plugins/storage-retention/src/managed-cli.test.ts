import {
  cliCommand,
  defineCli,
  PLUGIN_CLI_OUTPUT_MAX_BYTES,
} from "@omnyo/plugin-sdk";
import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import { expect, it } from "vitest";
import { managedCliCommands } from "./managed-cli.js";
import {
  managedExact,
  revokedQuarantine,
  TEST_STORAGE,
} from "./managed-test-fixture.js";
import {
  defaultManagedPolicy,
  managedAdminRequestSchema,
  managedHostContract,
  type ManagedState,
} from "./managed-contract.js";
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
    hasKeeperInDirectory: async () => false,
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

const receiptOutput = {
  path: "/retained/report.txt",
  sourceRelativePath: "reports/report.txt",
  sha256: "b".repeat(64),
};

it("accepts only host-derived receipt mappings with a source and hash", () => {
  const allocation = revokedQuarantine();
  const exact = managedExact(allocation);
  const digest = "f".repeat(64);
  const preview = managedHostContract.managedReceiptPreview;
  const repair = managedHostContract.managedReceiptRepair;
  const result = { allocation, digest, outputs: [receiptOutput] };

  expect(preview.output.parse(result)).toEqual(result);

  for (const invalid of [
    { digest: "wrong" },
    { outputs: [] },
    { outputs: [{ ...receiptOutput, sha256: undefined }] },
    { outputs: [{ ...receiptOutput, sourceRelativePath: undefined }] },
    { outputs: [{ ...receiptOutput, sourceRelativePath: "../outside" }] },
    { outputs: [{ ...receiptOutput, path: "relative" }] },
  ])
    expect(preview.output.safeParse({ ...result, ...invalid }).success).toBe(
      false,
    );

  const client = { hostId: allocation.hostId, ...exact };

  for (const [schema, input] of [
    [preview.input, exact],
    [repair.input, { ...exact, previewDigest: digest }],
    [managedAdminRequestSchema, { action: "receipt-preview", ...client }],
    [
      managedAdminRequestSchema,
      { action: "receipt-repair", ...client, previewDigest: digest },
    ],
  ] as const) {
    expect(schema.parse(input)).toEqual(input);

    for (const extra of [{ override: true }, { outputs: [receiptOutput] }])
      expect(schema.safeParse({ ...input, ...extra }).success).toBe(false);
  }

  expect(repair.input.safeParse(exact).success).toBe(false);
});

it("previews receipt copies separately and confirms only an exact repair", async () => {
  const { host, requests, state } = fixture();
  const base = revokedQuarantine();

  const allocation = {
    ...base,
    path: base.originalPath,
    phase: "approved",
    grant: {
      kind: "native-release",
      at: 2,
      producer: { revision: 1, binding: "c".repeat(64) },
    },
    reviewedAt: 3,
    quarantinedAt: null,
    purgeEligibleAt: null,
    closeout: {
      outcome: "success",
      retainedOutputs: [
        {
          path: receiptOutput.path,
          reason: "Test report",
          removalCondition: "After review",
        },
      ],
    },
  } satisfies ManagedState["allocations"][number];

  const exact = { hostId: allocation.hostId, ...managedExact(allocation) };
  const digest = "f".repeat(64);

  const reference = [
    "--machine",
    exact.hostId,
    "--id",
    exact.id,
    "--revision",
    String(exact.revision),
    "--snapshot-digest",
    exact.snapshotDigest!,
  ];

  const preview = ["managed", "receipt-preview", ...reference];
  const repair = ["managed", "receipt-repair", ...reference];
  const confirmed = [...repair, "--preview-digest", digest, "--yes"];
  const outputs = [receiptOutput];

  try {
    for (const invalid of [
      preview.slice(0, -2),
      [...preview, "--override"],
      [...preview, "--yes"],
      [...preview, "--preview-digest", digest],
      [...repair, "--yes"],
      [...repair, "--preview-digest", digest],
      [...repair, "--preview-digest", "invalid", "--yes"],
      [...confirmed, "--override"],
      [...confirmed, "--items", JSON.stringify(outputs)],
    ])
      expect((await host.harness.runCli(invalid)).exitCode).toBe(1);
    expect(requests).toEqual([]);

    state.allocations = [allocation];
    state.preview = {
      digest,
      affectedCount: 1,
      eligibleCount: 0,
      quarantinedCount: 0,
      receiptOutputs: outputs,
    };
    const proposed = await host.harness.runCli(preview);
    expect(proposed.exitCode).toBe(0);
    expect(JSON.parse(proposed.stdout!)).toEqual({
      ...state,
      guidance: expect.stringContaining("--preview-digest"),
    });

    state.preview = null;
    state.allocations = [
      {
        ...allocation,
        revision: allocation.revision + 1,
        phase: "proposed",
        grant: { ...allocation.grant, recovery: true },
        reviewedAt: null,
        outputVerification: { version: 1, verifiedAt: 123, outputs },
      },
    ];
    const applied = await host.harness.runCli(confirmed);
    expect(applied.exitCode).toBe(0);
    expect(JSON.parse(applied.stdout!)).toEqual({
      ...state,
      guidance: expect.stringMatching(
        /separate review.*seven days in quarantine/,
      ),
    });
    expect(requests).toEqual([
      { action: "receipt-preview", ...exact },
      { action: "receipt-repair", ...exact, previewDigest: digest },
    ]);
  } finally {
    await host.harness.dispose();
  }
});

it("previews recorded copy evidence without renewing grants or applying overrides", async () => {
  const { host, requests, state } = fixture();

  const base: ManagedState["allocations"][number] = {
    ...revokedQuarantine(),
    storage: { ...TEST_STORAGE, expectedOutputs: ["/out", "/direct"] },
    outputVerification: {
      version: 1,
      verifiedAt: 123,
      outputs: [
        { path: "/out", sourceRelativePath: "out", sha256: "a".repeat(64) },
        { path: "/direct", sha256: "b".repeat(64) },
      ],
    },
  };

  state.allocations = [
    { ...base, id: "revoked" },
    {
      ...base,
      id: "missing",
      hold: { code: "quarantine-missing", message: "Missing", at: 123 },
    },
    {
      ...base,
      id: "kept",
      phase: "kept",
      revocation: { at: 11, reason: "keep" },
    },
    { ...base, id: "approved", grant: { kind: "native-release", at: 123 } },
  ];
  state.failures = [{ hostId: "host_test", message: "invalid-record" }];

  const args = [
    "managed",
    "recovery-preview",
    "--machine",
    "host_test",
    "--limit",
    "1",
  ];

  try {
    for (const flag of ["--override", "--yes"])
      expect((await host.harness.runCli([...args, flag])).exitCode).toBe(1);
    const first = await host.harness.runCli(args);
    expect(first.exitCode).toBe(0);
    expect(JSON.parse(first.stdout!)).toMatchObject({
      total: 2,
      nextOffset: 1,
      recordedLogicalBytes: 150,
      unmeasured: 1,
      failures: state.failures,
      allocations: [
        {
          id: "revoked",
          status: "revoked",
          previouslyMatchedCopies: 1,
          declaredOutputs: 2,
          lastVerifiedAt: 123,
        },
      ],
    });
    const last = await host.harness.runCli([...args, "--offset", "1"]);
    expect(JSON.parse(last.stdout!)).toMatchObject({
      nextOffset: null,
      allocations: [{ id: "missing", recordedLogicalBytes: null }],
    });
    expect(requests).toEqual(
      Array(2).fill({ action: "recovery-preview", hostId: "host_test" }),
    );
  } finally {
    await host.harness.dispose();
  }
});

it("keeps live investigations and previewed recovery approvals separate from removal", async () => {
  const { host, requests, state } = fixture();
  const digest = "f".repeat(64);

  const items = [
    {
      hostId: "host_test",
      id: "3151bd23-133d-41d4-b4bf-fd6618687750",
      revision: 6,
      snapshotDigest: "a".repeat(64),
    },
  ];

  const args = (action: string, extra: string[] = []) => [
    "managed",
    action,
    "--items",
    JSON.stringify(items),
    ...extra,
  ];

  try {
    for (const action of ["investigate", "recovery-review-preview"]) {
      for (const flag of ["--override", "--yes"])
        expect((await host.harness.runCli(args(action, [flag]))).exitCode).toBe(
          1,
        );
      expect((await host.harness.runCli(args(action))).exitCode).toBe(0);
    }

    const apply = "recovery-review-batch";
    const confirmation = ["--preview-digest", digest, "--yes"];

    for (const flags of [
      ["--yes"],
      ["--preview-digest", digest],
      [...confirmation, "--override"],
    ])
      expect((await host.harness.runCli(args(apply, flags))).exitCode).toBe(1);

    for (const [action, count] of [
      ["investigate", 11],
      ["recovery-review-preview", 51],
    ] as const) {
      const oversized = Array.from({ length: count }, (_, index) => ({
        ...items[0],
        id: `3151bd23-133d-41d4-b4bf-${String(index).padStart(12, "0")}`,
      }));

      expect(
        (
          await host.harness.runCli([
            "managed",
            action,
            "--items",
            JSON.stringify(oversized),
          ])
        ).exitCode,
      ).toBe(1);
    }

    state.allocations = [
      {
        ...revokedQuarantine(),
        grant: { kind: "native-release", recovery: true, at: 123 },
        reviewedAt: 555,
      },
    ];
    const result = await host.harness.runCli(args(apply, confirmation));
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout!).allocations[0].reviewedAt).toBe(555);
    expect(requests).toEqual([
      { action: "investigate", items },
      { action: "recovery-review-preview", items },
      { action: apply, items, previewDigest: digest },
    ]);
  } finally {
    await host.harness.dispose();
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

it("pages large managed inventories without hiding failures", async () => {
  const { host, state } = fixture();

  try {
    state.allocations = Array.from({ length: 800 }, (_, i) => ({
      id: String(i),
      purpose: "é".repeat(900),
    })) as ManagedState["allocations"];
    state.failures = [{ hostId: "host_offline", message: "offline" }];

    const cli = (args: string[]) =>
      host.harness.runCli(["managed", "list", ...args]);

    const first = await cli(["--limit", "50"]);
    expect(first.exitCode).toBe(0);
    expect(JSON.parse(first.stdout!)).toEqual({
      ...state,
      allocations: state.allocations.slice(0, 50),
      total: 800,
      nextOffset: 50,
    });

    const last = await cli(["--limit", "50", "--offset", "799"]);
    expect(JSON.parse(last.stdout!)).toEqual({
      ...state,
      allocations: state.allocations.slice(799),
      total: 800,
      nextOffset: null,
    });
    expect((await cli([])).stderr).toContain("--limit");
    expect((await cli(["--offset", "12"])).exitCode).toBe(1);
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
      id: String(i),
      purpose: "é".repeat(900),
    })) as ManagedState["allocations"];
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
      expect(result.total).toBe(expected.length);

      return result;
    };

    const first = await read(["managed-policy", "--automatic-expiry", "true"]);
    expect(first.nextOffset).toBe(50);
    const rows = [...first.allocations];
    let offset = first.nextOffset;
    state.preview = null;

    while (offset !== null) {
      const next = await read([
        "managed",
        "list",
        "--limit",
        "50",
        "--offset",
        String(offset),
      ]);

      expect(next.allocations.length).toBeGreaterThan(0);
      rows.push(...next.allocations);
      expect(rows.length).toBeLessThanOrEqual(expected.length);
      offset = next.nextOffset;
    }

    expect(rows).toEqual(expected);

    for (const request of requests.slice(1))
      expect(request).toEqual({ action: "list" });
  } finally {
    await host.harness.dispose();
  }
});
