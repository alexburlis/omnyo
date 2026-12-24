// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Toaster, toast } from "sonner";
import { loadPluginApp, renderSlot } from "@omnyo/plugin-sdk/testing/app";
import { makeHostResponse } from "@omnyo/plugin-sdk/testing";
import { TooltipProvider } from "@/components/ui/tooltip";
import { z } from "zod";
import { policySchema, storageRpc } from "./src/contract.js";
import { rpcContract as worktreesRpc } from "./src/worktrees/contract.js";
import type {
  GitRetention,
  GitRetentionUpdate,
  GitReview,
  SavedScan,
} from "./src/worktrees/contract.js";
import { makeSystemConfig } from "../../apps/app/src/test/fixtures/system-config.js";
import type { State } from "./src/contract.js";
import type { HostStorageListResponse } from "./src/storage-types.js";

const app = await loadPluginApp(() => import("./app"));

it("registers storage with the hard drive icon", () => {
  expect(app.navPanels.find((panel) => panel.id === "storage")?.icon).toBe(
    "HardDrive",
  );
});

afterEach(() => {
  cleanup();
  toast.dismiss();
  vi.restoreAllMocks();
});

const cleanupOff: GitRetention = {
  revision: 0,
  defaults: { branches: false, folders: false, protectedBranches: [] },
  projects: [],
};

it("reports pressure, growth and cache scope without granting cleanup", async () => {
  const { slot, hosts } = fixture();
  const page = within(slot.container);
  hosts[0].report!.insights = {
    lowSpace: true,
    minimumFreePercent: 3,
    changes: [
      {
        since: 1,
        freeDelta: -100,
        threadDelta: 200,
        projects: [{ id: "test", name: "Example", delta: 200 }],
        cacheGrowth: [],
      },
    ],
    caches: [{ name: "npm downloads", allocatedBytes: 1024, error: null }],
  };
  await act(async () => {
    await slot.emitRealtime("changed", null);
  });
  expect(
    await page.findByText(/Less than 3% of disk space was available/),
  ).toBeTruthy();
  expect(page.getByText(/Example · \+200 B/)).toBeTruthy();
  expect(page.getByText(/npm downloads · 1 KB allocated/)).toBeTruthy();
  fireEvent.click(
    page.getByRole("button", { name: "Rescan with developer caches" }),
  );
  await waitFor(() =>
    expect(slot.rpcCalls).toContainEqual({
      method: "scanHost",
      input: { hostId: "host_test", includeCaches: true },
    }),
  );
});

function fixture(
  subPath = "host_test",
  options: {
    primaryHostId?: string;
    snapshot?: SavedScan;
    gitRetention?: GitRetention;
    gitReview?: GitReview;
  } = {},
) {
  const getGitRetention = vi.fn(async () => options.gitRetention ?? cleanupOff);
  const getGitReview = vi.fn(async () => options.gitReview ?? null);

  const setGitRetention =
    vi.fn<(input: GitRetentionUpdate) => Promise<GitRetention>>();

  const worktreeState: z.infer<typeof worktreesRpc.savedScan.output> = {
    snapshot: options.snapshot ?? null,
    lastError: null,
    lastCleanup: null,
    scanning: false,
    startedAt: null,
    nextScanAt: new Date(Date.now() + 3600000).toISOString(),
  };

  const cleanSaved = vi.fn(
    async (_input: z.infer<typeof worktreesRpc.cleanSaved.input>) => {
      const result = {
        removed: (worktreeState.snapshot?.items ?? []).map((item) => ({
          ...item,
          freedBytes: item.estimatedBytes,
        })),
        skipped: [],
      };

      worktreeState.lastCleanup = {
        ...result,
        finishedAt: new Date().toISOString(),
      };

      return result;
    },
  );

  let state: State = {
    policy: {
      archiveAfterDays: null,
      deleteAfterDays: null,
      deleteStorageOnArchive: false,
      deleteDevDataOnCheckoutRemoval: false,
    },
    lastRun: null,
  };

  const hosts: HostStorageListResponse["hosts"] = [
    {
      hostId: "host_test",
      scan: { state: "idle" },
      largeFileCleanup: { state: "idle" },
      archivedFileCleanup: { state: "idle" },
      maintenance: { state: "idle" },
      maintenanceJobs: [],
      externalWorktreeRemovals: [],
      report: {
        hostId: "host_test",
        scannedAt: Date.now(),
        disk: null,
        activeThreadBytes: 0,
        archivedThreadBytes: 100,
        orphanBytes: 10,
        leftoverWorktreeBytes: 0,
        threadsWithStorageCount: 1,
        archivedThreadCount: 1,
        orphanCount: 1,
        hiddenThreads: {
          activeCount: 0,
          activeBytes: 0,
          archivedCount: 0,
          archivedBytes: 0,
        },
        archivedFiles: { threadCount: 1, bytes: 100 },
        archivedLargeFiles: { threadCount: 0, fileCount: 0, bytes: 0 },
        largestThreads: [],
        leftoverWorktrees: [],
        projectWorktrees: [],
        externalWorktrees: [],
        developerStorage: {
          path: "/fixture/dev",
          sizeBytes: 20,
          entries: [
            {
              name: "after",
              sizeBytes: 20,
              sourcePath: "/fixture/after",
              sourcePathState: "exists",
              running: true,
              threads: [],
              current: false,
            },
          ],
        },
      },
    },
  ];

  const reports = vi.fn(async () => ({ hosts }));

  const configure = vi.fn(async (policy: State["policy"]) => {
    state = { ...state, policy };

    return state;
  });

  const remove = vi.fn(
    async (_input: z.infer<typeof storageRpc.removeDevInstances.input>) => ({
      running: [] as string[],
      removedCount: 1,
      removedBytes: 20,
      skippedCount: 0,
      stoppedProcessCount: 1,
    }),
  );

  const entryJobs = new Map<
    string,
    import("./src/storage-types.js").EntryCleanupStatus
  >();

  const start = vi.fn(async () => null);

  const removeWorktree = vi.fn<
    () => Promise<z.infer<typeof storageRpc.startRemoveExternalWorktree.output>>
  >(async () => ({ state: "started" }));

  const Component = app.navPanels[0]!.component;

  const slot = renderSlot<{ subPath: string }>(
    {
      component: (props) => (
        <TooltipProvider>
          <Component {...props} />
          <Toaster />
        </TooltipProvider>
      ),
    },
    { subPath },
    {
      rpc: {
        getGitRetention,
        getGitReview,
        setGitRetention: (input) =>
          setGitRetention(worktreesRpc.setGitRetention.input.parse(input)),
        projects: () => [{ id: "proj_fixture", name: "Fixture project" }],
        savedScan: () => worktreeState,
        files: () => [],
        cleanSaved: (input) =>
          cleanSaved(worktreesRpc.cleanSaved.input.parse(input)),
        state: () => state,
        configure: (input) => configure(policySchema.parse(input)),
        hosts: reports,
        startEntryCleanup: (raw) => {
          const input = storageRpc.startEntryCleanup.input.parse(raw);
          const id = JSON.stringify(input);

          if (input.kind !== "development")
            throw new Error("Unexpected cleanup");
          entryJobs.set(id, { state: "running" });
          void remove({
            hostId: input.hostId,
            names: input.names,
            stopRunning: input.stopRunning,
          }).then(
            (result) =>
              entryJobs.set(id, {
                state: "completed",
                result: { kind: "development", ...result },
              }),
            (error: Error) =>
              entryJobs.set(id, { state: "failed", message: error.message }),
          );

          return { id };
        },
        entryCleanup: (raw) =>
          entryJobs.get(storageRpc.entryCleanup.input.parse(raw).id),
        scanHost: start,
        startClearArchivedFiles: start,
        startClearLargeFiles: start,
        startCleanup: start,
        startRemoveExternalWorktree: removeWorktree,
      },
      sdk: {
        subscribe: () => () => {},
        hosts: {
          list: async () => [
            makeHostResponse({
              id: "host_test",
              name: "Test machine",
              status: "connected",
            }),
          ],
        },
        system: {
          config: async () =>
            makeSystemConfig({
              primaryHostId: options.primaryHostId ?? "host_test",
            }),
        },
      },
    },
  );

  return {
    slot,
    setGitRetention,
    getGitRetention,
    getGitReview,
    configure,
    remove,
    start,
    removeWorktree,
    hosts,
    reports,
    cleanSaved,
    worktreeState,
  };
}

