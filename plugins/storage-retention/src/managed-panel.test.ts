// @vitest-environment jsdom
import { createElement } from "react";
import {
  act,
  cleanup,
  fireEvent,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { renderSlot } from "@omnyo/plugin-sdk/testing/app";
import { ManagedCleanupPanel } from "../managed-panel.js";
import { needsRecovery } from "./managed-recovery-preview.js";
import {
  defaultManagedPolicy,
  managedAdminRequestSchema,
  MANAGED_HOLDING_MS,
  type ManagedAdminRequest,
  type ManagedAllocation,
  type ManagedState,
} from "./managed-contract.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function allocation(
  overrides: Partial<ManagedAllocation> = {},
): ManagedAllocation {
  return {
    id: "3151bd23-133d-41d4-b4bf-fd6618687750",
    hostId: "host_test",
    ownerThreadId: "thr_owner",
    projectId: null,
    purpose: "Temporary compiler output",
    storage: null,
    closeout: null,
    disposition: "keep-until-released",
    createdAt: 1,
    revision: 4,
    phase: "proposed",
    path: "/fixture/managed/payload",
    originalPath: "/fixture/managed/payload",
    snapshot: {
      digest: "a".repeat(64),
      logicalBytes: 1024,
      entryCount: 2,
      capturedAt: 2,
    },
    grant: { kind: "native-release", at: 3 },
    reviewedAt: null,
    quarantinedAt: null,
    purgeEligibleAt: null,
    hold: null,
    consumers: [],
    removedLogicalBytes: 0,
    reason: "Build verification finished",
    ...overrides,
  };
}

function fixture(
  allocations = [allocation()],
  failures: ManagedState["failures"] = [],
) {
  let state: ManagedState = {
    policy: { ...defaultManagedPolicy },
    allocations,
    failures,
    preview: null,
  };

  const read = vi.fn(async () => state);

  const request = vi.fn(
    async (_input: ManagedAdminRequest): Promise<ManagedState> => state,
  );

  const slot = renderSlot(
    { component: ManagedCleanupPanel },
    { hostId: "host_test" },
    {
      rpc: {
        managedState: read,
        managedRequest: (input) =>
          request(managedAdminRequestSchema.parse(input)),
      },
    },
  );

  const page = within(slot.container);

  const open = async () => {
    fireEvent.click(page.getByRole("button", { name: "Open managed cleanup" }));
    await page.findByRole("group", { name: "Quarantine approval" });
  };

  return {
    slot,
    page,
    open,
    read,
    request,
    state,
    setState: (next: ManagedState) => {
      state = next;
    },
  };
}

it("excludes missing quarantine folders without offering removal or reporting recovery", async () => {
  const { open, page } = fixture([
    quarantine({
      hold: { code: "quarantine-missing", message: "Folder missing", at: 1 },
    }),
  ]);

  await open();
  expect(page.getByText(/Quarantined:/).textContent).toContain("0 B");
  expect(page.getByText(/Permanently removed:/).textContent).toContain("0 B");
  expect(page.getByText(/Missing quarantine folder/)).toBeTruthy();
  expect(page.queryByRole("button", { name: "Restore files" })).toBeNull();
  expect(
    page.queryByRole("button", { name: "Permanently remove files" }),
  ).toBeNull();
});

it.each([
  "owner-ack-missing",
  "producer-changed",
  "owner-end-changed",
  "allocation-changed",
])("includes held %s grants in recovery", (reason) => {
  expect(
    needsRecovery(
      allocation({
        phase: "kept",
        grant: null,
        revocation: { at: 21, reason },
      }),
    ),
  ).toBe(true);
});

