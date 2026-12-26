// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type {
  MachineAccessRequest,
  MachineAccessState,
} from "@omnyo/server-contract";
import { makeHost } from "@omnyo/test-helpers/domain-fixtures";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SOLO_TEAM_ME, teamMeQueryKey, useTeamMe } from "@/lib/team";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import {
  MachineAccessPermissions,
  MachineAutomaticAccess,
} from "./MachineAccessPermissions";
import { MemoryRouter, useLocation } from "react-router-dom";
import { appToast } from "@/components/ui/app-toast";
import { MachineAccessNotifications } from "./MachineAccessNotifications";
import { ThreadMachineAccess } from "./MachineAccessRequestCard";
import {
  canRequestConnectSignIn,
  nativeShellServerSummary,
  shellRequestConnectSignIn,
} from "@/lib/native-shell";

vi.mock("@/lib/native-shell", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/native-shell")>()),
  nativeShellServerSummary: vi.fn(() => null),
  canRequestConnectSignIn: vi.fn(() => false),
  shellRequestConnectSignIn: vi.fn(),
}));

vi.mock("@/lib/ws", () => ({
  wsManager: { subscribe: vi.fn(), unsubscribe: vi.fn() },
}));

vi.mock("@/components/ui/app-toast", () => ({
  appToast: { message: vi.fn(() => "notice"), dismiss: vi.fn() },
}));

const subject = {
  sourceHostId: "host_src",
  sourceName: "Laptop",
  targetHostId: "host_dst",
  targetName: "Builder",
  threadId: "chat_1",
  threadTitle: "Check changes",
  projectId: "project_1",
  projectName: "Repository",
  capability: "command",
  automationId: null,
  createdAt: Date.now(),
} as const;

const request: MachineAccessRequest = {
  ...subject,
  id: "request_1",
  detail: "git status\nWorking directory /repo",
  expiresAt: subject.createdAt + 60 * 60_000,
};

const automation = {
  projectId: subject.projectId,
  sourceHostId: subject.sourceHostId,
  automationId: "automation_1",
  fingerprint: "initial",
  name: "Nightly check",
};

const hosts = [
  makeHost({ id: subject.sourceHostId, name: subject.sourceName }),
  makeHost({ id: subject.targetHostId, name: subject.targetName }),
];

function TestSettings({
  children,
  machines,
}: {
  children: React.ReactNode;
  machines: typeof hosts;
}) {
  const profile = useTeamMe();

  return (
    <MachineAccessPermissions profile={profile} hosts={machines}>
      {children}
    </MachineAccessPermissions>
  );
}

function LocationProbe() {
  const { pathname, hash } = useLocation();

  return <output data-testid="route">{pathname + hash}</output>;
}