it("names the development storage folder that the machine's scan measured", async () => {
  const { slot } = fixture();
  const page = within(slot.container);

  expect(await page.findByText("Omnyo development storage")).toBeTruthy();
  expect(
    page.getByText(
      "Databases, logs, and thread files from local development instances in /fixture/dev.",
    ),
  ).toBeTruthy();
  expect(
    page.getByText(
      "0 development instances in /fixture/dev whose source checkout no longer exists. Servers still running from them are stopped before removal.",
    ),
  ).toBeTruthy();
});

it("stops a running development instance only after the user confirms stop and remove", async () => {
  const { slot, remove } = fixture();
  remove.mockResolvedValueOnce({
    running: ["after"],
    removedCount: 0,
    removedBytes: 0,
    skippedCount: 0,
    stoppedProcessCount: 0,
  });
  const page = within(slot.container);
  fireEvent.click(
    await page.findByRole("button", { name: "Remove instance: after" }),
  );

  const confirmation = await page.findByRole("region", {
    name: "Confirm cleanup",
  });

  expect(remove.mock.calls.map(([input]) => input)).toEqual([
    { hostId: "host_test", names: ["after"], stopRunning: false },
  ]);
  fireEvent.click(
    within(confirmation).getByRole("button", { name: "Stop and remove" }),
  );
  await waitFor(() =>
    expect(remove.mock.calls.map(([input]) => input)).toEqual([
      { hostId: "host_test", names: ["after"], stopRunning: false },
      { hostId: "host_test", names: ["after"], stopRunning: true },
    ]),
  );
});

it("shows cleanup failures as toasts, keeps other actions available, and permits retry", async () => {
  const { slot, start } = fixture();
  start.mockRejectedValueOnce(new Error("Machine disconnected"));
  const page = within(slot.container);
  fireEvent.click(
    await page.findByRole("button", { name: "Clear archived files" }),
  );
  expect(
    page
      .getByRole("button", { name: "Remove orphans" })
      .hasAttribute("disabled"),
  ).toBe(false);
  let confirmation = page.getByRole("region", { name: "Confirm cleanup" });
  fireEvent.click(
    within(confirmation).getByRole("button", { name: "Clear archived files" }),
  );
  await waitFor(() =>
    expect(
      document.querySelector("[data-sonner-toast]")?.textContent,
    ).toContain("Machine disconnected"),
  );
  expect(page.queryByRole("alert")).toBeNull();
  confirmation = page.getByRole("region", { name: "Confirm cleanup" });
  fireEvent.click(
    within(confirmation).getByRole("button", { name: "Clear archived files" }),
  );
  await waitFor(() =>
    expect(page.queryByRole("region", { name: "Confirm cleanup" })).toBeNull(),
  );
  expect(start).toHaveBeenCalledTimes(2);
});

