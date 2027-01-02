// @vitest-environment jsdom
import {
  cloneElement,
  isValidElement,
  useState,
  type ReactElement,
} from "react";
import {
  act,
  cleanup,
  fireEvent,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { experimental_PluginBrowserSdk } from "@omnyo/plugin-sdk/app";
import { loadPluginApp, renderSlot } from "@omnyo/plugin-sdk/testing/app";
import type {
  AccountPoolConfig,
  AccountSummary,
  PoolStatus,
} from "./src/contracts.js";
import type { RequestTrace } from "./src/traces.js";

let app: Awaited<ReturnType<typeof loadPluginApp>>;

beforeAll(async () => {
  app = await loadPluginApp(() => import("./app"));
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

const STATUS_CACHE_KEY = "account-pool:status";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;

  const promise = new Promise<T>((next, fail) => {
    resolve = next;
    reject = fail;
  });

  return { promise, resolve, reject };
}

function measureAccountRows() {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      const handle = this.querySelector(
        'button[aria-roledescription="sortable"]',
      );

      const rows = Array.from(this.parentElement?.children ?? []);

      return new DOMRect(0, handle ? rows.indexOf(this) * 60 : 0, 600, 60);
    },
  );
}

async function keyboardMove(handle: HTMLElement, code = "ArrowDown") {
  handle.focus();
  fireEvent.keyDown(handle, { code: "Space" });
  await waitFor(() => expect(handle.getAttribute("aria-pressed")).toBe("true"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  fireEvent.keyDown(document, { code });
}

function account(overrides: Partial<AccountSummary> = {}): AccountSummary {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    provider: "claude",
    kind: overrides.provider === "codex" ? "oauth" : "api-key",
    label: "person@example.com",
    email: "person@example.com",
    accountUuid: null,
    subscriptionType: "Max",
    rateLimitTier: "default_claude_max_5x",
    enabled: true,
    priority: 100,
    createdAt: 1,
    lastUsedAt: 2,
    lastUsedHostId: "host-one",
    lastUsedHostName: "bee",
    fiveHourUtilization: 0.21,
    fiveHourResetAt: null,
    fiveHourStatus: null,
    sevenDayUtilization: null,
    sevenDayResetAt: null,
    sevenDayStatus: null,
    representativeClaim: null,
    familyWeekly: {
      fable: null,
      sonnet: null,
      opus: null,
      haiku: null,
      other: null,
    },
    limitWindows: [],
    extraUsage: null,
    usageRestriction: null,
    observedAt: 1,
    heldUntil: null,
    error: null,
    incompatibleModels: [],
    modelCatalog: null,
    composerPredictionsDisabled: null,
    inFlight: 0,
    status: "ready",
    ...overrides,
  };
}

function status(accounts: AccountSummary[] = [account()]): PoolStatus {
  return {
    route: "/api/v1/plugins/account-pool/http",
    enabledAccountCount: accounts.filter((item) => item.enabled).length,
    inFlight: 2,
    accepting: true,
    hosts: [
      { hostId: "host-one", hostName: "bee", mintedAt: 1, lastUsedAt: 2 },
    ],
    accounts,
    routing: { claude: true, codex: true },
    parent: null,
  };
}

function config(overrides: Partial<AccountPoolConfig> = {}): AccountPoolConfig {
  return {
    anthropicUpstreamBaseUrl: "https://api.anthropic.com",
    codexUpstreamBaseUrl: "https://chatgpt.com/backend-api/codex",
    switchThreshold: 0.98,
    parentMode: "proxy",
    ...overrides,
  };
}

const emptyMachines = {
  system: { config: vi.fn().mockResolvedValue({ primaryHostId: null }) },
  hosts: { list: async () => [] },
};

function render(
  accounts = [account()],
  extraRpc: Record<string, () => object | null | Promise<object | null>> = {},
  copyToClipboard?: () => Promise<boolean>,
) {
  return renderSlot(
    app.settingsSections[0]!,
    {},
    {
      rpc: {
        "status.get": () => status(accounts),
        "config.get": () => config(),
        ...extraRpc,
      },
      openUrl: () => true,
      sdk: emptyMachines,
      experimental_copyToClipboard: copyToClipboard,
    },
  );
}

type UsageLimits = experimental_PluginBrowserSdk["system"]["usageLimits"];

function FakeSignIn({
  machines,
  trigger,
  onOpenChange,
  onSignedIn,
}: {
  machines: readonly { id: string }[];
  trigger: ReactElement;
  onOpenChange: (open: boolean) => void;
  onSignedIn: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);

  const change = (next: boolean) => {
    setOpen(next);
    onOpenChange(next);
  };

  if (!isValidElement<{ onClick: () => void }>(trigger))
    throw new Error("Missing sign-in button");

  return (
    <>
      {cloneElement(trigger, { onClick: () => change(true) })}
      {open ? (
        <>
          {machines.map(({ id }) => (
            <button
              key={id}
              onClick={() => {
                onSignedIn(id);
                change(false);
              }}
            >
              Approve {id}
            </button>
          ))}
          <button onClick={() => change(false)}>Cancel approval</button>
        </>
      ) : null}
    </>
  );
}

function renderAntigravity(
  usageLimits: UsageLimits,
  list = vi.fn().mockResolvedValue([machine("Mac"), machine("Linux")]),
) {
  return renderSlot(
    app.settingsSections[0]!,
    {
      experimental_AntigravityAccountDialog: FakeSignIn,
    },
    {
      rpc: { "status.get": () => status([]), "config.get": () => config() },
      sdk: {
        hosts: { list },
        system: { ...emptyMachines.system, usageLimits },
        providers: {
          claudeProfiles: {
            list: async () => ({
              action: "list",
              supported: false,
              defaultSelection: { kind: "unprofiled" },
              profiles: [],
            }),
          },
        },
      },
    },
  );
}

function machine(name: string) {
  return {
    id: name.toLowerCase(),
    name,
    type: "persistent",
    status: "connected",
    lifecycle: { phase: "active" },
    availability: "available",
    executionEnabled: true,
    sharing: { audience: "personal" },
  };
}

const quota: Awaited<ReturnType<UsageLimits>> = {
  "acp-antigravity": {
    accountEmail: null,
    planLabel: null,
    status: "ok",
    windows: [
      {
        label: "Gemini Models · Weekly",
        usedPercent: 73,
        resetsAt: "2026-01-01T00:00:00Z",
      },
      {
        label: "Gemini Models · Five Hour",
        usedPercent: 99.98,
        resetsAt: null,
      },
    ],
  },
};

it("lists every machine, probing only connected, active personal execution hosts", async () => {
  const usageLimits = vi.fn<UsageLimits>(async (args) => {
    if (args?.hostId === "linux") throw new Error("private diagnostic");

    return quota;
  });

  const list = vi
    .fn()
    .mockResolvedValue([
      machine("Mac"),
      machine("Linux"),
      { ...machine("Laptop"), status: "disconnected" },
      { ...machine("Studio"), availability: "away" },
      { ...machine("PC"), executionEnabled: false },
      { ...machine("Work"), sharing: { audience: "workspace" } },
      { ...machine("Old"), lifecycle: { phase: "removing" } },
    ]);

  const slot = renderAntigravity(usageLimits, list);

  const panel = within(
    await slot.findByRole("region", { name: "Antigravity" }),
  );

  expect(await panel.findByText("27% left")).toBeTruthy();
  expect(panel.getByText("<0.1% left")).toBeTruthy();
  expect(panel.getByText(/Resets/)).toBeTruthy();

  for (const label of [
    "Signed in",
    "Sign-in and quota unavailable",
    "Laptop",
    "Offline",
    "Away",
    "Execution disabled",
    "Personal machines only",
    "Inactive",
  ])
    expect(panel.getByText(label)).toBeTruthy();
  expect(slot.queryByText(/private diagnostic/)).toBeNull();
  expect(usageLimits).toHaveBeenCalledTimes(2);

  for (const hostId of ["mac", "linux"])
    expect(usageLimits).toHaveBeenCalledWith({
      providerId: "acp-antigravity",
      hostId,
      refresh: true,
      signal: expect.any(AbortSignal),
    });
  list.mockResolvedValue([{ ...machine("Mac"), status: "disconnected" }]);
  fireEvent.click(panel.getByRole("button", { name: "Refresh Antigravity" }));
  await waitFor(() => expect(panel.queryByText("27% left")).toBeNull());
  expect(panel.queryByText("Linux")).toBeNull();
  expect(usageLimits).toHaveBeenCalledTimes(2);
});

it("offers Add account for machines needing approval and leaves existing logins alone", async () => {
  const usageLimits = vi.fn<UsageLimits>(async (args) =>
    args?.hostId === "mac"
      ? quota
      : { "acp-antigravity": { status: "unauthenticated" } },
  );

  const slot = renderAntigravity(
    usageLimits,
    vi
      .fn()
      .mockResolvedValue([
        machine("Mac"),
        machine("Linux"),
        machine("Pro"),
        { ...machine("Old"), status: "disconnected" },
      ]),
  );

  const panel = within(
    await slot.findByRole("region", { name: "Antigravity" }),
  );

  await panel.findByText("27% left");
  fireEvent.click(panel.getByRole("button", { name: "Add account" }));
  expect(panel.getByText("Approve linux")).toBeTruthy();
  expect(panel.getByText("Approve pro")).toBeTruthy();
  expect(panel.queryByText("Approve mac")).toBeNull();
  expect(panel.queryByText("Approve old")).toBeNull();
});

it("signs in on the selected machine and refreshes quota after approval", async () => {
  let authorized = false;

  const usageLimits = vi.fn<UsageLimits>(async (args) =>
    args?.hostId === "linux" && authorized
      ? quota
      : {
          "acp-antigravity": {
            status: args?.hostId === "linux" ? "unauthenticated" : "expired",
          },
        },
  );

  const slot = renderAntigravity(usageLimits);

  const signIn = () =>
    slot.findByRole("button", { name: "Sign in to Antigravity on Linux" });

  fireEvent.click(await signIn());
  expect(
    slot
      .getByRole("button", { name: "Sign in to Antigravity on Mac" })
      .hasAttribute("disabled"),
  ).toBe(true);
  fireEvent.click(slot.getByText("Cancel approval"));
  fireEvent.click(await signIn());
  authorized = true;
  fireEvent.click(slot.getByText("Approve linux"));
  expect(await slot.findByText("27% left")).toBeTruthy();
  expect(slot.getByText("Sign-in expired")).toBeTruthy();
  expect(slot.queryByText("Signed out")).toBeNull();
});

it("explains an unavailable Windows session without offering another sign-in", async () => {
  const slot = renderAntigravity(
    vi.fn().mockResolvedValue({
      "acp-antigravity": {
        status: "error",
        reason: "interactive_session_required",
        message: "private diagnostic",
      },
    }),
    vi.fn().mockResolvedValue([machine("Windows")]),
  );

  expect(
    await slot.findByText("Requires an interactive Windows session"),
  ).toBeTruthy();
  expect(slot.queryByText(/private diagnostic/)).toBeNull();
  expect(
    slot.queryByRole("button", { name: "Sign in to Antigravity on Windows" }),
  ).toBeNull();

  const panel = within(slot.getByRole("region", { name: "Antigravity" }));
  expect(
    panel.getByRole("button", { name: "Add account" }).hasAttribute("disabled"),
  ).toBe(true);
});

it("enables another sign-in if the current machine disconnects", async () => {
  const usageLimits = vi
    .fn<UsageLimits>()
    .mockResolvedValue({ "acp-antigravity": { status: "unauthenticated" } });

  const list = vi.fn().mockResolvedValue([machine("Mac"), machine("Linux")]);
  const slot = renderAntigravity(usageLimits, list);
  fireEvent.click(
    await slot.findByRole("button", {
      name: "Sign in to Antigravity on Linux",
    }),
  );
  expect(slot.getByText("Approve linux")).toBeTruthy();
  list.mockResolvedValue([
    machine("Mac"),
    { ...machine("Linux"), status: "disconnected" },
  ]);
  fireEvent(document, new Event("visibilitychange"));
  await waitFor(() => expect(slot.queryByText("Approve linux")).toBeNull());
  expect(
    slot
      .getByRole("button", { name: "Sign in to Antigravity on Mac" })
      .hasAttribute("disabled"),
  ).toBe(false);
});

it("refreshes on return to the page and distinguishes verified sign-in from quota errors", async () => {
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);

  const usageLimits = vi.fn().mockResolvedValue({
    "acp-antigravity": {
      status: "error",
      signedIn: true,
      message: "private diagnostic",
    },
  });

  const slot = renderAntigravity(
    usageLimits,
    vi.fn().mockResolvedValue([machine("Mac")]),
  );

  expect(await slot.findByText("Signed in · Quota unavailable")).toBeTruthy();
  expect(slot.queryByText(/private diagnostic/)).toBeNull();
  hidden.mockReturnValue(true);
  fireEvent(document, new Event("visibilitychange"));
  expect(usageLimits).toHaveBeenCalledTimes(1);
  hidden.mockReturnValue(false);
  usageLimits.mockResolvedValue(quota);
  fireEvent(document, new Event("visibilitychange"));
  expect(await slot.findByText("27% left")).toBeTruthy();
  expect(usageLimits).toHaveBeenCalledTimes(2);
});