it("separates historical output matches from current authority in the read-only preview", async () => {
  const output = {
    path: "/saved/proof",
    sourceRelativePath: "proof",
    sha256: "a".repeat(64),
  };

  const item = quarantine({
    grant: null,
    reviewedAt: null,
    storage: {
      role: "verification",
      minimumFreeBytes: 1,
      budgetBytes: 1024,
      restoreInputs: [],
      expectedOutputs: [output.path, "/direct"],
    },
    outputVerification: { version: 1, verifiedAt: 100, outputs: [output] },
  });

  const { open, page, request } = fixture([item]);
  await open();
  fireEvent.click(page.getByRole("button", { name: "Preview recovery" }));
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith({
      action: "recovery-preview",
      hostId: "host_test",
    }),
  );
  expect(
    await page.findByText(
      /Previously matched copies · 1 of 2 declared outputs/,
    ),
  ).toBeTruthy();
  expect(page.getByText(/Matched proof →/).textContent).toContain(
    output.sha256,
  );
  expect(page.queryByRole("button", { name: "Restore files" })).toBeNull();
  expect(
    page.queryByRole("button", { name: "Permanently remove files" }),
  ).toBeNull();
  expect(request).toHaveBeenCalledTimes(1);
  fireEvent.click(page.getByRole("button", { name: "Show all allocations" }));
  expect(
    await page.findByRole("button", { name: "Restore files" }),
  ).toBeTruthy();
});

it("rechecks the selected revoked snapshots without turning matches into approval", async () => {
  const item = quarantine({ grant: null, reviewedAt: null });

  const peer = allocation({
    id: "7151bd23-133d-41d4-b4bf-fd6618687750",
    purpose: "Other owner",
  });

  const { open, page, state, request } = fixture([item, peer]);

  request.mockResolvedValueOnce({
    ...state,
    allocations: [
      {
        ...item,
        investigation: {
          checkedAt: 123,
          status: "ready",
          reason: "Verify the remaining files with the owner.",
          evidence: {
            matched: 2,
            declared: 2,
            checkedAt: 123,
            unaccounted: 4,
            unsafeEntries: 0,
            receipt: "match",
            protection: "protected",
            integrity: "complete",
            snapshotMatches: true,
            idle: true,
          },
        },
      },
    ],
  });
  await open();
  fireEvent.click(page.getByRole("checkbox", { name: /for investigation/ }));
  fireEvent.click(page.getByRole("button", { name: "Recheck outputs (1)" }));
  await page.findByText(/2 of 2 outputs matched/);
  expect(page.getByText(/4 unaccounted files/)).toBeTruthy();
  expect(
    page.getByText("Verify the remaining files with the owner."),
  ).toBeTruthy();
  expect(page.getByText(peer.purpose)).toBeTruthy();
  expect(
    page.queryByRole("button", { name: /Approve recovered releases/ }),
  ).toBeNull();
  expect(request).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledWith({
    action: "investigate",
    items: [exact(item)],
  });
});