it("saves custom expiry days without enabling automatic archiving", async () => {
  const { slot, configure } = fixture("");
  const page = within(slot.container);
  fireEvent.click(await page.findByRole("button", { name: "Custom days" }));
  const field = page.getByRole("spinbutton", { name: "Days after archive" });
  const form = field.closest("form")!;
  fireEvent.change(field, { target: { value: "0" } });
  fireEvent.submit(form);
  expect(configure).not.toHaveBeenCalled();
  fireEvent.change(field, { target: { value: "13" } });
  fireEvent.submit(form);
  await waitFor(() =>
    expect(configure).toHaveBeenCalledWith(
      expect.objectContaining({ archiveAfterDays: null, deleteAfterDays: 13 }),
    ),
  );
  expect(
    page.getByRole("combobox", { name: "Delete archived threads" }).textContent,
  ).toContain("13 days");
});

it("saves switches immediately and rolls failed saves back without a storage scan", async () => {
  const { slot, configure } = fixture("");
  const page = within(slot.container);

  const toggle = await page.findByRole("switch", {
    name: "Delete thread storage on archive",
  });

  configure.mockRejectedValueOnce(new Error("Save failed"));
  fireEvent.click(toggle);
  await waitFor(() =>
    expect(
      document.querySelector("[data-sonner-toast]")?.textContent,
    ).toContain("Save failed"),
  );
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
  expect(
    slot.rpcCalls.filter((call) => call.method === "configure"),
  ).toHaveLength(2);
  expect(
    slot.rpcCalls.some(
      (call) => call.method === "scanHost" || call.method === "preview",
    ),
  ).toBe(false);
});

it("shows background progress on the action and toasts only completion", async () => {
  const { slot, hosts } = fixture();
  await within(slot.container).findByRole("button", {
    name: "Clear archived files",
  });
  hosts[0]!.archivedFileCleanup = {
    state: "running",
    clearedThreads: 0,
    clearedBytes: 0,
  };
  await act(async () => {
    await slot.emitRealtime("changed", null);
  });

  const button = within(slot.container).getByRole("button", {
    name: "Clear archived files",
  });

  expect(button.getAttribute("aria-busy")).toBe("true");
  expect(button.hasAttribute("disabled")).toBe(true);
  expect(document.querySelector("[data-sonner-toast]")).toBeNull();
  hosts[0]!.archivedFileCleanup = {
    state: "completed",
    clearedThreads: 1,
    clearedBytes: 100,
  };
  await act(async () => {
    await slot.emitRealtime("changed", null);
  });
  await waitFor(() =>
    expect(
      document.querySelector("[data-sonner-toast]")?.textContent,
    ).toContain("Archived thread files deleted"),
  );
  expect(
    within(slot.container)
      .queryAllByRole("status")
      .some((node) =>
        node.textContent?.includes("Archived thread files deleted"),
      ),
  ).toBe(false);
});

it("keeps all-machines cleanup busy until the machine jobs complete", async () => {
  const { slot, hosts, start } = fixture("");
  hosts[0]!.report!.archivedLargeFiles = {
    threadCount: 1,
    fileCount: 2,
    bytes: 2 * 1024 * 1024 * 1024,
  };
  const page = within(slot.container);
  fireEvent.click(
    await page.findByRole("button", { name: "Delete large files" }),
  );
  fireEvent.click(
    within(page.getByRole("region", { name: "Confirm cleanup" })).getByRole(
      "button",
      { name: "Delete large files" },
    ),
  );
  await waitFor(() => expect(start).toHaveBeenCalled());
  expect(document.querySelector("[data-sonner-toast]")).toBeNull();
  hosts[0]!.largeFileCleanup = { state: "running", startedAt: Date.now() };
  await act(async () => {
    await slot.emitRealtime("changed", null);
  });
  expect(
    page
      .getByRole("button", { name: "Delete large files" })
      .getAttribute("aria-busy"),
  ).toBe("true");
  expect(document.querySelector("[data-sonner-toast]")).toBeNull();
  hosts[0]!.largeFileCleanup = {
    state: "completed",
    clearedFiles: 2,
    clearedBytes: 2 * 1024 * 1024 * 1024,
  };
  await act(async () => {
    await slot.emitRealtime("changed", null);
  });
  await waitFor(() =>
    expect(
      document.querySelector('[data-sonner-toast][data-type="success"]')
        ?.textContent,
    ).toContain("Large archived files deleted"),
  );
  expect(
    page
      .getByRole("button", { name: "Delete large files" })
      .getAttribute("aria-busy"),
  ).toBe("false");
});

it("does not keep cleanup controls locked while the follow-up report is slow", async () => {
  const { slot, reports, hosts } = fixture();
  const page = within(slot.container);
  fireEvent.click(
    await page.findByRole("button", { name: "Clear archived files" }),
  );
  let finish = () => {};

  reports.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ hosts });
      }),
  );

  try {
    fireEvent.click(
      within(page.getByRole("region", { name: "Confirm cleanup" })).getByRole(
        "button",
        { name: "Clear archived files" },
      ),
    );
    await waitFor(() =>
      expect(
        page.queryByRole("region", { name: "Confirm cleanup" }),
      ).toBeNull(),
    );
    expect(
      page
        .getByRole("button", { name: "Remove orphans" })
        .hasAttribute("disabled"),
    ).toBe(false);
  } finally {
    await act(async () => finish());
  }
});