function mount({
  member = false,
  settings = false,
  machines = hosts,
  notify = false,
  detail = false,
  away = false,
  fail = false,
  profileFails = () => false,
  forbidden = () => false,
  ...snapshot
}: Partial<MachineAccessState> & {
  member?: boolean;
  settings?: boolean;
  machines?: typeof hosts;
  notify?: boolean;
  detail?: boolean;
  away?: boolean;
  fail?: boolean;
  profileFails?: () => boolean;
  forbidden?: () => boolean;
}) {
  const { queryClient, wrapper } = createQueryClientTestHarness();
  const me = { ...DEFAULT_SOLO_TEAM_ME, role: member ? "member" : "owner" };
  queryClient.setQueryData(teamMeQueryKey(), me);

  const state: MachineAccessState = {
    requests: [],
    grants: [],
    audit: [],
    automations: [],
    ...snapshot,
  };

  const reads: string[] = [];
  const writes: unknown[] = [];

  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), window.location.origin);

      if (url.pathname === "/api/v1/team/me")
        return profileFails()
          ? Response.json({}, { status: 503 })
          : Response.json(me);

      if (init?.method !== "POST") {
        reads.push(url.pathname + url.search);

        if (forbidden())
          return Response.json(
            { code: "forbidden", message: "Owner session required" },
            { status: 403 },
          );

        return Response.json(
          url.searchParams.has("pending")
            ? { ...state, audit: [], grants: [], automations: [] }
            : state,
        );
      }

      const body = JSON.parse(String(init.body));
      writes.push({ path: url.pathname, body });

      if (fail) return Response.json({ error: "changed" }, { status: 409 });

      if (url.pathname.endsWith("/cross-project"))
        return Response.json({ ok: true });

      if (
        state.globalAutomatic &&
        (body.allMachines || body.id === "global-grant")
      ) {
        state.globalAutomatic.grantId = body.allMachines
          ? "global-grant"
          : null;
        state.globalAutomatic.audit.unshift({
          id: "change-" + writes.length,
          createdAt: Date.now(),
          enabled: Boolean(body.allMachines),
        });
      } else if (url.pathname.endsWith("/automatic"))
        state.automatic = [
          {
            id: "machine-grant",
            targetHostId: subject.targetHostId,
            createdAt: Date.now(),
          },
        ];
      else if (state.automatic?.length) state.automatic = [];
      else {
        state.requests = [];
        state.grants = [];
      }

      return Response.json({ ok: true });
    },
  );

  render(
    <MemoryRouter initialEntries={[settings ? "/settings/machines" : "/"]}>
      {notify && (
        <>
          <LocationProbe />
          <MachineAccessNotifications ownerId={me.userId} />
        </>
      )}
      {settings ? (
        <TestSettings machines={machines}>
          {detail && (
            <MachineAutomaticAccess
              host={away ? { ...hosts[1]!, availability: "away" } : hosts[1]!}
              detail
            />
          )}
        </TestSettings>
      ) : (
        !notify && <ThreadMachineAccess threadId={subject.threadId} />
      )}
    </MemoryRouter>,
    { wrapper },
  );

  return { reads, writes, state, queryClient };
}

afterEach(() => {
  cleanup();
  vi.mocked(appToast.message).mockClear();
  vi.mocked(nativeShellServerSummary).mockReset();
  vi.mocked(canRequestConnectSignIn).mockReset();
  vi.mocked(shellRequestConnectSignIn).mockReset();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  Reflect.deleteProperty(document, "visibilityState");
});

