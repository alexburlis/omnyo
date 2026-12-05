// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import type {
  TeamMeResponse,
  TeamMembersResponse,
} from "@omnyo/server-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSettingsNavSections } from "./settings-nav";
import { SettingsRoute } from "@/views/settings-view-split";
import { TeamSettingsPage } from "./TeamSettingsPage";
import { MobileAppSection } from "./MobileAppSection";

const mocks = vi.hoisted(() => ({
  teamMe: null as TeamMeResponse | null,
  roster: null as TeamMembersResponse | null,
  plugins: [] as { id: string; enabled: boolean }[],
  updateMe: vi.fn(async () => ({})),
  updateWorkspace: vi.fn(async () => ({ name: "Acme" })),
  createInvite: vi.fn(async () => ({
    invite: {
      id: "inv_1",
      expectedEmail: null,
      expectedGithubLogin: "alice",
      role: "member" as const,
      note: "Design",
      deliveryStatus: "none" as const,
      createdAt: 1,
      expiresAt: 9999999999999,
      acceptedAt: null,
      acceptedByUserId: null,
      acceptedByHandle: null,
      revokedAt: null,
      joinUrl: "https://omnyo.link/join/code123",
    },
    joinUrl: "https://omnyo.link/join/code123",
  })),
  revokeInvite: vi.fn(async () => ({ ok: true as const })),
  updateRole: vi.fn(async (_input: { userId: string; role: string }) => ({
    ok: true as const,
  })),
  revokeMember: vi.fn(async () => ({
    ok: true as const,
    removalState: "removed" as const,
  })),
  retryRemoval: vi.fn(async () => ({
    ok: true as const,
    removalState: "removed" as const,
  })),
  operations: {
    members: {} as Record<string, { phase: string }>,
    invites: {} as Record<string, { phase: string }>,
    inviteLinks: {} as Record<string, string>,
  },
  createMobileCode: vi.fn(async () => ({
    code: "1234-5678",
    expiresAt: Date.now() + 60_000,
    serverUrl: "https://acme.omnyo.link",
  })),
}));

vi.mock("@/lib/team", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/team")>();

  return {
    ...actual,
    useTeamMe: () => ({ data: mocks.teamMe, isFetching: false }),
    useTeamMembers: () => ({
      data: mocks.roster,
      isLoading: false,
    }),
    useTeamOperations: () => mocks.operations,
    useUpdateTeamMe: () => ({ mutateAsync: mocks.updateMe, isPending: false }),
    useUpdateWorkspaceName: () => ({
      mutateAsync: mocks.updateWorkspace,
      isPending: false,
    }),
    useCreateTeamInvite: () => ({
      mutateAsync: mocks.createInvite,
      isPending: false,
    }),
    useRevokeTeamInvite: () => ({
      mutateAsync: mocks.revokeInvite,
      isPending: false,
    }),
    useUpdateTeamMemberRole: () => ({
      mutate: mocks.updateRole,
      mutateAsync: mocks.updateRole,
      isPending: false,
    }),
    useRevokeTeamMember: () => ({
      mutateAsync: mocks.revokeMember,
      isPending: false,
    }),
    useRetryTeamMemberRemoval: () => ({
      mutateAsync: mocks.retryRemoval,
      isPending: false,
    }),
    useCreateTeamMobileCode: () => ({
      mutateAsync: mocks.createMobileCode,
      isPending: false,
    }),
  };
});

vi.mock("@/hooks/queries/plugin-settings-queries", () => ({
  usePluginList: () => ({
    data: { plugins: mocks.plugins },
    refetch: vi.fn(async () => ({ data: { plugins: mocks.plugins } })),
  }),
}));

vi.mock("@/components/plugin/useSetPluginEnabled", () => ({
  useSetPluginEnabled: () => vi.fn(async () => undefined),
}));

vi.mock("@/hooks/useHostDaemon", () => ({
  useHostDaemon: () => ({ hasDaemon: false }),
  useLocalHostDaemonAccess: () => ({ accessState: "unavailable" }),
}));

vi.mock("qrcode", () => ({
  default: {
    toDataURL: vi.fn(async () => "data:image/png;base64,testqr"),
  },
}));

function NavSectionsSpy() {
  const sections = useSettingsNavSections([]);

  return (
    <div data-testid="sections">
      {sections.map((section) => section.id).join(",")}
    </div>
  );
}