it("starts orphan cleanup in the background without locking the page and toasts completion", async () => {
  const { slot, hosts, start } = fixture();
  const page = within(slot.container);
  fireEvent.click(await page.findByRole("button", { name: "Remove orphans" }));
  fireEvent.click(
    within(page.getByRole("region", { name: "Confirm cleanup" })).getByRole(
      "button",
      { name: "Remove orphans" },
    ),
  );
  await waitFor(() => expect(start).toHaveBeenCalled());
  expect(
    slot.rpcCalls.find((call) => call.method === "startCleanup")?.input,
  ).toEqual({ hostId: "host_test", kind: "orphans" });
  hosts[0]!.maintenanceJobs = [{ state: "running", kind: "orphans" }];
  await act(async () => {
    await slot.emitRealtime("changed", null);
  });
  expect(document.querySelector("[data-sonner-toast]")).toBeNull();
  expect(
    page
      .getByRole("button", { name: "Remove orphans" })
      .getAttribute("aria-busy"),
  ).toBe("true");
  expect(
    page
      .getByRole("button", { name: "Remove orphans" })
      .hasAttribute("disabled"),
  ).toBe(true);
  hosts[0]!.maintenanceJobs = [
    {
      state: "completed",
      kind: "orphans",
      message: "Removed 1 orphaned storage folder",
    },
  ];
  await act(async () => {
    await slot.emitRealtime("changed", null);
  });
  await waitFor(() =>
    expect(
      [...document.querySelectorAll("[data-sonner-toast]")].some((node) =>
        node.textContent?.includes("Removed 1 orphaned"),
      ),
    ).toBe(true),
  );
  expect(
    page
      .getByRole("button", { name: "Remove orphans" })
      .hasAttribute("disabled"),
  ).toBe(false);
});

it("spins the development trash button immediately and only toasts completion", async () => {
  const { slot, remove } = fixture();

  const completion: {
    resolve: (value: Awaited<ReturnType<typeof remove>>) => void;
  } = { resolve: () => {} };

  remove.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        completion.resolve = resolve;
      }),
  );
  const page = within(slot.container);
  fireEvent.click(
    await page.findByRole("button", { name: "Remove instance: after" }),
  );
  const button = page.getByRole("button", { name: "Remove instance: after" });
  expect(button.getAttribute("aria-busy")).toBe("true");
  expect(button.hasAttribute("disabled")).toBe(true);
  expect(
    button.querySelector('[data-icon="Spinner"].animate-spin'),
  ).not.toBeNull();
  expect(document.querySelector("[data-sonner-toast]")).toBeNull();
  fireEvent.click(button);
  expect(remove).toHaveBeenCalledTimes(1);
  await act(async () =>
    completion.resolve({
      running: [],
      removedCount: 1,
      removedBytes: 20,
      skippedCount: 0,
      stoppedProcessCount: 0,
    }),
  );
  await waitFor(() =>
    expect(
      document.querySelector("[data-sonner-toast] [data-title]")?.textContent,
    ).toBe("Development data deleted"),
  );
  expect(
    document.querySelector("[data-sonner-toast] [data-description]")
      ?.textContent,
  ).toBe("/fixture/dev/after · 20 B freed");
  expect(document.querySelectorAll("[data-sonner-toast]")).toHaveLength(1);
});

it.each([
  ["orphans", "Orphaned files deleted"],
  ["development", "Development data deleted"],
  ["worktrees", "Checkout cleanup retried"],
] as const)(
  "keeps the %s completion title specific when the running update is missed",
  async (kind, title) => {
    const { slot, hosts } = fixture();
    await within(slot.container).findByRole("button", {
      name: "Remove orphans",
    });
    hosts[0]!.maintenanceJobs = [
      {
        state: "completed",
        kind,
        message: "Test machine",
      },
    ];
    await act(async () => {
      await slot.emitRealtime("changed", null);
    });
    await waitFor(() =>
      expect(
        document.querySelector("[data-sonner-toast] [data-title]")?.textContent,
      ).toBe(title),
    );
  },
);

it("keeps worktree removal spinning through queued and running states, then toasts completion", async () => {
  const { slot, hosts, removeWorktree } = fixture("host_test", {
    primaryHostId: "host_other",
  });

  const worktreePath = "/fixture/worktrees/heavy";
  hosts[0]!.report!.externalWorktrees = [
    {
      projectId: "proj_test",
      repositoryPath: "/fixture/repo",
      path: worktreePath,
      branch: "heavy",
      locked: false,
      changedFileCount: 0,
      unsavedCommitCount: 0,
      lastActivityAt: null,
      sizeBytes: 4096,
      threads: [],
    },
  ];
  const page = within(slot.container);
  fireEvent.click(
    await page.findByRole("button", { name: "Remove worktree: heavy" }),
  );
  expect(removeWorktree).not.toHaveBeenCalled();
  fireEvent.click(
    within(page.getByRole("region", { name: "Confirm cleanup" })).getByRole(
      "button",
      { name: "Remove worktree" },
    ),
  );
  await waitFor(() => expect(removeWorktree).toHaveBeenCalledTimes(1));
  expect(document.querySelector("[data-sonner-toast]")).toBeNull();
  hosts[0]!.externalWorktreeRemovals = [
    { path: worktreePath, state: "queued" },
  ];
  await act(async () => {
    await slot.emitRealtime("changed", null);
  });
  const button = page.getByRole("button", { name: "Remove worktree: heavy" });
  expect(button.getAttribute("aria-busy")).toBe("true");
  expect(button.hasAttribute("disabled")).toBe(true);
  expect(document.querySelector("[data-sonner-toast]")).toBeNull();
  hosts[0]!.externalWorktreeRemovals = [
    { path: worktreePath, state: "running" },
  ];
  await act(async () => {
    await slot.emitRealtime("changed", null);
  });
  hosts[0]!.report!.externalWorktrees = [];
  hosts[0]!.externalWorktreeRemovals = [
    { path: worktreePath, state: "completed", removedBytes: 4096 },
  ];
  await act(async () => {
    await slot.emitRealtime("changed", null);
  });
  await waitFor(() =>
    expect(
      document.querySelector("[data-sonner-toast] [data-title]")?.textContent,
    ).toBe("Worktree removed"),
  );
  expect(document.querySelectorAll("[data-sonner-toast]")).toHaveLength(1);
  expect(
    document.querySelector("[data-sonner-toast] [data-description]")
      ?.textContent,
  ).toBe(`${worktreePath} · 4 KB freed`);
});