it("previews and confirms only recovered grants from the exact selected snapshots", async () => {
  const grant = { kind: "native-release", recovery: true, at: 15 } as const;
  const first = allocation({ grant });

  const second = quarantine({
    grant,
    reviewedAt: null,
    purpose: "Build log",
    id: "7151bd23-133d-41d4-b4bf-fd6618687750",
  });

  const blocked = allocation({
    grant,
    purpose: "Busy",
    id: "8151bd23-133d-41d4-b4bf-fd6618687750",
    consumers: [{ threadId: "thr_consumer", releasedAt: null }],
  });

  const { open, page, request, state } = fixture([first, second, blocked]);
  const items = [exact(first), exact(second)];

  const preview = {
    digest: "c".repeat(64),
    affectedCount: 2,
    eligibleCount: 2,
    quarantinedCount: 1,
  };

  await open();
  fireEvent.click(page.getByRole("button", { name: "Preview recovery" }));

  const boxes = await page.findAllByRole("checkbox", {
    name: /for recovery review/,
  });

  expect(boxes).toHaveLength(2);

  for (const box of boxes) fireEvent.click(box);
  request.mockResolvedValueOnce({
    ...state,
    allocations: [first, second],
    preview,
  });
  fireEvent.click(
    page.getByRole("button", { name: "Review selected releases (2)" }),
  );

  const region = await page.findByRole("region", {
    name: "Confirm managed cleanup",
  });

  expect(region.textContent).toContain(first.id);
  expect(region.textContent).toContain(second.purpose);
  expect(region.textContent).not.toContain(blocked.id);
  expect(request).toHaveBeenLastCalledWith({
    action: "recovery-review-preview",
    items,
  });
  expect(
    page.queryByRole("button", { name: "Confirm permanent removal" }),
  ).toBeNull();

  request.mockResolvedValueOnce({
    ...state,
    allocations: [
      { ...first, reviewedAt: 20, phase: "approved" },
      { ...second, reviewedAt: 20 },
    ],
  });
  fireEvent.click(
    within(region).getByRole("button", { name: "Approve recovered releases" }),
  );
  await page.findByText(/Approved 2 of 2 recovered releases/);
  expect(request).toHaveBeenLastCalledWith({
    action: "recovery-review-batch",
    items,
    previewDigest: preview.digest,
  });
  expect(page.getByText(blocked.purpose)).toBeTruthy();
  expect(request).toHaveBeenCalledTimes(3);
});

it("drops a stale recovery preview and does not send an approval", async () => {
  const item = allocation({
    grant: { kind: "native-release", recovery: true, at: 15 },
  });

  const { open, page, request, state } = fixture([item]);
  await open();
  request.mockResolvedValueOnce({
    ...state,
    allocations: [{ ...item, revision: item.revision + 1 }],
    preview: {
      digest: "c".repeat(64),
      affectedCount: 1,
      eligibleCount: 1,
      quarantinedCount: 0,
    },
  });
  fireEvent.click(
    page.getByRole("button", { name: "Review eligible releases (1)" }),
  );
  await page.findByText(/Some releases changed or are blocked/);
  expect(
    page.queryByRole("button", { name: "Approve recovered releases" }),
  ).toBeNull();
  expect(request).toHaveBeenCalledTimes(1);
});

it("counts held paths separately from eligible quarantine", async () => {
  const { open, page } = fixture([
    allocation({
      hold: { code: "path-missing", message: "Path unavailable", at: 1 },
    }),
    quarantine({ id: "7151bd23-133d-41d4-b4bf-fd6618687750" }),
  ]);

  await open();

  expect(page.getByText("Missing allocation path · 1 held")).toBeTruthy();
  expect(page.getByText(/1 eligible for permanent removal/)).toBeTruthy();
});

function exact(item: ManagedAllocation) {
  return {
    hostId: item.hostId,
    id: item.id,
    revision: item.revision,
    snapshotDigest: item.snapshot?.digest,
  };
}

function quarantine(overrides: Partial<ManagedAllocation> = {}) {
  const quarantinedAt = Date.now() - MANAGED_HOLDING_MS - 1000;

  return allocation({
    phase: "quarantined",
    reviewedAt: 4,
    quarantinedAt,
    purgeEligibleAt: quarantinedAt + MANAGED_HOLDING_MS,
    path: "/fixture/managed/quarantine",
    ...overrides,
  });
}

it("shows approval and the blocking remote host together in the selected machine view", async () => {
  const message =
    "The quarantine budget cannot be confirmed. Host inventory: host_peer (offline). Reconnect or restore inventory access; the same approval will be checked again.";

  const { page, open } = fixture(
    [
      allocation({
        phase: "approved",
        reviewedAt: 4,
        hold: { code: "coordinator-hold", message, at: 5 },
      }),
    ],
    [{ hostId: "host_peer", message: "offline" }],
  );

  await open();
  expect(page.getByText(/^Approved for quarantine/)).toBeTruthy();
  expect(page.getByText(`Held: ${message}`)).toBeTruthy();
  expect(
    page.queryByRole("button", { name: "Permanently remove files" }),
  ).toBeNull();
});