it("refreshes quota every minute without polling during a Google challenge", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

  try {
    const usageLimits = vi
      .fn<UsageLimits>()
      .mockResolvedValueOnce(quota)
      .mockResolvedValue({ "acp-antigravity": { status: "unauthenticated" } });

    const list = vi.fn().mockResolvedValue([machine("Mac")]);
    const slot = renderAntigravity(usageLimits, list);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(slot.getByText("27% left")).toBeTruthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    fireEvent.click(
      slot.getByRole("button", { name: "Sign in to Antigravity on Mac" }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(usageLimits).toHaveBeenCalledTimes(2);
    expect(slot.getByText("Approve mac")).toBeTruthy();
    slot.unmount();
    const calls = list.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(list).toHaveBeenCalledTimes(calls);
  } finally {
    vi.useRealTimers();
  }
});

async function openAddMenu(
  slot: ReturnType<typeof render>,
  provider: "Claude" | "Codex",
) {
  const section = await slot.findByRole("region", { name: provider });

  const trigger = within(section).getByRole("button", {
    name: "More account options",
  });

  if (window.matchMedia?.("(max-width: 767px)").matches)
    fireEvent.click(trigger);
  else fireEvent.pointerDown(trigger);
}

async function addAccount(
  slot: ReturnType<typeof render>,
  provider: "Claude" | "Codex",
) {
  const section = await slot.findByRole("region", { name: provider });
  fireEvent.click(within(section).getByRole("button", { name: "Add account" }));
}

describe("Account Pool parent banner", () => {
  const PARENT_URL = "http://127.0.0.1:25231/api/v1/plugins/account-pool/http";

  function renderWithParent(parent: PoolStatus["parent"]) {
    return renderSlot(
      app.settingsSections[0]!,
      {},
      {
        rpc: {
          "status.get": () => ({ ...status(), parent }),
          "config.get": () => config(),
        },
        openUrl: () => true,
        sdk: emptyMachines,
      },
    );
  }

  it("says nothing about a parent when this server has none", async () => {
    const slot = renderWithParent(null);
    expect(await slot.findByText("person@example.com")).toBeTruthy();
    expect(slot.queryByText(/Account Pooler available/i)).toBeNull();
  });

  it("invites pooling through the parent while isolated, without leaking the api path", async () => {
    const slot = renderWithParent({
      baseUrl: PARENT_URL,
      mode: "isolate",
      availability: { claude: true, codex: true },
    });

    expect(
      await slot.findByText("Parent Account Pooler available"),
    ).toBeTruthy();
    expect(
      slot.getByText(/started from a thread on 127\.0\.0\.1:25231/),
    ).toBeTruthy();
    expect(slot.queryByText(/api\/v1\/plugins/)).toBeNull();
  });

  it("names both providers and says local accounts go unused while proxying", async () => {
    const slot = renderWithParent({
      baseUrl: PARENT_URL,
      mode: "proxy",
      availability: { claude: true, codex: true },
    });

    expect(
      await slot.findByText("Using the parent Account Pooler"),
    ).toBeTruthy();
    expect(
      slot.getByText(
        /Claude and Codex requests are sent to the pool on 127\.0\.0\.1:25231\. Accounts on this server are not used/,
      ),
    ).toBeTruthy();
  });

  it("calls out a provider the parent cannot serve", async () => {
    const slot = renderWithParent({
      baseUrl: PARENT_URL,
      mode: "proxy",
      availability: { claude: true, codex: false },
    });

    expect(
      await slot.findByText(
        /Claude requests are sent to the pool on .*Codex has no accounts there, so those requests fall back/,
      ),
    ).toBeTruthy();
  });

  it("says nothing is routed when the parent has no accounts at all", async () => {
    const slot = renderWithParent({
      baseUrl: PARENT_URL,
      mode: "proxy",
      availability: { claude: false, codex: false },
    });

    expect(
      await slot.findByText(/has no accounts available right now/),
    ).toBeTruthy();
  });
});

describe("Account Pool request traces", () => {
  it("only loads on demand and separates request attempts from reviews", async () => {
    const startedAt = Date.UTC(2026, 11, 26);

    const traces: RequestTrace[] = [
      {
        id: "retry",
        startedAt,
        kind: "request",
        events: [
          { kind: "attempt", elapsedMs: 0, attempt: 1 },
          { kind: "headers", elapsedMs: 5, attempt: 1, httpStatus: 429 },
          { kind: "pool-discard", elapsedMs: 6, attempt: 1 },
          { kind: "pool-retry", elapsedMs: 7, attempt: 2 },
          { kind: "headers", elapsedMs: 8, attempt: 2, httpStatus: 200 },
          { kind: "client-abort", elapsedMs: 35, attempt: 2 },
        ],
      },
      {
        id: "reader",
        startedAt,
        kind: "request",
        events: [{ kind: "client-cancel", elapsedMs: 2, attempt: 1 }],
      },
      {
        id: "timeout",
        startedAt,
        kind: "review",
        events: [
          { kind: "review-start", elapsedMs: 0, attempt: 0 },
          { kind: "timed-out", elapsedMs: 30_000, attempt: 0 },
        ],
      },
      {
        id: "complete",
        startedAt,
        kind: "request",
        events: [{ kind: "stream-end", elapsedMs: 12, attempt: 1 }],
      },
    ];

    const list = vi.fn().mockResolvedValue({ traces, storageErrors: 0 });
    const slot = render([], { "traces.list": list });

    const panel = within(
      await slot.findByRole("region", { name: "Request traces" }),
    );

    expect(list).not.toHaveBeenCalled();
    fireEvent.click(panel.getByRole("button", { name: "Request traces" }));
    const rows = await panel.findByRole("list", { name: "Recent traces" });
    expect(slot.rpcCalls).toContainEqual({
      method: "traces.list",
      input: null,
    });
    expect(rows.children).toHaveLength(3);
    expect(rows.children[0]?.textContent).toMatch(
      /HTTP 429.*Pool discarded the response.*Pool retried.*Attempt 2.*\+35 ms.*Client request aborted/,
    );
    expect(rows.children[1]?.textContent).toContain(
      "Response reader cancelled",
    );
    expect(rows.children[2]?.textContent).toContain("+30000 ms");
    expect(rows.children[2]?.textContent).not.toContain("Attempt");
    expect(panel.queryByText("Stream ended")).toBeNull();

    fireEvent.click(panel.getByRole("radio", { name: "Reviews" }));
    expect(panel.getByText("Review timed out")).toBeTruthy();
    expect(panel.queryByText("Client request aborted")).toBeNull();
    fireEvent.click(panel.getByRole("radio", { name: "All" }));
    expect(panel.getByText("Stream ended")).toBeTruthy();
    expect(list).toHaveBeenCalledTimes(1);

    list.mockResolvedValueOnce({ traces: [], storageErrors: 1 });
    fireEvent.click(panel.getByRole("button", { name: "Refresh" }));
    expect(await panel.findByText(/Some traces may be missing/)).toBeTruthy();
    expect(panel.getByText(/No recent traces/)).toBeTruthy();
    expect(panel.queryByText("Stream ended")).toBeNull();
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("keeps RPC errors out of the timeline and lets the owner retry", async () => {
    const list = vi
      .fn()
      .mockRejectedValueOnce(new Error("private diagnostic detail"))
      .mockResolvedValueOnce({ traces: [], storageErrors: 0 });

    const slot = render([], { "traces.list": list });
    fireEvent.click(
      await slot.findByRole("button", { name: "Request traces" }),
    );
    expect(await slot.findByText(/Couldn’t load traces/)).toBeTruthy();
    expect(slot.queryByText(/private diagnostic detail/)).toBeNull();
    fireEvent.click(slot.getByRole("button", { name: "Refresh" }));
    expect(await slot.findByText(/No recent traces/)).toBeTruthy();
  });

  it("hides traces when the owner check fails", async () => {
    const slot = render([], {
      "config.get": () => {
        throw new Error("Owner access required");
      },
    });

    expect(await slot.findByText("Owner access required")).toBeTruthy();
    expect(slot.queryByText("Request traces")).toBeNull();
    expect(slot.rpcCalls.some((call) => call.method === "traces.list")).toBe(
      false,
    );
  });
});

describe("Account Pool settings", () => {
  it("renders cached accounts as refreshing until live status arrives, then caches it", async () => {
    window.localStorage.setItem(
      STATUS_CACHE_KEY,
      JSON.stringify(status([account({ fiveHourUtilization: 0.21 })])),
    );
    const live = deferred<PoolStatus>();
    const slot = render([], { "status.get": () => live.promise });
    expect(slot.getByText("person@example.com")).toBeTruthy();
    expect(slot.getByText("79% left")).toBeTruthy();
    expect(slot.getByText("refreshing usage…")).toBeTruthy();
    expect(slot.getByText(/· refreshing…$/)).toBeTruthy();
    expect(slot.queryByText("Loading…")).toBeNull();
    expect(slot.queryByText("No accounts in the pool")).toBeNull();
    live.resolve(status([account({ fiveHourUtilization: 0.6 })]));
    expect(await slot.findByText("40% left")).toBeTruthy();
    expect(slot.queryByText("refreshing usage…")).toBeNull();
    expect(slot.queryByText(/· refreshing…$/)).toBeNull();

    const cached = JSON.parse(
      window.localStorage.getItem(STATUS_CACHE_KEY) ?? "null",
    ) as PoolStatus;

    expect(cached.accounts[0]?.fiveHourUtilization).toBe(0.6);
  });

  it("ignores a malformed status cache and shows the loading state", async () => {
    window.localStorage.setItem(STATUS_CACHE_KEY, '{"accounts":"nope"}');
    const live = deferred<PoolStatus>();
    const slot = render([], { "status.get": () => live.promise });
    expect(slot.getAllByText("Loading…")).toHaveLength(2);
    live.resolve(status());
    expect(await slot.findByText("person@example.com")).toBeTruthy();
  });

  it("marks a row as refreshing while its usage refresh is in flight", async () => {
    const refresh = deferred<{ account: null }>();

    const slot = render([account()], {
      "account.refreshUsage": () => refresh.promise,
    });

    fireEvent.pointerDown(
      await slot.findByRole("button", { name: "person@example.com actions" }),
    );
    fireEvent.click(await slot.findByText("Refresh usage"));
    expect(await slot.findByText("refreshing usage…")).toBeTruthy();
    refresh.resolve({ account: null });
    await waitFor(() =>
      expect(slot.queryByText("refreshing usage…")).toBeNull(),
    );
  });

  it("renders fixed quota slots with missing buckets as em dashes", async () => {
    const slot = render();
    expect(await slot.findByText("person@example.com")).toBeTruthy();
    expect(slot.getByText("5H")).toBeTruthy();
    expect(slot.getByText("7D")).toBeTruthy();
    expect(slot.getByText("FABLE")).toBeTruthy();
    expect(slot.getAllByText("—")).toHaveLength(2);
    expect(
      slot.getByText("Hub accepting · 2 in flight · used by bee"),
    ).toBeTruthy();
  });

  it("keeps the quota slots visible at mobile widths", async () => {
    const slot = render();
    const group = (await slot.findByText("5H")).parentElement?.parentElement;
    expect(group).toBeTruthy();
    expect(group?.className).not.toMatch(/(^|\s)hidden(\s|$)/u);
  });

  it("renders only the windows a Codex account reports and no Fable slot", async () => {
    const blockingResetAt = Date.now() + 6 * 24 * 60 * 60 * 1_000;

    const slot = render([
      account({
        id: "22222222-2222-4222-8222-222222222222",
        provider: "codex",
        label: "pro@example.com",
        codexAccountId: "chatgpt-account",
        status: "exhausted",
        fiveHourUtilization: 0.25,
        fiveHourResetAt: Date.now() + 60 * 60 * 1_000,
        limitWindows: [
          {
            slot: "primary",
            windowMinutes: 10_080,
            utilization: 1,
            resetAt: blockingResetAt,
            status: "rejected",
            observedAt: 1,
            source: "usage",
          },
        ],
      }),
    ]);

    expect(await slot.findByText("pro@example.com")).toBeTruthy();
    expect(slot.getByText("7D")).toBeTruthy();
    expect(slot.getByText("0% left").className).toContain(
      "text-destructive-text",
    );
    expect(slot.queryByText("5H")).toBeNull();
    expect(slot.queryByText("FABLE")).toBeNull();
    expect(
      slot.getByText(
        `Exhausted · resets ${new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(blockingResetAt)}`,
      ),
    ).toBeTruthy();
    fireEvent.click(
      await slot.findByRole("button", { name: "Open pro@example.com details" }),
    );
    expect(await slot.findByText("Weekly")).toBeTruthy();
    expect(slot.queryByText("5 hour")).toBeNull();
    expect(slot.queryByText("7 day")).toBeNull();
  });

  it.each([
    {
      action: "Disable",
      method: "account.disable",
      input: { id: account().id },
    },
    {
      action: "Refresh usage",
      method: "account.refreshUsage",
      input: { accountId: account().id },
    },
  ])(
    "dispatches $action to its RPC contract",
    async ({ action, method, input }) => {
      const slot = render([account()], {
        [method]: () => ({ account: null }),
      });

      fireEvent.pointerDown(
        await slot.findByRole("button", { name: "person@example.com actions" }),
      );
      fireEvent.click(await slot.findByText(action));
      expect(slot.rpcCalls).toContainEqual({ method, input });
    },
  );

  it("confirms Remove before dispatching its RPC contract", async () => {
    const slot = render([account()], {
      "account.remove": () => ({ removed: true }),
    });

    fireEvent.pointerDown(
      await slot.findByRole("button", { name: "person@example.com actions" }),
    );
    fireEvent.click(await slot.findByText("Remove"));
    expect(await slot.findByText("Remove person@example.com?")).toBeTruthy();
    expect(slot.rpcCalls.some((call) => call.method === "account.remove")).toBe(
      false,
    );
    fireEvent.click(slot.getByRole("button", { name: "Remove" }));
    expect(slot.rpcCalls).toContainEqual({
      method: "account.remove",
      input: { id: account().id },
    });
  });

  it("opens Claude sign-in and adoption from the Claude section", async () => {
    const slot = render([]);
    expect(slot.queryByRole("heading", { name: "Claude accounts" })).toBeNull();
    expect(slot.queryByLabelText("Claude account name")).toBeNull();

    await addAccount(slot, "Claude");

    const signIn = await slot.findByRole("dialog", {
      name: "Sign in to Claude",
    });

    expect(within(signIn).queryByRole("combobox")).toBeNull();
    fireEvent.click(within(signIn).getByRole("button", { name: "Cancel" }));

    await openAddMenu(slot, "Claude");
    fireEvent.click(
      await slot.findByRole("menuitem", {
        name: "Use existing Claude sign-in",
      }),
    );

    const adopt = await slot.findByRole("dialog", {
      name: "Use existing Claude sign-in",
    });

    expect(within(adopt).queryByRole("combobox")).toBeNull();
  });

  it.each([
    { section: "Claude", vendor: "Anthropic", provider: "claude" },
    { section: "Codex", vendor: "OpenAI", provider: "codex" },
  ] as const)(
    "saves a key from the $section menu",
    async ({ section, vendor, provider }) => {
      const slot = render([], {
        "account.add": () => account({ provider, kind: "api-key" }),
      });

      await openAddMenu(slot, section);
      fireEvent.click(
        await slot.findByRole("menuitem", { name: "Add API key" }),
      );

      const dialog = await slot.findByRole("dialog", {
        name: `Add an ${vendor} API key`,
      });

      const input = within(dialog).getByLabelText(`${vendor} API key`);
      expect(input.getAttribute("type")).toBe("password");
      fireEvent.change(input, { target: { value: "fixture-key" } });
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Add API key" }),
      );

      await waitFor(() =>
        expect(slot.rpcCalls).toContainEqual({
          method: "account.add",
          input: {
            provider,
            apiKey: "fixture-key",
            label: null,
            priority: 100,
          },
        }),
      );
    },
  );

  it("keeps the retired Claude account visible with recovery and removal", async () => {
    const slot = render([
      account({ kind: "oauth", enabled: false, status: "disabled" }),
    ]);

    fireEvent.click(
      await slot.findByRole("button", {
        name: "Open person@example.com details",
      }),
    );

    const dialog = await slot.findByRole("dialog", {
      name: "person@example.com",
    });

    expect(dialog.textContent).toContain("Sign in directly in Claude Code");
    expect(slot.queryByRole("button", { name: "Sign in again" })).toBeNull();
    expect(
      slot.getByRole("button", { name: "Enable" }).hasAttribute("disabled"),
    ).toBe(true);
    expect(slot.getByRole("button", { name: "Remove" })).toBeTruthy();
  });

  it("shows a Codex re-login start failure before an authorization URL exists", async () => {
    const message = "Account no longer exists.";

    const slot = render([account({ provider: "codex", label: "Existing" })], {
      "codexLogin.start": () => {
        throw new Error(message);
      },
    });

    fireEvent.pointerDown(
      await slot.findByRole("button", { name: "Existing actions" }),
    );
    fireEvent.click(await slot.findByText("Sign in again…"));

    const dialog = await slot.findByRole("dialog", {
      name: "Sign in again to Existing",
    });

    await waitFor(() => expect(dialog.textContent).toContain(message));
    expect(slot.getByRole("button", { name: "Start again" })).toBeTruthy();
  });

  it("persists provider routing from the section switch", async () => {
    const slot = render([account()], {
      "routing.set": () => ({ provider: "claude", enabled: false }),
    });

    fireEvent.click(
      await slot.findByRole("switch", { name: "Route Claude threads" }),
    );
    await waitFor(() =>
      expect(slot.rpcCalls).toContainEqual({
        method: "routing.set",
        input: { provider: "claude", enabled: false },
      }),
    );
  });

  it("edits Advanced config fields and shows URL validation inline", async () => {
    const nextConfig = config({
      anthropicUpstreamBaseUrl: "https://proxy.example.com",
    });

    const slot = render([account()], {
      "config.set": () => nextConfig,
    });

    fireEvent.click(await slot.findByRole("button", { name: "Advanced" }));
    const anthropic = await slot.findByLabelText("Anthropic upstream base URL");

    if (!(anthropic instanceof HTMLInputElement)) {
      throw new Error("Expected the Anthropic config field to be an input.");
    }

    await waitFor(() =>
      expect(anthropic.value).toBe("https://api.anthropic.com"),
    );
    expect(slot.getByLabelText("Codex upstream base URL")).toBeTruthy();
    expect(slot.getByLabelText("Quota switch threshold")).toBeTruthy();

    fireEvent.change(anthropic, { target: { value: "ftp://invalid.example" } });
    fireEvent.blur(anthropic);
    expect(await slot.findByText("Must be an HTTP or HTTPS URL.")).toBeTruthy();
    expect(slot.rpcCalls.some((call) => call.method === "config.set")).toBe(
      false,
    );

    fireEvent.change(anthropic, {
      target: { value: "https://proxy.example.com" },
    });
    fireEvent.blur(anthropic);
    await waitFor(() =>
      expect(slot.rpcCalls).toContainEqual({
        method: "config.set",
        input: { anthropicUpstreamBaseUrl: "https://proxy.example.com" },
      }),
    );
  });

  it("shows every observed family bucket in the detail dialog", async () => {
    const fable = {
      utilization: 0.91,
      resetAt: Date.now() + 3_600_000,
      status: null,
      observedAt: 1,
      source: "usage" as const,
    };

    const slot = render([
      account({
        familyWeekly: {
          fable,
          sonnet: null,
          opus: { ...fable, utilization: 0.2 },
          haiku: null,
          other: null,
        },
      }),
    ]);

    fireEvent.click(
      await slot.findByRole("button", {
        name: "Open person@example.com details",
      }),
    );
    expect(await slot.findByText("Fable 7 day")).toBeTruthy();
    expect(slot.getByText("Opus 7 day")).toBeTruthy();
  });

  it("shows the email beside a display-name label in the row and detail dialog", async () => {
    const slot = render([
      account({ label: "Person Example", email: "person@example.com" }),
      account({
        id: "22222222-2222-4222-8222-222222222222",
        label: "Claude API key",
        email: null,
      }),
    ]);

    expect(await slot.findByText("Person Example")).toBeTruthy();
    expect(slot.getAllByText("person@example.com")).toHaveLength(1);
    fireEvent.click(
      slot.getByRole("button", { name: "Open Person Example details" }),
    );
    expect(await slot.findByText("Email")).toBeTruthy();
    expect(slot.getAllByText("person@example.com")).toHaveLength(2);
  });

  function codexLoginStart() {
    return {
      sessionId: "33333333-3333-4333-8333-333333333333",
      verificationUri: "https://auth.openai.com/codex/device",
      userCode: "ABCD-1234",
      expiresAt: Date.now() + 600_000,
      intervalMs: 60_000,
    };
  }

  function mockCompactViewport(matches: boolean) {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(max-width: 767px)" && matches,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }));
  }

  it("names the sign-in dialog once and keeps the step instructions", async () => {
    const slot = render([], { "codexLogin.start": codexLoginStart });
    await addAccount(slot, "Codex");

    const dialog = await slot.findByRole("dialog", {
      name: "Sign in to Codex",
    });

    expect(
      slot.getAllByRole("heading", { name: "Sign in to Codex" }),
    ).toHaveLength(1);
    expect(dialog.textContent).toContain(
      "Open the verification page, sign in to ChatGPT, and enter this code.",
    );
    expect(
      (await slot.findByLabelText("Codex user code")).textContent,
    ).toContain("ABCD-1234");
    expect(slot.queryByRole("button", { name: "Cancel" })).toBeNull();
  });

  it.each([false, true])(
    "cancels the pending sign-in from the header close with compact viewport %s",
    async (compact) => {
      mockCompactViewport(compact);

      const slot = render([], {
        "codexLogin.start": codexLoginStart,
        "codexLogin.poll": () => ({ status: "pending" }),
        "codexLogin.cancel": () => ({ cancelled: true }),
      });

      await addAccount(slot, "Codex");
      await slot.findByRole("dialog", { name: "Sign in to Codex" });
      fireEvent.click(slot.getByRole("button", { name: "Close" }));
      await waitFor(() =>
        expect(slot.rpcCalls).toContainEqual({
          method: "codexLogin.cancel",
          input: { sessionId: codexLoginStart().sessionId },
        }),
      );
      await waitFor(() =>
        expect(slot.queryByRole("dialog", { name: "Sign in to Codex" })).toBe(
          null,
        ),
      );

      const polls = () =>
        slot.rpcCalls.filter((call) => call.method === "codexLogin.poll")
          .length;

      const settled = polls();
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(polls()).toBe(settled);
    },
  );

  it("does not claim success when copying the device code fails", async () => {
    const copy = deferred<boolean>();

    const slot = render(
      [],
      { "codexLogin.start": codexLoginStart },
      () => copy.promise,
    );

    await addAccount(slot, "Codex");

    const button = await slot.findByRole("button", {
      name: "Copy Codex sign-in code",
    });

    fireEvent.click(button);
    expect(slot.inspection.experimental_clipboardWrites).toEqual([
      { text: "ABCD-1234" },
    ]);
    await act(async () => copy.resolve(false));
    expect(window.getSelection()?.toString()).toBe("ABCD-1234");
    expect(slot.queryByText("Sign-in code copied")).toBeNull();
    expect(button.querySelector('[data-icon="Check"]')).toBeNull();
  });

  it("does not claim success when copying the authorization URL fails", async () => {
    const copy = deferred<boolean>();

    const slot = render(
      [],
      { "codexLogin.start": codexLoginStart },
      () => copy.promise,
    );

    await addAccount(slot, "Codex");

    const button = await slot.findByRole("button", {
      name: "Copy Codex authorization URL",
    });

    fireEvent.click(button);
    expect(slot.inspection.experimental_clipboardWrites).toEqual([
      { text: "https://auth.openai.com/codex/device" },
    ]);
    await act(async () => copy.resolve(false));

    const input = slot.getByRole("textbox", {
      name: "Codex authorization URL",
    }) as HTMLInputElement;

    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(input.value.length);
    expect(button.textContent).not.toContain("Copied");
    expect(slot.queryByText("Authorization URL copied")).toBeNull();
  });

  it("keeps polling and the close action working after copying the code", async () => {
    const copy = deferred<boolean>();

    const slot = render(
      [],
      {
        "codexLogin.start": codexLoginStart,
        "codexLogin.poll": () => ({ status: "pending" }),
        "codexLogin.cancel": () => ({ cancelled: true }),
      },
      () => copy.promise,
    );

    await addAccount(slot, "Codex");
    fireEvent.click(
      await slot.findByRole("button", { name: "Copy Codex sign-in code" }),
    );
    expect(slot.inspection.experimental_clipboardWrites).toEqual([
      { text: "ABCD-1234" },
    ]);
    await act(async () => copy.resolve(true));
    expect(
      (await slot.findByRole("dialog", { name: "Sign in to Codex" }))
        .textContent,
    ).toContain("Waiting for you to authorize");
    fireEvent.click(slot.getByRole("button", { name: "Close" }));
    await waitFor(() =>
      expect(slot.rpcCalls).toContainEqual({
        method: "codexLogin.cancel",
        input: { sessionId: codexLoginStart().sessionId },
      }),
    );
  });

  it("finishes re-login across countdown ticks and a pending poll", async () => {
    const existing = account({ provider: "codex", label: "Existing" });
    const first = deferred<{ status: "pending" }>();

    const poll = vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValue({ status: "complete", account: existing });

    const slot = render([existing], {
      "codexLogin.start": () => ({ ...codexLoginStart(), intervalMs: 5_000 }),
      "codexLogin.poll": poll,
    });

    fireEvent.pointerDown(
      await slot.findByRole("button", { name: "Existing actions" }),
    );
    const signIn = await slot.findByText("Sign in again…");
    vi.useFakeTimers();

    try {
      await act(async () => {
        fireEvent.click(signIn);
      });

      const advance = (ms: number) =>
        act(async () => {
          await vi.advanceTimersByTimeAsync(ms);
        });

      for (let tick = 0; tick < 6; tick++) await advance(1_000);
      expect(poll).toHaveBeenCalledTimes(1);
      await act(async () => first.resolve({ status: "pending" }));

      for (let tick = 0; tick < 5; tick++) await advance(1_000);
      expect(slot.getByText("Signed in again to Existing")).toBeTruthy();
      await advance(5_000);
      expect(poll).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("offers a restart if the login status request throws", async () => {
    const slot = render([], {
      "codexLogin.start": () => ({ ...codexLoginStart(), intervalMs: 1 }),
      "codexLogin.poll": () => {
        throw new Error("Connection interrupted");
      },
    });

    await addAccount(slot, "Codex");
    expect(
      await slot.findByRole("button", { name: "Start again" }),
    ).toBeTruthy();
    expect(slot.queryByText(/Waiting for you to authorize/)).toBeNull();
  });

  it("offers a fresh Codex login after device-code polling fails", async () => {
    let starts = 0;

    const slot = render([], {
      "codexLogin.start": () => {
        starts += 1;

        return {
          sessionId: "33333333-3333-4333-8333-333333333333",
          verificationUri: "https://auth.openai.com/codex/device",
          userCode: "ABCD-1234",
          expiresAt: Date.now() + 600_000,
          intervalMs: 1,
        };
      },
      "codexLogin.poll": () => ({ status: "error", message: "Code expired." }),
    });

    await addAccount(slot, "Codex");
    fireEvent.click(await slot.findByRole("button", { name: "Start again" }));
    await waitFor(() => expect(starts).toBe(2));
  });
  it.each(["claude", "codex"] as const)(
    "reorders %s accounts with the keyboard and persists the displayed order",
    async (provider) => {
      measureAccountRows();
      const first = account({ label: "First", provider });

      const second = account({
        id: "22222222-2222-4222-8222-222222222222",
        label: "Second",
        provider,
      });

      const other = account({
        id: "33333333-3333-4333-8333-333333333333",
        provider: provider === "claude" ? "codex" : "claude",
        label: "Other",
      });

      const accounts = [first, second, other];
      let finishSave = () => {};

      const slot = render(accounts, {
        "account.reorder": () =>
          new Promise<null>((resolve) => {
            finishSave = () => {
              accounts.splice(0, 2, second, first);
              resolve(null);
            };
          }),
      });

      const handle = await slot.findByRole("button", { name: "Reorder First" });
      await keyboardMove(handle);
      fireEvent.keyDown(document, { code: "Space" });
      await waitFor(() =>
        expect(slot.rpcCalls).toContainEqual({
          method: "account.reorder",
          input: { provider, accountIds: [second.id, first.id] },
        }),
      );

      const providerOrder = () =>
        slot
          .getAllByRole("button", { name: /Reorder (First|Second)/ })
          .map((button) => button.getAttribute("aria-label"));

      expect(providerOrder()).toEqual(["Reorder Second", "Reorder First"]);
      expect(handle.hasAttribute("disabled")).toBe(true);
      finishSave();
      await waitFor(() => expect(handle.hasAttribute("disabled")).toBe(false));
      expect(providerOrder()).toEqual(["Reorder Second", "Reorder First"]);
      expect(slot.queryByRole("button", { name: "Reorder Other" })).toBeNull();
    },
  );

  it("restores the displayed order and reports a rejected reorder", async () => {
    measureAccountRows();

    const slot = render(
      [
        account({ label: "First" }),
        account({
          id: "22222222-2222-4222-8222-222222222222",
          label: "Second",
        }),
      ],
      {
        "account.reorder": () => {
          throw new Error("Refresh the account list and try again.");
        },
      },
    );

    const handle = await slot.findByRole("button", { name: "Reorder First" });
    await keyboardMove(handle);
    fireEvent.keyDown(document, { code: "Space" });
    expect(
      await slot.findByText("Refresh the account list and try again."),
    ).toBeTruthy();
    expect(
      slot
        .getAllByRole("button", { name: /Reorder/ })
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["Reorder First", "Reorder Second"]);
    expect(handle.hasAttribute("disabled")).toBe(false);
  });

  it.each(["cancel", "unchanged"])(
    "does not save a %s drag",
    async (action) => {
      measureAccountRows();

      const slot = render([
        account({ label: "First" }),
        account({
          id: "22222222-2222-4222-8222-222222222222",
          label: "Second",
        }),
      ]);

      const handle = await slot.findByRole("button", { name: "Reorder First" });
      await keyboardMove(handle, action === "cancel" ? "ArrowDown" : "ArrowUp");
      fireEvent.keyDown(document, {
        code: action === "cancel" ? "Escape" : "Space",
      });
      await waitFor(() =>
        expect(handle.getAttribute("aria-pressed")).toBeNull(),
      );
      expect(
        slot.rpcCalls.filter((call) => call.method === "account.reorder"),
      ).toEqual([]);
      expect(
        slot
          .getAllByRole("button", { name: /Reorder/ })
          .map((button) => button.getAttribute("aria-label")),
      ).toEqual(["Reorder First", "Reorder Second"]);
    },
  );
});