it("shows scan progress immediately and waits for the updated report before toasting", async () => {
  const { slot, hosts, start } = fixture();
  let finish = () => {};

  start.mockImplementationOnce(
    () =>
      new Promise<null>((resolve) => {
        finish = () => resolve(null);
      }),
  );
  const page = within(slot.container);
  fireEvent.click(await page.findByRole("button", { name: "Rescan machine" }));
  expect(slot.rpcCalls).toContainEqual({
    method: "scanHost",
    input: { hostId: "host_test" },
  });
  const button = page.getByRole("button", { name: "Scanning…" });
  expect(button.hasAttribute("disabled")).toBe(true);
  expect(button.querySelector(".animate-spin")).not.toBeNull();
  expect(document.querySelector("[data-sonner-toast]")).toBeNull();
  hosts[0]!.scan = { state: "scanning", startedAt: Date.now() };
  await act(async () => finish());
  expect(
    page
      .getAllByRole("button", { name: "Scanning…" })
      .every((control) => control.hasAttribute("disabled")),
  ).toBe(true);
  expect(document.querySelector("[data-sonner-toast]")).toBeNull();
  hosts[0]!.scan = { state: "idle" };
  hosts[0]!.report!.scannedAt += 1000;
  await act(async () => {
    await slot.emitRealtime("changed", null);
  });
  await waitFor(() =>
    expect(
      document.querySelector("[data-sonner-toast] [data-title]")?.textContent,
    ).toBe("Storage scan completed"),
  );
  expect(
    page
      .getByRole("button", { name: "Rescan machine" })
      .hasAttribute("disabled"),
  ).toBe(false);
});

it("aggregates nearby instance deletions and starts a fresh toast after the window expires", async () => {
  const { slot, hosts, remove } = fixture();
  const storage = hosts[0]!.report!.developerStorage!;
  const template = storage.entries[0]!;
  storage.entries = ["first", "second", "later"].map((name) => ({
    ...template,
    name,
    sourcePath: `/fixture/${name}`,
    running: false,
  }));
  remove.mockResolvedValue({
    running: [],
    removedCount: 1,
    removedBytes: 100,
    skippedCount: 0,
    stoppedProcessCount: 0,
  });
  const page = within(slot.container);

  const first = await page.findByRole("button", {
    name: "Remove instance: first",
  });

  const second = page.getByRole("button", { name: "Remove instance: second" });
  const later = page.getByRole("button", { name: "Remove instance: later" });
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);

  fireEvent.click(first);
  await waitFor(() =>
    expect(
      document.querySelector('[data-sonner-toast][data-type="success"]')
        ?.textContent,
    ).toContain("Development data deleted"),
  );

  const firstToast = document.querySelector(
    '[data-sonner-toast][data-type="success"]',
  );

  clock.mockReturnValue(now + 1000);
  fireEvent.click(second);
  await waitFor(() =>
    expect(firstToast?.textContent).toContain("2 instances deleted"),
  );
  expect(firstToast?.textContent).toContain("200 B cleared");
  expect(
    document.querySelectorAll('[data-sonner-toast][data-type="success"]'),
  ).toHaveLength(1);
  clock.mockReturnValue(now + 7000);
  fireEvent.click(later);
  await waitFor(() =>
    expect(
      document.querySelectorAll('[data-sonner-toast][data-type="success"]'),
    ).toHaveLength(2),
  );

  const titles = [
    ...document.querySelectorAll(
      '[data-sonner-toast][data-type="success"] [data-title]',
    ),
  ].map((node) => node.textContent);

  expect(titles).toEqual(
    expect.arrayContaining(["2 instances deleted", "Development data deleted"]),
  );
});

it("aggregates background completions across cleanup types while keeping failures separate", async () => {
  const { slot, hosts } = fixture();
  await within(slot.container).findByRole("button", {
    name: "Clear archived files",
  });
  hosts[0]!.archivedFileCleanup = {
    state: "completed",
    clearedThreads: 1,
    clearedBytes: 100,
  };
  hosts[0]!.largeFileCleanup = {
    state: "completed",
    clearedFiles: 2,
    clearedBytes: 200,
  };
  hosts[0]!.externalWorktreeRemovals = [
    { path: "/fixture/worktree", state: "completed", removedBytes: 300 },
  ];
  hosts[0]!.maintenanceJobs = [
    { kind: "orphans", state: "failed", message: "Machine disconnected" },
  ];
  await act(async () => {
    await slot.emitRealtime("changed", null);
  });
  await waitFor(() =>
    expect(
      document.querySelector('[data-sonner-toast][data-type="success"]')
        ?.textContent,
    ).toContain("3 storage actions completed"),
  );
  expect(
    document.querySelector('[data-sonner-toast][data-type="success"]')
      ?.textContent,
  ).toContain("600 B cleared");
  expect(
    document.querySelectorAll('[data-sonner-toast][data-type="success"]'),
  ).toHaveLength(1);
  expect(
    document.querySelector('[data-sonner-toast][data-type="error"]')
      ?.textContent,
  ).toContain("Machine disconnected");
  await act(async () => {
    await slot.emitRealtime("changed", null);
  });
  expect(
    document.querySelector('[data-sonner-toast][data-type="success"]')
      ?.textContent,
  ).toContain("3 storage actions completed");
});