it("loads only when opened, shows held allocations and incomplete hosts, and refreshes on managed changes", async () => {
  const item = allocation({
    grant: null,
    hold: {
      code: "unsupported-platform",
      message: "Windows process inspection is unsupported; files are held.",
      at: 5,
    },
    consumers: [{ threadId: "thr_consumer", releasedAt: null }],
  });

  const { slot, page, open, read } = fixture(
    [item],
    [{ hostId: "host_test", message: "Machine inspection is incomplete" }],
  );

  expect(read).not.toHaveBeenCalled();
  await open();
  expect(read).toHaveBeenCalledTimes(1);
  expect(
    page.getByText(
      "Held: Windows process inspection is unsupported; files are held.",
    ),
  ).toBeTruthy();
  expect(
    page.getByText("host_test: Machine inspection is incomplete"),
  ).toBeTruthy();
  expect(
    page.getByText(
      "thr_consumer: release not recorded; settlement is checked before cleanup",
    ),
  ).toBeTruthy();
  expect(page.queryByRole("button", { name: "Review cleanup" })).toBeNull();
  expect(
    page.queryByRole("button", { name: "Permanently remove files" }),
  ).toBeNull();
  fireEvent.click(page.getByRole("button", { name: "Inspect allocation" }));
  await waitFor(() =>
    expect(slot.rpcCalls.at(-1)?.input).toEqual({
      action: "inspect",
      hostId: item.hostId,
      id: item.id,
    }),
  );
  await waitFor(() =>
    expect(
      page
        .getByRole("button", { name: "Inspect allocation" })
        .hasAttribute("disabled"),
    ).toBe(false),
  );
  await act(async () => {
    await slot.emitRealtime("managed-changed", null);
  });
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
});

it("binds review to the exact native-granted snapshot after inline confirmation", async () => {
  const item = allocation();
  const { page, open, request, state } = fixture([item]);
  request.mockResolvedValueOnce({
    ...state,
    allocations: [{ ...item, phase: "approved", reviewedAt: 10, revision: 5 }],
  });
  await open();
  fireEvent.click(page.getByRole("button", { name: "Review cleanup" }));
  expect(request).not.toHaveBeenCalled();

  const confirmation = page.getByRole("region", {
    name: "Confirm managed cleanup",
  });

  expect(confirmation.textContent).toContain(item.snapshot?.digest);
  fireEvent.click(
    within(confirmation).getByRole("button", { name: "Approve quarantine" }),
  );
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith({ action: "review", ...exact(item) }),
  );
  await page.findByText(/Approved for quarantine/);
  expect(
    page.queryByRole("region", { name: "Confirm managed cleanup" }),
  ).toBeNull();
});

it("offers exact restore while a quarantined allocation is held and its owner grant is missing", async () => {
  const item = quarantine({
    grant: null,
    hold: {
      code: "owner-unarchived",
      message: "Owner resumed; permanent removal is held.",
      at: 5,
    },
  });

  const { page, open, request } = fixture([item]);
  await open();
  expect(
    page.queryByRole("button", { name: "Permanently remove files" }),
  ).toBeNull();
  fireEvent.click(page.getByRole("button", { name: "Restore files" }));

  const confirmation = page.getByRole("region", {
    name: "Confirm managed cleanup",
  });

  expect(confirmation.textContent).toContain("It never overwrites files.");
  fireEvent.click(
    within(confirmation).getByRole("button", {
      name: "Restore exact allocation",
    }),
  );
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith({ action: "restore", ...exact(item) }),
  );
});