describe("Cross-machine permissions", () => {
  it("toggles all machines with one click and keeps individual rules and history", async () => {
    const { writes } = mount({
      settings: true,
      detail: true,
      globalAutomatic: { grantId: null, audit: [] },
      crossProject: { enabled: false, overrides: [] },
      automatic: [
        {
          id: "machine-grant",
          targetHostId: subject.targetHostId,
          createdAt: subject.createdAt,
        },
      ],
    });

    const control = await screen.findByRole("switch", {
      name: "Auto access for all machines",
    });

    expect(control.getAttribute("aria-checked")).toBe("false");
    expect(control.getAttribute("aria-description")).toContain(
      "run any command",
    );
    fireEvent.click(control);
    await waitFor(() =>
      expect(control.getAttribute("aria-checked")).toBe("true"),
    );
    expect(
      screen
        .getByRole("switch", {
          name: "Allow cross-project commands by default",
        })
        .getAttribute("aria-checked"),
    ).toBe("false");
    expect(
      screen
        .getByRole("switch", {
          name: "Keep auto access to Builder when global access is off",
        })
        .getAttribute("aria-checked"),
    ).toBe("true");
    fireEvent.click(control);
    await waitFor(() =>
      expect(control.getAttribute("aria-checked")).toBe("false"),
    );
    expect(
      screen
        .getByRole("switch", { name: "Automatic access to Builder" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    fireEvent.click(screen.getByText(/Recent decisions/));
    expect(screen.getAllByText("All machines")).toHaveLength(2);
    expect(writes).toEqual([
      { path: "/api/v1/machine-access/automatic", body: { allMachines: true } },
      { path: "/api/v1/machine-access/revoke", body: { id: "global-grant" } },
    ]);
  });

  it("leaves global access off when saving fails", async () => {
    mount({
      settings: true,
      globalAutomatic: { grantId: null, audit: [] },
      fail: true,
    });
    const control = await screen.findByRole("switch");
    fireEvent.click(control);
    await screen.findByRole("alert");
    expect(control.getAttribute("aria-checked")).toBe("false");
  });

  it("enables a machine without a pending request and revokes just the machine grant", async () => {
    const { writes, state } = mount({
      settings: true,
      detail: true,
      automatic: [],
      grants: [{ ...subject, id: "chat-grant", scope: "chat" }],
    });

    const control = await screen.findByRole("switch", {
      name: "Automatic access to Builder",
    });

    expect(control.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(control);
    await waitFor(() =>
      expect(control.getAttribute("aria-checked")).toBe("true"),
    );
    fireEvent.click(control);
    await waitFor(() =>
      expect(control.getAttribute("aria-checked")).toBe("false"),
    );
    expect(state.grants[0]?.id).toBe("chat-grant");
    expect(writes).toEqual([
      {
        path: "/api/v1/machine-access/automatic",
        body: { targetHostId: subject.targetHostId },
      },
      { path: "/api/v1/machine-access/revoke", body: { id: "machine-grant" } },
    ]);
  });

  it("keeps a paused machine grant revocable and prevents enabling it while away", async () => {
    const { writes } = mount({
      settings: true,
      detail: true,
      away: true,
      automatic: [
        {
          id: "machine-grant",
          targetHostId: subject.targetHostId,
          createdAt: Date.now(),
        },
      ],
    });

    const control = await screen.findByRole<HTMLButtonElement>("switch");
    expect(control.getAttribute("aria-checked")).toBe("true");
    expect(control.disabled).toBe(false);
    fireEvent.click(control);
    await waitFor(() =>
      expect(control.getAttribute("aria-checked")).toBe("false"),
    );
    expect(control.disabled).toBe(true);
    expect(writes).toEqual([
      { path: "/api/v1/machine-access/revoke", body: { id: "machine-grant" } },
    ]);
  });

  it("does not show an off switch for a server without per-machine access", async () => {
    mount({ settings: true, detail: true });
    await screen.findByText(/Saved rules/u);
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it("does not claim a grant when the server rejects the change", async () => {
    mount({ settings: true, detail: true, automatic: [], fail: true });
    const control = await screen.findByRole("switch");
    fireEvent.click(control);
    await screen.findByRole("alert");
    expect(control.getAttribute("aria-checked")).toBe("false");
  });

  it("applies the cross-project default and keeps explicit exceptions until reset", async () => {
    const { state, writes } = mount({
      settings: true,
      machines: [
        hosts[0]!,
        { ...hosts[1]!, status: "disconnected" },
        makeHost({ id: "temporary", type: "ephemeral" }),
      ],
      crossProject: { enabled: false, overrides: [] },
    });

    const control = await screen.findByRole<HTMLButtonElement>("switch", {
      name: "Allow cross-project commands by default",
    });

    expect(control.getAttribute("aria-checked")).toBe("false");
    expect(control.getAttribute("aria-description")).toContain(
      "any command as the machine account",
    );
    expect(control.getAttribute("aria-description")).toContain(
      "future persistent machines",
    );
    fireEvent.click(screen.getByText("Machine exceptions (0)"));
    expect(screen.getAllByRole("combobox")).toHaveLength(2);

    const target = screen.getByRole<HTMLSelectElement>("combobox", {
      name: /Builder/,
    });

    expect(target.value).toBe("inherit");

    const targetHostId = subject.targetHostId;
    const overrides = [{ targetHostId, enabled: true }];
    state.crossProject = { enabled: false, overrides };
    fireEvent.change(target, { target: { value: "allow" } });
    await waitFor(() => {
      expect(target.disabled).toBe(false);
      expect(target.value).toBe("allow");
    });

    state.crossProject = { enabled: true, overrides };
    fireEvent.click(control);
    await waitFor(() => {
      expect(control.disabled).toBe(false);
      expect(control.getAttribute("aria-checked")).toBe("true");
    });
    expect(target.value).toBe("allow");
    expect(
      screen.getAllByRole("option", { name: "Default (allow)" }),
    ).toHaveLength(2);

    state.crossProject = {
      enabled: true,
      overrides: [{ targetHostId, enabled: false }],
    };
    fireEvent.change(target, { target: { value: "block" } });
    await waitFor(() => {
      expect(target.disabled).toBe(false);
      expect(target.value).toBe("block");
    });

    state.crossProject = { enabled: true, overrides: [] };
    fireEvent.change(target, { target: { value: "inherit" } });
    await waitFor(() => expect(target.value).toBe("inherit"));
    const path = "/api/v1/machine-access/cross-project";
    expect(writes).toEqual([
      { path, body: { targetHostId, mode: "allow" } },
      { path, body: { enabled: true } },
      { path, body: { targetHostId, mode: "block" } },
      { path, body: { targetHostId, mode: "inherit" } },
    ]);
  });

  it("leaves the cross-project default unchanged when a write fails", async () => {
    mount({
      settings: true,
      fail: true,
      crossProject: { enabled: false, overrides: [] },
    });
    const control = await screen.findByRole("switch");
    fireEvent.click(control);
    await screen.findByRole("alert");
    expect(control.getAttribute("aria-checked")).toBe("false");
  });

  it("hides cross-project controls from members", () => {
    const { reads } = mount({
      settings: true,
      member: true,
      crossProject: { enabled: true, overrides: [] },
    });

    expect(reads).toEqual([]);
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByText(/Machine exceptions/)).toBeNull();
  });

  it("does not fetch owner requests in a member chat", () => {
    const { reads } = mount({ member: true, requests: [request] });
    expect(reads).toEqual([]);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it.each([false, true])(
    "offers account sign-in on a paired phone and refreshes without granting access (settings %s)",
    async (settings) => {
      vi.mocked(nativeShellServerSummary).mockReturnValue({
        mode: "connect",
        host: "example.test",
      });
      vi.mocked(canRequestConnectSignIn).mockReturnValue(true);
      let signedIn = false;
      vi.mocked(shellRequestConnectSignIn).mockImplementation(async () => {
        signedIn = true;

        return { signedIn };
      });

      const { writes } = mount({
        settings,
        requests: [request],
        forbidden: () => !signedIn,
      });

      const signIn = await screen.findByRole("button", {
        name: "Sign in with Omnyo account",
      });

      expect(screen.queryByText(request.detail)).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Allow this chat" }),
      ).toBeNull();
      fireEvent.click(signIn);
      await screen.findByRole("button", { name: "Allow this chat" });
      expect(shellRequestConnectSignIn).toHaveBeenCalledTimes(1);
      expect(writes).toEqual([]);
    },
  );

  it("removes stale request details when the owner session loses access", async () => {
    let forbidden = false;

    const { queryClient, writes } = mount({
      requests: [request],
      forbidden: () => forbidden,
    });

    await screen.findByRole("button", { name: "Allow this chat" });
    forbidden = true;
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ["machineAccess"] });
    });
    await screen.findByRole("alert");
    expect(document.body.textContent).not.toContain(request.detail);
    expect(
      screen.queryByRole("button", { name: "Allow this chat" }),
    ).toBeNull();
    expect(writes).toEqual([]);
  });

  it("alerts the owner outside the chat without putting commands in notifications", async () => {
    const { state, queryClient } = mount({
      notify: true,
      requests: [
        request,
        { ...request, id: "request_2", capability: "spawn", detail: "Build X" },
      ],
    });

    await waitFor(() =>
      expect(appToast.message).toHaveBeenCalledWith(
        "Machine access requested",
        expect.objectContaining({ persistent: true }),
      ),
    );
    const notices = JSON.stringify(vi.mocked(appToast.message).mock.calls);
    expect(notices).not.toContain("git status");
    expect(notices).not.toContain("Build X");
    state.requests = [];
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ["machineAccess"] });
    });
    await waitFor(() =>
      expect(appToast.dismiss).toHaveBeenCalledWith("notice"),
    );
  });

  it("takes Review to the current requesting chat even when another request replaces it", async () => {
    const { state, queryClient, writes } = mount({
      notify: true,
      requests: [request],
    });

    async function review(expected: string) {
      await waitFor(() => expect(appToast.message).toHaveBeenCalled());

      const action = vi.mocked(appToast.message).mock.calls.at(-1)?.[1]?.action;
      expect(action?.label).toBe("Review");
      const trigger = render(<button onClick={action?.onClick}>Review</button>);
      fireEvent.click(trigger.getByText("Review"));
      trigger.unmount();
      expect(screen.getByTestId("route").textContent).toBe(expected);
    }

    await review("/projects/project_1/threads/chat_1#machine-access-request_1");
    expect(appToast.message).toHaveBeenCalledTimes(1);
    expect(appToast.dismiss).toHaveBeenCalledWith("notice");
    vi.mocked(appToast.message).mockClear();
    state.requests = [
      {
        ...request,
        id: "next",
        projectId: "proj_personal",
        threadId: "chat_2",
      },
    ];

    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ["machineAccess"] });
    });
    await review("/threads/chat_2#machine-access-next");
    expect(writes).toEqual([]);
  });

  it("shows a recent expiry directly in the reopened chat without enabling old actions", async () => {
    const prior = { ...subject, id: "event", decision: "expired" as const };

    const { state, queryClient, writes } = mount({
      audit: [
        {
          ...prior,
          id: "elsewhere",
          threadId: "other",
          targetName: "Private host",
        },
        prior,
      ],
    });

    const notice = await screen.findByRole("status");
    expect(notice.textContent).toContain("expired");
    expect(
      screen
        .getByRole("link", { name: "Manage auto access" })
        .getAttribute("href"),
    ).toBe("/settings/machines#automatic-machine-access");
    expect(notice.textContent).toContain("Laptop → Builder");
    expect(notice.textContent).not.toContain("Private host");
    expect(
      screen.queryByRole("button", { name: "Allow this chat" }),
    ).toBeNull();

    state.requests = [request];
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ["machineAccess"] });
    });
    await screen.findByRole("button", { name: "Allow this chat" });
    expect(screen.queryByRole("status")).toBeNull();

    state.requests = [];
    state.audit.unshift({ ...prior, id: "newer", decision: "deny" });
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ["machineAccess"] });
    });
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Allow this chat" }),
      ).toBeNull(),
    );
    expect(screen.queryByRole("status")).toBeNull();
    expect(writes).toEqual([]);
  });

  it("retires the old inspection notice after enabling automatic access without replaying it", async () => {
    const { state, queryClient, writes } = mount({
      audit: [
        {
          ...subject,
          id: "expired",
          capability: "inspect",
          decision: "expired",
        },
      ],
    });

    await screen.findByRole("status");
    state.globalAutomatic = { grantId: "global-grant", audit: [] };
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ["machineAccess"] });
    });
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
    expect(writes).toEqual([]);
  });

  it("offers a retry in the chat if the first permission read fails", async () => {
    let unavailable = true;

    const { writes } = mount({
      requests: [request],
      forbidden: () => unavailable,
    });

    await screen.findByRole("alert");
    expect(document.body.textContent).not.toContain(request.detail);
    unavailable = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByRole("button", { name: "Allow this chat" });
    expect(writes).toEqual([]);
  });

  it("targets the pending section from Review and Saved rules without a second request feed", async () => {
    const { reads, writes } = mount({
      settings: true,
      notify: true,
      requests: [request],
    });

    const section = await screen.findByRole("region", {
      name: "Pending requests",
    });

    await waitFor(() => expect(appToast.message).toHaveBeenCalled());
    const action = vi.mocked(appToast.message).mock.calls.at(-1)?.[1]?.action;
    expect(action?.label).toBe("Review");
    const trigger = render(<button onClick={action?.onClick}>Review</button>);
    fireEvent.click(trigger.getByText("Review"));
    expect(screen.getByTestId("route").textContent).toBe(
      "/settings/machines#pending-machine-requests",
    );
    expect(section.id).toBe("pending-machine-requests");
    expect(
      screen
        .getByRole("link", { name: "Review pending requests" })
        .getAttribute("href"),
    ).toBe(screen.getByTestId("route").textContent);
    expect(reads).toEqual(["/api/v1/machine-access"]);
    expect(writes).toEqual([]);
  });

  it("explains a failed profile refresh and retries without showing cached commands", async () => {
    let fail = false;

    const { queryClient, writes } = mount({
      settings: true,
      requests: [request],
      profileFails: () => fail,
    });

    await screen.findByRole("button", { name: "Allow this chat" });
    fail = true;
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: teamMeQueryKey() });
    });
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("profile");
    expect(document.body.textContent).not.toContain(request.detail);
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByRole("button", { name: "Allow this chat" });
    expect(writes).toEqual([]);
  });

  it("finds a new request in an open chat, expires it and stops polling while hidden", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(subject.createdAt);

    const { state, reads, queryClient } = mount({});
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(screen.queryByRole("region")).toBeNull();
    state.requests = [{ ...request, expiresAt: subject.createdAt + 6500 }];
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ["machineAccess"] });
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(screen.getByRole("button", { name: "Allow once" })).toBeDefined();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(screen.queryByRole("button")).toBeNull();

    act(() => {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value: "hidden",
      });
      document.dispatchEvent(new Event("visibilitychange"));
    });

    const before = reads.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(65000);
    });
    expect(reads.length).toBe(before);
  });

  it.each([
    ["Allow once", "once"],
    ["Allow this chat", "chat"],
    ["Always allow", "project"],
    ["Deny", "deny"],
  ])(
    "restricts the card to this chat and sends %s for the reviewed request",
    async (label, decision) => {
      const { reads, writes } = mount({
        requests: [
          request,
          {
            ...request,
            id: "other",
            threadId: "chat_2",
            detail: "Other command",
          },
        ],
      });

      const card = await screen.findByRole("region", {
        name: "Machine access requested",
      });

      expect(reads).toEqual(["/api/v1/machine-access?pending=true"]);
      expect(card.querySelector("#machine-access-request_1")).not.toBeNull();
      expect(card.textContent).toContain("Laptop → Builder");
      expect(card.textContent).toContain("Check changes");
      expect(card.textContent).toContain(request.detail);
      expect(card.textContent).toContain("privileges");
      expect(card.textContent).not.toContain("Other command");
      expect(card.textContent).toContain(
        "all chats in Repository from Laptop to Builder",
      );
      expect(card.textContent).toContain("60 min left");
      fireEvent.click(screen.getByRole("button", { name: label }));

      await waitFor(() => expect(screen.queryByRole("region")).toBeNull());
      expect(writes).toEqual([
        {
          path: "/api/v1/machine-access/decide",
          body: { id: request.id, decision },
        },
      ]);
    },
  );

  it.each([
    ["Allow once", "once"],
    ["Deny", "deny"],
  ])("offers a single launch and sends %s", async (label, decision) => {
    const { writes } = mount({
      requests: [
        {
          ...request,
          capability: "spawn",
          detail: "Personal\nPrompt <b>verify</b>\u202e",
        },
      ],
    });

    const card = await screen.findByRole("region", {
      name: "Machine access requested",
    });

    expect(card.textContent).toContain("Start a child chat");
    expect(card.textContent).toContain("Laptop → Builder");
    expect(card.textContent).toContain("run commands and change files");
    expect(card.textContent).toContain("Approval covers this launch only");
    expect(card.textContent).not.toContain("Saved access");
    expect(card.querySelector("pre")?.textContent).toBe(
      "Personal\nPrompt <b>verify</b>\\u202e",
    );
    expect(
      screen.getAllByRole("button").map((button) => button.textContent),
    ).toEqual(["Deny", "Allow once"]);
    fireEvent.click(screen.getByRole("button", { name: label }));
    await waitFor(() => expect(screen.queryByRole("region")).toBeNull());
    expect(writes).toEqual([
      {
        path: "/api/v1/machine-access/decide",
        body: { id: request.id, decision },
      },
    ]);
  });

  it("limits automation requests to future runs or denial and surfaces failed decisions", async () => {
    const { writes } = mount({
      settings: true,
      fail: true,
      requests: [
        {
          ...request,
          capability: "write",
          automationId: automation.automationId,
          detail: "/repo/output.txt",
        },
      ],
    });

    await screen.findByText("/repo/output.txt");
    expect(screen.getByText(/moving and deleting/)).toBeDefined();
    expect(
      screen.getAllByRole("button").map((button) => button.textContent),
    ).toEqual(["Deny", "Allow automation"]);
    fireEvent.click(screen.getByRole("button", { name: "Allow automation" }));
    await screen.findByRole("alert");
    expect(writes).toEqual([
      {
        path: "/api/v1/machine-access/decide",
        body: { id: request.id, decision: "automation" },
      },
    ]);
    expect(screen.getByText("/repo/output.txt")).toBeDefined();
  });

  it("requires a target and capability and clears choices on automation changes", async () => {
    const { state, queryClient, writes } = mount({
      settings: true,
      automations: [automation],
    });

    fireEvent.click(await screen.findByText("Automation access"));

    async function choose() {
      const field = await screen.findByRole("combobox", { name: "Automation" });

      const value = screen.getByRole<HTMLOptionElement>("option", {
        name: /Nightly check/,
      }).value;

      fireEvent.change(field, { target: { value } });

      const button = screen.getByRole<HTMLButtonElement>("button", {
        name: "Allow automation",
      });

      expect(button.disabled).toBe(true);
      expect(screen.queryByRole("option", { name: /Laptop/ })).toBeNull();
      expect(
        screen.queryByRole("option", { name: "Start a child chat" }),
      ).toBeNull();
      fireEvent.change(
        screen.getByRole("combobox", { name: "Target machine" }),
        { target: { value: subject.targetHostId } },
      );
      expect(button.disabled).toBe(true);
      fireEvent.change(screen.getByRole("combobox", { name: "Access" }), {
        target: { value: "command" },
      });
      expect(button.disabled).toBe(false);
      expect(screen.getByText(/privileges/)).toBeDefined();

      return button;
    }

    await choose();
    state.automations = [{ ...automation, fingerprint: "changed" }];
    await act(async () => {
      await queryClient.refetchQueries({ type: "active" });
    });
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Allow automation" }),
      ).toBeNull(),
    );
    expect(writes).toEqual([]);
    fireEvent.click(await choose());

    await waitFor(() =>
      expect(writes).toEqual([
        {
          path: "/api/v1/machine-access/authorize",
          body: {
            automationId: automation.automationId,
            sourceHostId: subject.sourceHostId,
            targetHostId: subject.targetHostId,
            fingerprint: "changed",
            capability: "command",
          },
        },
      ]),
    );
  });

  it("shows grant scope, recent decisions and removes the revoked grant after refresh", async () => {
    const { reads, writes } = mount({
      settings: true,
      grants: [{ ...subject, id: "grant_1", scope: "chat" }],
      audit: [
        { ...subject, id: "event_1", capability: "spawn", decision: "deny" },
      ],
    });

    fireEvent.click(await screen.findByText(/Saved rules/));
    const revoke = await screen.findByRole("button", { name: "Revoke" });
    expect(reads).toEqual(["/api/v1/machine-access"]);
    expect(screen.getByText("Allowed for this chat")).toBeDefined();
    fireEvent.click(screen.getByText(/Recent decisions/));
    expect(screen.getByText(/Start a child chat/)).toBeDefined();
    expect(screen.getByText(/Denied/)).toBeDefined();
    fireEvent.click(revoke);
    await screen.findByText("No saved permissions.");
    expect(writes).toEqual([
      { path: "/api/v1/machine-access/revoke", body: { id: "grant_1" } },
    ]);
  });
});