it("keeps every section on one dashboard and moves focus without navigating", async () => {
  const { slot } = fixture("");
  const page = within(slot.container);
  expect(
    await page.findByRole("heading", { name: "Storage & retention" }),
  ).toBeTruthy();

  const navigation = page.getByRole("navigation", {
    name: "Dashboard sections",
  });

  for (const name of [
    "Machine storage",
    "Worktrees & branches",
    "Automatic retention",
  ]) {
    const heading = await page.findByRole("heading", { name });
    fireEvent.click(within(navigation).getByRole("button", { name }));
    expect(document.activeElement).toBe(heading);
  }

  expect(slot.navigateCalls).toEqual([]);
});

it("opens legacy Worktrees links on the same dashboard with the section focused", async () => {
  const { slot, reports } = fixture("worktrees");
  const page = within(slot.container);
  expect(
    await page.findByRole("heading", { name: "Storage & retention" }),
  ).toBeTruthy();
  await waitFor(() =>
    expect(document.activeElement).toBe(
      page.getByRole("heading", { name: "Worktrees & branches" }),
    ),
  );
  expect(
    await page.findByRole("heading", { name: "Machine storage" }),
  ).toBeTruthy();
  expect(
    page.getByRole("heading", { name: "Automatic retention" }),
  ).toBeTruthy();
  expect(reports).toHaveBeenCalled();
  expect(slot.navigateCalls).toEqual([]);
});

it("keeps the selected machine report inside the dashboard", async () => {
  const { slot } = fixture();
  const page = within(slot.container);
  expect(await page.findByText("Omnyo development storage")).toBeTruthy();

  for (const name of [
    "Storage & retention",
    "Machine storage",
    "Worktrees & branches",
    "Automatic retention",
  ]) {
    expect(page.getByRole("heading", { name })).toBeTruthy();
  }

  expect(slot.navigateCalls).toEqual([]);
});

it("opts into automatic worktree and branch cleanup separately without running manual cleanup", async () => {
  const { slot, setGitRetention, cleanSaved } = fixture("");
  const page = within(slot.container);
  fireEvent.click(await page.findByText("Automatic cleanup"));

  const folders = await page.findByRole("switch", {
    name: "Remove clean, unused worktrees",
  });

  const branches = page.getByRole("switch", {
    name: "Delete merged local branches",
  });

  expect(folders.getAttribute("aria-checked")).toBe("false");
  expect(branches.getAttribute("aria-checked")).toBe("false");
  expect(setGitRetention).not.toHaveBeenCalled();

  const defaults = { ...cleanupOff.defaults, folders: true };
  setGitRetention.mockResolvedValueOnce({
    revision: 1,
    defaults,
    projects: [],
  });
  fireEvent.click(folders);
  await waitFor(() =>
    expect(page.getByText("Auto-remove worktrees")).toBeTruthy(),
  );
  expect(setGitRetention).toHaveBeenCalledExactlyOnceWith({
    revision: 0,
    change: { kind: "defaults", ...defaults },
  });

  setGitRetention.mockRejectedValueOnce(new Error("Settings changed"));
  fireEvent.click(branches);
  await waitFor(() =>
    expect(
      document.querySelector("[data-sonner-toast]")?.textContent,
    ).toContain("Settings changed"),
  );
  expect(setGitRetention).toHaveBeenLastCalledWith({
    revision: 1,
    change: { kind: "defaults", ...defaults, branches: true },
  });
  expect(branches.getAttribute("aria-checked")).toBe("false");
  expect(folders.getAttribute("aria-checked")).toBe("true");
  expect(cleanSaved).not.toHaveBeenCalled();
});

it("keeps project exceptions separate from inherited cleanup and global branch protection", async () => {
  const defaults = {
    folders: false,
    branches: true,
    protectedBranches: ["release"],
  };

  const gitRetention = { revision: 2, defaults, projects: [] };
  const { slot, setGitRetention } = fixture("worktrees", { gitRetention });
  const page = within(slot.container);

  await page.findByRole("option", { name: "Fixture project" });
  fireEvent.change(page.getByRole("combobox", { name: "Cleanup scope" }), {
    target: { value: "proj_fixture" },
  });

  const folders = page.getByRole("combobox", {
    name: "Remove clean, unused worktrees",
  });

  const branches = page.getByRole("combobox", {
    name: "Delete merged local branches",
  });

  expect(
    within(folders).getByRole("option", { name: "Default (off)" }),
  ).toBeTruthy();
  expect(
    within(branches).getByRole("option", { name: "Default (on)" }),
  ).toBeTruthy();
  expect(page.getByText(/Protected for all projects · release/)).toBeTruthy();
  expect(
    page.queryByRole("button", { name: "Remove protection for release" }),
  ).toBeNull();

  const project = {
    projectId: "proj_fixture",
    branches: false,
    folders: null,
    protectedBranches: [],
  };

  setGitRetention.mockResolvedValueOnce({
    revision: 3,
    defaults,
    projects: [project],
  });
  fireEvent.change(branches, { target: { value: "off" } });
  await page.findByText(/1 project override/);
  expect(setGitRetention).toHaveBeenCalledExactlyOnceWith({
    revision: 2,
    change: { kind: "project", ...project },
  });

  const protectedProject = {
    ...project,
    protectedBranches: ["shipping/stable"],
  };

  setGitRetention.mockResolvedValueOnce({
    revision: 4,
    defaults,
    projects: [protectedProject],
  });
  fireEvent.change(
    page.getByRole("textbox", { name: "Branch name to protect" }),
    {
      target: { value: "shipping/stable" },
    },
  );
  fireEvent.click(page.getByRole("button", { name: "Protect" }));
  await waitFor(() =>
    expect(
      page
        .getByRole("button", { name: "Remove protection for shipping/stable" })
        .hasAttribute("disabled"),
    ).toBe(false),
  );
  expect(setGitRetention).toHaveBeenLastCalledWith({
    revision: 3,
    change: { kind: "project", ...protectedProject },
  });

  const restored = { ...protectedProject, branches: null };
  setGitRetention.mockResolvedValueOnce({
    revision: 5,
    defaults,
    projects: [restored],
  });
  fireEvent.change(branches, { target: { value: "inherit" } });
  await waitFor(() => expect(branches.hasAttribute("disabled")).toBe(false));
  expect(setGitRetention).toHaveBeenLastCalledWith({
    revision: 4,
    change: { kind: "project", ...restored },
  });
});