it("permits confirmed per-item purge after the fixed floor with automatic expiry off", async () => {
  const item = quarantine({
    consumers: [{ threadId: "thr_settled", releasedAt: null }],
  });

  const early = quarantine({
    id: "e169fb61-4d70-41c4-8f1c-aa85b3e81956",
    purpose: "Recent output",
    quarantinedAt: Date.now(),
    purgeEligibleAt: Date.now() + MANAGED_HOLDING_MS,
  });

  const { page, open, request } = fixture([item, early]);
  await open();
  expect(
    page
      .getByRole("switch", { name: "Automatically remove quarantined files" })
      .getAttribute("aria-checked"),
  ).toBe("false");
  expect(
    page.getAllByRole("button", { name: "Permanently remove files" }),
  ).toHaveLength(1);
  expect(page.getByText(/Quarantined:/).textContent).toContain("still on disk");
  fireEvent.click(
    page.getByRole("button", { name: "Permanently remove files" }),
  );
  expect(request).not.toHaveBeenCalled();
  fireEvent.click(
    within(
      page.getByRole("region", { name: "Confirm managed cleanup" }),
    ).getByRole("button", { name: "Confirm permanent removal" }),
  );
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith({ action: "purge", ...exact(item) }),
  );
});

it("preserves the machine budget scope in a policy preview", async () => {
  const { page, open, request, state, setState } = fixture();
  setState({ ...state, policy: { ...state.policy, budgetScope: "machine" } });
  await open();
  fireEvent.click(
    page.getByRole("switch", {
      name: "Automatically remove quarantined files",
    }),
  );
  fireEvent.click(page.getByRole("button", { name: "Preview policy change" }));
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith({
      action: "policy-preview",
      policy: {
        mode: "review",
        automaticExpiry: true,
        budgetScope: "machine",
        quarantineBudgetBytes: defaultManagedPolicy.quarantineBudgetBytes,
      },
    }),
  );
});

it("retains a failed managed-policy draft and retries the preview-bound revision without changing thread retention", async () => {
  const { page, open, request, state, slot } = fixture();

  const preview = {
    digest: "b".repeat(64),
    affectedCount: 1,
    eligibleCount: 0,
    quarantinedCount: 0,
  };

  request.mockResolvedValueOnce({ ...state, preview });
  request.mockRejectedValueOnce(new Error("Policy changed; preview again"));
  request.mockResolvedValueOnce({
    ...state,
    policy: {
      ...state.policy,
      automaticExpiry: true,
      expiryEnabledAt: 100,
      revision: 1,
    },
  });
  await open();

  const toggle = page.getByRole("switch", {
    name: "Automatically remove quarantined files",
  });

  fireEvent.click(toggle);
  fireEvent.click(page.getByRole("button", { name: "Preview policy change" }));
  await page.findByRole("button", { name: "Apply managed policy" });

  const policy = {
    mode: "review",
    automaticExpiry: true,
    budgetScope: "machine",
    quarantineBudgetBytes: defaultManagedPolicy.quarantineBudgetBytes,
  };

  expect(request).toHaveBeenNthCalledWith(1, {
    action: "policy-preview",
    policy,
  });
  expect(
    page.getByText(
      /Existing quarantined files receive a new seven-day minimum/,
    ),
  ).toBeTruthy();
  fireEvent.click(page.getByRole("button", { name: "Apply managed policy" }));
  await page.findByText("Policy changed; preview again");
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  expect(
    page.getByRole("region", { name: "Confirm managed cleanup" }),
  ).toBeTruthy();
  fireEvent.click(page.getByRole("button", { name: "Apply managed policy" }));
  await waitFor(() =>
    expect(request).toHaveBeenNthCalledWith(3, {
      action: "configure",
      policy,
      expectedRevision: 0,
      previewDigest: preview.digest,
    }),
  );
  await waitFor(() =>
    expect(
      page.queryByRole("region", { name: "Confirm managed cleanup" }),
    ).toBeNull(),
  );
  expect(slot.rpcCalls.some((call) => call.method === "configure")).toBe(false);
});