function renderWithRouter(
  ui: React.ReactNode,
  initialEntry = "/settings/team",
) {
  const queryClient = new QueryClient();

  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialEntry]}>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mocks.teamMe = {
    userId: "local-owner",
    role: "owner",
    relayUserId: "usr_owner",
    displayName: "Alex",
    handle: "alex",
    avatarUrl: null,
    githubLogin: "alexburlis",
    onboardingCompletedAt: 1,
    workspaceName: "Acme",
    hasExecutionHost: true,
    hasTeam: true,
    connectPaired: true,
  };
  mocks.roster = {
    workspaceName: "Acme",
    members: [
      {
        userId: "local-owner",
        relayUserId: "usr_owner",
        role: "owner",
        githubLogin: "alexburlis",
        displayName: "Alex",
        handle: "alex",
        avatarUrl: null,
        joinedAt: 1000,
        onboardingCompletedAt: 1000,
      },
      {
        userId: "usr_alice",
        relayUserId: "usr_alice",
        role: "member",
        githubLogin: "alice",
        displayName: "Alice",
        handle: "alice",
        avatarUrl: null,
        joinedAt: 2000,
        onboardingCompletedAt: 2000,
      },
    ],
    invites: [
      {
        id: "inv_pending",
        expectedGithubLogin: "bob",
        note: "Eng",
        createdAt: 1000,
        expiresAt: 9999999999999,
        acceptedAt: null,
        acceptedByUserId: null,
        acceptedByHandle: null,
        revokedAt: null,
        joinUrl: "https://omnyo.link/join/pending123",
      },
    ],
  };
  mocks.operations = { members: {}, invites: {}, inviteLinks: {} };
  mocks.plugins = [{ id: "team-chat", enabled: true }];
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Settings navigation & TeamSettingsPage", () => {
  it("always shows Team section to owners and restricts members to Appearance, Machines, Mobile, and Team", () => {
    mocks.teamMe = {
      ...mocks.teamMe!,
      hasTeam: false,
    };
    mocks.plugins = [{ id: "team-chat", enabled: false }];

    const solo = renderWithRouter(<NavSectionsSpy />);
    expect(screen.getByTestId("sections").textContent).toContain("team");
    solo.unmount();

    mocks.teamMe = {
      ...mocks.teamMe!,
      role: "member",
      hasExecutionHost: false,
      hasTeam: true,
    };
    mocks.plugins = [{ id: "team-chat", enabled: true }];

    renderWithRouter(<NavSectionsSpy />);
    expect(screen.getByTestId("sections").textContent).toBe(
      "appearance,machines,mobile,team",
    );
  });

  it("allows members on /settings/machines and /settings/machines/:hostId and redirects away from owner-only settings routes", () => {
    mocks.teamMe = {
      ...mocks.teamMe!,
      role: "member",
      hasExecutionHost: false,
    };

    function PathObserver() {
      return <div data-testid="loc">{useLocation().pathname}</div>;
    }

    const machinesView = renderWithRouter(
      <>
        <SettingsRoute />
        <PathObserver />
      </>,
      "/settings/machines",
    );

    expect(screen.getByTestId("loc").textContent).toBe("/settings/machines");
    machinesView.unmount();

    const machineDetailView = renderWithRouter(
      <>
        <SettingsRoute />
        <PathObserver />
      </>,
      "/settings/machines/host_member_1",
    );

    expect(screen.getByTestId("loc").textContent).toBe(
      "/settings/machines/host_member_1",
    );
    machineDetailView.unmount();

    renderWithRouter(
      <>
        <SettingsRoute />
        <PathObserver />
      </>,
      "/settings/plugins",
    );

    expect(screen.getByTestId("loc").textContent).toBe("/settings/team");
  });

  it("lets an owner promote a member while admins can manage ordinary members and invites", () => {
    const owner = renderWithRouter(<TeamSettingsPage />);
    fireEvent.click(screen.getByRole("button", { name: "Make admin" }));
    expect(mocks.updateRole.mock.calls[0]?.[0]).toEqual({
      userId: "usr_alice",
      role: "admin",
    });
    owner.unmount();

    mocks.teamMe = { ...mocks.teamMe!, role: "admin", userId: "usr_admin" };
    renderWithRouter(
      <>
        <NavSectionsSpy />
        <TeamSettingsPage />
      </>,
    );
    expect(screen.getByTestId("sections").textContent).toContain("providers");
    expect(
      screen.getByRole("button", { name: "Invite teammate" }),
    ).toBeTruthy();
    expect(
      screen.getAllByRole("button", { name: "Remove Alice" }),
    ).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Make admin" })).toBeNull();
    expect(screen.queryByLabelText("Workspace name")).toBeNull();
  });

  it("shows owner profile and disables Invite teammate when Connect is unpaired", () => {
    mocks.teamMe = {
      ...mocks.teamMe!,
      connectPaired: false,
    };

    renderWithRouter(<TeamSettingsPage />);
    expect(screen.getByLabelText("Display name")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Set up Connect" })).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "Import from Slack" })
        .getAttribute("href"),
    ).toBe("/plugins/team-chat/chat/import");
    expect(
      (
        screen.getByRole("button", {
          name: "Invite teammate",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  it("lets owner update workspace name, create/revoke invites, and confirm member removal", async () => {
    renderWithRouter(<TeamSettingsPage />);

    const workspaceInput = screen.getByLabelText("Workspace name");
    fireEvent.change(workspaceInput, { target: { value: "Acme Ops" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(mocks.updateWorkspace).toHaveBeenCalledWith({ name: "Acme Ops" });

    fireEvent.click(screen.getByRole("button", { name: "Invite teammate" }));
    fireEvent.click(screen.getByRole("button", { name: "More options" }));
    fireEvent.change(screen.getByPlaceholderText("octocat"), {
      target: { value: "alice" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create invite link" }));
    await waitFor(() =>
      expect(mocks.createInvite).toHaveBeenCalledWith({
        expectedEmail: null,
        expectedGithubLogin: "alice",
        role: "member",
        note: null,
      }),
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Revoke invite for GitHub @bob" }),
    );
    expect(mocks.revokeInvite).toHaveBeenCalledWith({
      inviteId: "inv_pending",
    });

    fireEvent.click(screen.getByRole("button", { name: "Remove Alice" }));
    expect(
      screen.getByText(/loses access to this workspace right away/i),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove member" }));
    await waitFor(() =>
      expect(mocks.revokeMember).toHaveBeenCalledWith({ userId: "usr_alice" }),
    );
  });

  it("supports email-first invites with role choice, removal retry, and Checking status", async () => {
    mocks.roster = {
      ...mocks.roster!,
      members: [
        mocks.roster!.members[0]!,
        {
          ...mocks.roster!.members[1]!,
          removalState: "removal_pending",
          membershipGeneration: 4,
        },
      ],
    };

    const firstRender = renderWithRouter(<TeamSettingsPage />);
    expect(screen.getByText("Removal pending")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry removal" }));
    await waitFor(() =>
      expect(mocks.retryRemoval).toHaveBeenCalledWith({
        userId: "usr_alice",
        expectedMembershipGeneration: 4,
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Invite teammate" }));
    fireEvent.change(screen.getByPlaceholderText("teammate@example.com"), {
      target: { value: "dana@example.com" },
    });
    fireEvent.click(screen.getByRole("radio", { name: "Admin" }));
    fireEvent.click(screen.getByRole("button", { name: "Send invite" }));
    await waitFor(() =>
      expect(mocks.createInvite).toHaveBeenCalledWith({
        expectedEmail: "dana@example.com",
        expectedGithubLogin: null,
        role: "admin",
        note: null,
      }),
    );
    firstRender.unmount();

    mocks.operations = {
      members: { usr_alice: { phase: "checking" } },
      invites: { inv_pending: { phase: "checking" } },
      inviteLinks: {},
    };
    renderWithRouter(<TeamSettingsPage />);
    expect(screen.getAllByText("Checking status")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Retry removal" })).toBeNull();
  });

  it("lets members edit their profile and generate a member mobile pairing QR", async () => {
    mocks.teamMe = {
      ...mocks.teamMe!,
      userId: "usr_alice",
      role: "member",
      displayName: "Alice",
      handle: "alice",
      hasExecutionHost: false,
    };

    const view = renderWithRouter(<TeamSettingsPage />);
    fireEvent.change(screen.getByLabelText("Display name"), {
      target: { value: "Alice B." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
    expect(mocks.updateMe).toHaveBeenCalledWith({
      displayName: "Alice B.",
      handle: "alice",
    });
    expect(
      screen.queryByRole("button", { name: "Invite teammate" }),
    ).toBeNull();
    view.unmount();

    renderWithRouter(<MobileAppSection />);
    fireEvent.click(screen.getByRole("button", { name: "Pair mobile app" }));
    expect(mocks.createMobileCode).toHaveBeenCalledTimes(1);
    expect(await screen.findByLabelText("Mobile pairing code")).toBeTruthy();
    expect(
      (
        await screen.findByAltText("QR code to pair the Omnyo mobile app")
      ).getAttribute("src"),
    ).toContain("data:image/png");
  });
});