it("explains intentional skips without displaying a failed check", async () => {
  const { slot } = fixture("worktrees", {
    gitReview: {
      checkedAt: "2026-12-11T00:00:00Z",
      items: [],
      issues: [],
      skipped: [
        {
          projectId: "proj_fixture",
          repo: "owner/dependency",
          reason: "submodule",
        },
        {
          projectId: "proj_fixture",
          repo: "owner/excluded",
          reason: "excluded",
        },
      ],
    },
  });

  const page = within(slot.container);
  const review = await page.findByRole("region", { name: "Cleanup review" });
  expect(review.textContent).toContain("Git submodule");
  expect(review.textContent).toContain("Excluded from Workspace GitHub");
  expect(page.queryByText("Check failed")).toBeNull();
});

it("opens the worktree review and refreshes settings and review items together after a scan", async () => {
  const { slot, getGitReview, getGitRetention, setGitRetention } = fixture(
    "worktrees",
    {
      gitReview: {
        checkedAt: "2026-12-11T00:00:00Z",
        items: [
          {
            projectId: "proj_fixture",
            repo: "/fixture/repo",
            branch: "old-topic",
            reason: "No pull request after 7 days",
          },
        ],
        issues: ["GitHub is unavailable for another repository"],
      },
    },
  );

  const page = within(slot.container);
  const review = await page.findByRole("region", { name: "Cleanup review" });
  expect(review.textContent).toContain("old-topic");
  expect(review.textContent).toContain("No pull request after 7 days");
  expect(review.textContent).toContain(
    "GitHub is unavailable for another repository",
  );
  getGitReview.mockResolvedValue(null);
  getGitRetention.mockResolvedValue({
    revision: 1,
    defaults: { ...cleanupOff.defaults, branches: true },
    projects: [],
  });

  await act(async () => {
    await slot.emitRealtime("scan-changed", null);
  });
  await page.findByText("Auto-remove branches");
  expect(page.queryByText("old-topic")).toBeNull();
  expect(setGitRetention).not.toHaveBeenCalled();
});

function cleanupSnapshot(): SavedScan {
  const shared = {
    projectId: "proj_fixture",
    projectName: "Fixture project",
    repo: "/fixture/repo",
    head: "ab".repeat(20),
    base: "main",
  };

  return {
    id: "saved-scan-exact-123",
    scannedAt: new Date().toISOString(),
    durationMs: 12,
    entries: [
      {
        projectId: shared.projectId,
        projectName: shared.projectName,
        path: shared.repo,
        error: null,
        repo: {
          path: shared.repo,
          base: "main",
          baseRef: null,
          branches: [
            {
              name: "merged-branch",
              head: shared.head,
              ahead: 0,
              behind: 0,
              worktrees: [],
              deleteReady: true,
              deleteBase: "main",
              reasons: [],
            },
          ],
          worktrees: [
            {
              path: "/fixture/merged-folder",
              head: shared.head,
              branch: "merged-folder-branch",
              locked: false,
              missing: false,
              bare: false,
              error: null,
              dirty: false,
              dirtyFiles: [],
              ignored: false,
              lastActivityAt: null,
              unsavedCommitCount: 0,
              ahead: 0,
              behind: 0,
              storage: {
                status: "measured",
                allocatedBytes: 4096,
                reclaimableBytes: 4096,
                measuredAt: new Date().toISOString(),
                error: null,
              },
              purgeReady: true,
              preserveIn: "main",
              reasons: [],
            },
          ],
        },
      },
    ],
    issues: [],
    items: [
      {
        ...shared,
        kind: "folder",
        target: "/fixture/merged-folder",
        estimatedBytes: 4096,
      },
      {
        ...shared,
        kind: "branch",
        target: "merged-branch",
        estimatedBytes: null,
      },
    ],
  };
}

it("shows comparison and cleanup independently and filters two-sided divergence", async () => {
  const snapshot = cleanupSnapshot();
  const repo = snapshot.entries[0]?.repo;
  const merged = repo?.branches[0];

  if (!repo || !merged) throw new Error("Missing branch fixture");

  repo.base = "origin/2.0";
  repo.baseRef = "refs/remotes/origin/2.0";
  merged.behind = 5;

  const protectedBranch = {
    ...merged,
    deleteReady: false,
    deleteBase: null,
    reasons: ["Used by an open or protected chat"],
  };

  repo.branches.push(
    { ...protectedBranch, name: "ahead-only", ahead: 1, behind: 0 },
    { ...protectedBranch, name: "two-sided", ahead: 1, behind: 1 },
  );

  const { slot } = fixture("", { snapshot });
  const page = within(slot.container);
  fireEvent.click(await page.findByText("Fixture project"));
  const row = within(page.getByTitle("View changes on merged-branch"));
  expect(row.getByText("0 ahead · 5 behind vs origin/2.0")).toBeTruthy();
  expect(
    row.getByText("Safe to delete branch · Commits kept in local main"),
  ).toBeTruthy();

  const filter = within(page.getByLabelText("Inventory status"));
  fireEvent.click(filter.getByRole("button", { name: /^Diverged\s*1$/ }));
  expect(page.getByTitle("View changes on two-sided")).toBeTruthy();
  expect(page.queryByTitle("View changes on merged-branch")).toBeNull();
  expect(page.queryByTitle("View changes on ahead-only")).toBeNull();
});