it("uses the exact selected item list and digest for confirmed batch removal", async () => {
  const item = quarantine();
  const { page, open, request, state } = fixture([item]);
  request.mockResolvedValueOnce({
    ...state,
    preview: {
      digest: "c".repeat(64),
      affectedCount: 1,
      eligibleCount: 1,
      quarantinedCount: 1,
    },
  });
  await open();
  fireEvent.click(
    page.getByRole("checkbox", {
      name: `Select ${item.purpose} for permanent removal`,
    }),
  );
  fireEvent.click(
    page.getByRole("button", { name: "Preview 1 selected permanent removals" }),
  );
  await page.findByRole("region", { name: "Confirm managed cleanup" });
  expect(request).toHaveBeenNthCalledWith(1, {
    action: "purge-preview",
    items: [exact(item)],
  });
  fireEvent.click(
    page.getByRole("button", { name: "Confirm permanent removal" }),
  );
  await waitFor(() =>
    expect(request).toHaveBeenNthCalledWith(2, {
      action: "purge-batch",
      items: [exact(item)],
      previewDigest: "c".repeat(64),
    }),
  );
});

it("shows authoritative policy updates until the user starts editing", async () => {
  const { slot, page, open, state, setState } = fixture();
  await open();

  const toggle = page.getByRole("switch", {
    name: "Automatically remove quarantined files",
  });

  setState({
    ...state,
    policy: {
      ...state.policy,
      automaticExpiry: true,
      expiryEnabledAt: 100,
      revision: 1,
    },
  });
  await act(async () => {
    await slot.emitRealtime("managed-changed", null);
  });
  await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
  fireEvent.click(toggle);
  setState({
    ...state,
    policy: {
      ...state.policy,
      automaticExpiry: true,
      expiryEnabledAt: 100,
      revision: 2,
    },
  });
  await act(async () => {
    await slot.emitRealtime("managed-changed", null);
  });
  expect(toggle.getAttribute("aria-checked")).toBe("false");
});

it("ignores an earlier host response after selection changes", async () => {
  const { slot, page, read } = fixture();
  let finish: (value: ManagedState) => void = () => {};

  read.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  fireEvent.click(page.getByRole("button", { name: "Open managed cleanup" }));
  await waitFor(() => expect(read).toHaveBeenCalledTimes(1));

  const next = {
    policy: { ...defaultManagedPolicy },
    allocations: [
      allocation({ hostId: "host_other", purpose: "Other machine output" }),
    ],
    failures: [],
    preview: null,
  };

  read.mockResolvedValueOnce(next);
  slot.rerender(createElement(ManagedCleanupPanel, { hostId: "host_other" }));
  await page.findByText("Other machine output");
  await act(async () => {
    finish({ ...next, allocations: [allocation()] });
  });
  expect(page.getByText("Other machine output")).toBeTruthy();
  expect(page.queryByText("Temporary compiler output")).toBeNull();
});

it("offers renewed review for a quarantined native grant without allowing purge first", async () => {
  const item = quarantine({ reviewedAt: null });
  const { page, open, request } = fixture([item]);
  await open();
  expect(
    page.queryByRole("button", { name: "Permanently remove files" }),
  ).toBeNull();
  fireEvent.click(page.getByRole("button", { name: "Review cleanup" }));
  fireEvent.click(
    within(
      page.getByRole("region", { name: "Confirm managed cleanup" }),
    ).getByRole("button", { name: "Approve quarantine" }),
  );
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith({ action: "review", ...exact(item) }),
  );
});

it("previews changing only the quarantine scope without applying it", async () => {
  const { page, open, request } = fixture();
  await open();
  fireEvent.click(
    page.getByRole("switch", {
      name: "Separate quarantine budget per machine",
    }),
  );
  fireEvent.click(page.getByRole("button", { name: "Preview policy change" }));
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith({
      action: "policy-preview",
      policy: expect.objectContaining({
        budgetScope: "shared",
        automaticExpiry: false,
      }),
    }),
  );
  expect(request).toHaveBeenCalledTimes(1);
});
