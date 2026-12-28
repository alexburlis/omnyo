import type { PluginApi } from "@omnyo/plugin-sdk";
import {
  createFakePluginHost,
  makeThreadResponse,
} from "@omnyo/plugin-sdk/testing";
import { expect, it, vi } from "vitest";
import { makeSystemConfig } from "../../../../apps/app/src/test/fixtures/system-config.js";
import plugin from "../server.js";
import { hostContract } from "./host-contract.js";
import { INITIAL_SCAN_DELAY_MS } from "./server.js";

type ListInput = Parameters<PluginApi["sdk"]["threads"]["list"]>[0];

for (const supportsFilter of [true, false]) {
  it(`retains exact worktree references with a ${supportsFilter ? "current" : "legacy"} host`, async () => {
    const hostId = "host_fixture";

    const row = (
      id: string,
      path: string,
      archivedAt: number | null = null,
    ) => ({
      ...makeThreadResponse({ id, archivedAt }),
      environmentHostId: hostId,
      environmentPath: path,
      environmentBranchName: `branch-${id}`,
    });

    const active = [
      row("thr_released", "/worktrees/released"),
      row("thr_released_shared", "/worktrees/shared"),
      row("thr_owner", "/worktrees/shared"),
      row("thr_pending", "/worktrees/pending"),
    ];

    const archived = [
      { ...row("thr_pinned", "/worktrees/pinned", 1), pinnedAt: 1 },
      { ...row("thr_shelved", "/worktrees/shelved", 1), shelvedAt: 1 },
      row("thr_archived", "/worktrees/archived", 1),
    ];

    const inputs: ListInput[] = [];
    let targets: string[] = [];

    const { api, harness } = createFakePluginHost({
      pluginId: "omnyo--storage-retention",
      experimental_hostEntry: true,
      sdk: {
        system: {
          config: async () => makeSystemConfig({ primaryHostId: hostId }),
        },
        projects: { list: async () => [] },
        environments: { list: async () => [] },
        threads: {
          list: async (input) => {
            inputs.push(input);

            if (input?.archived) return archived;

            return supportsFilter && input?.experimental_workspaceLeaseOnly
              ? active.filter((thread) => !thread.id.startsWith("thr_released"))
              : active;
          },
        },
      },
      experimental_callHostRpc: (call) => {
        if (call.method !== "inventory")
          throw new Error("Unexpected host request");
        targets =
          hostContract.inventory.input.parse(call.input).metadata.chatTargets ??
          [];

        return { entries: [], issues: [], scannedAt: "2026-12-07T00:00:00Z" };
      },
    });

    plugin(api);

    try {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

      try {
        const initialScan = harness.behavior.runService("initial-scan").done;

        await vi.advanceTimersByTimeAsync(INITIAL_SCAN_DELAY_MS);
        await initialScan;
      } finally {
        vi.useRealTimers();
      }

      expect(inputs).toHaveLength(2);
      expect(inputs.find((input) => input?.archived === false)).toMatchObject({
        includeHidden: true,
        experimental_workspaceLeaseOnly: true,
      });
      expect(inputs.find((input) => input?.archived === true)).toMatchObject({
        includeHidden: true,
        experimental_workspaceLeaseOnly: false,
      });

      for (const id of [
        "thr_owner",
        "thr_pending",
        "thr_pinned",
        "thr_shelved",
      ]) {
        expect(targets).toContain(id);
        expect(targets).toContain(`branch-${id}`);
      }

      expect(targets).toContain("/worktrees/shared");
      expect(targets).not.toContain("thr_archived");
      expect(targets).not.toContain("/worktrees/archived");

      if (supportsFilter) {
        expect(targets).not.toContain("thr_released");
        expect(targets).not.toContain("thr_released_shared");
        expect(targets).not.toContain("branch-thr_released");
        expect(targets).not.toContain("/worktrees/released");
      } else {
        expect(targets).toContain("thr_released");
        expect(targets).toContain("/worktrees/released");
      }
    } finally {
      await harness.lifecycle.dispose();
    }
  });
}