it("starts project inventories collapsed and reveals matching search results", async () => {
  const { slot } = fixture("", { snapshot: cleanupSnapshot() });
  const page = within(slot.container);
  const summary = await page.findByText("Fixture project");
  const disclosure = summary.closest("details");
  expect(disclosure?.open).toBe(false);
  fireEvent.change(
    page.getByRole("searchbox", { name: "Find repository or branch" }),
    { target: { value: "merged-branch" } },
  );
  await waitFor(() => expect(disclosure?.open).toBe(true));
  expect(page.getByText("merged-branch")).toBeTruthy();
});

it("focuses the changes inspector and returns focus after Escape or Close", async () => {
  const { slot } = fixture("", { snapshot: cleanupSnapshot() });
  const page = within(slot.container);
  fireEvent.click(await page.findByText("Fixture project"));
  const open = page.getByTitle("View changes on merged-branch");

  fireEvent.click(open);
  const heading = await page.findByRole("heading", { name: "merged-branch" });

  expect(document.activeElement).toBe(heading);
  fireEvent.keyDown(heading, { key: "Escape" });
  expect(page.queryByRole("heading", { name: "merged-branch" })).toBeNull();
  expect(document.activeElement).toBe(open);
  fireEvent.click(open);
  fireEvent.click(
    await page.findByRole("button", { name: "Close changes inspector" }),
  );
  expect(page.queryByRole("heading", { name: "merged-branch" })).toBeNull();
  expect(document.activeElement).toBe(open);
});

it("reviews the exact saved folder and branch before explicitly confirming cleanup", async () => {
  const { slot, cleanSaved } = fixture("", { snapshot: cleanupSnapshot() });
  const page = within(slot.container);
  fireEvent.click(
    await page.findByRole("button", { name: "Review cleanup (2)" }),
  );
  expect(cleanSaved).not.toHaveBeenCalled();
  const review = page.getByRole("region", { name: "Review worktree cleanup" });
  expect(within(review).getByText("/fixture/merged-folder")).toBeTruthy();
  expect(within(review).getByText("merged-branch")).toBeTruthy();
  expect(within(review).getAllByText("main")).toHaveLength(2);
  fireEvent.click(
    within(review).getByRole("button", { name: "Confirm cleanup (2)" }),
  );
  await waitFor(() =>
    expect(cleanSaved).toHaveBeenCalledExactlyOnceWith({
      snapshotId: "saved-scan-exact-123",
    }),
  );
  expect(await page.findByText(/Freed 4.1 KB/)).toBeTruthy();
});

it("disables cleanup confirmation when the saved scan changes during review", async () => {
  const { slot, cleanSaved, worktreeState } = fixture("", {
    snapshot: cleanupSnapshot(),
  });

  const page = within(slot.container);
  fireEvent.click(
    await page.findByRole("button", { name: "Review cleanup (2)" }),
  );
  const review = page.getByRole("region", { name: "Review worktree cleanup" });

  const confirm = within(review).getByRole("button", {
    name: "Confirm cleanup (2)",
  });

  worktreeState.snapshot = { ...cleanupSnapshot(), id: "newer-saved-scan" };
  await act(async () => {
    await slot.emitRealtime("scan-changed", null);
  });
  await waitFor(() => expect(confirm.hasAttribute("disabled")).toBe(true));
  fireEvent.click(confirm);
  expect(cleanSaved).not.toHaveBeenCalled();
});

it("keeps protected external worktrees without offering forced removal", async () => {
  const { slot, hosts, removeWorktree } = fixture("host_test", {
    primaryHostId: "host_other",
  });

  hosts[0]!.report!.externalWorktrees = [
    {
      projectId: "proj_test",
      repositoryPath: "/fixture/repo",
      path: "/fixture/protected",
      branch: "protected",
      locked: true,
      changedFileCount: 0,
      unsavedCommitCount: 0,
      lastActivityAt: null,
      sizeBytes: 4096,
      threads: [],
    },
  ];
  removeWorktree.mockResolvedValueOnce({
    state: "skipped",
    reasons: ["locked"],
  });
  const page = within(slot.container);
  fireEvent.click(
    await page.findByRole("button", { name: "Remove worktree: protected" }),
  );
  expect(page.queryByText("Automatic cleanup")).toBeNull();
  expect(removeWorktree).not.toHaveBeenCalled();
  fireEvent.click(
    within(page.getByRole("region", { name: "Confirm cleanup" })).getByRole(
      "button",
      { name: "Remove worktree" },
    ),
  );
  await waitFor(() => expect(removeWorktree).toHaveBeenCalledTimes(1));
  expect(removeWorktree).toHaveBeenCalledWith({
    hostId: "host_test",
    path: "/fixture/protected",
    force: false,
  });
  await waitFor(() =>
    expect(
      document.querySelector("[data-sonner-toast] [data-title]")?.textContent,
    ).toBe("Couldn’t remove worktree"),
  );
  expect(page.queryByRole("button", { name: "Remove anyway" })).toBeNull();
});
