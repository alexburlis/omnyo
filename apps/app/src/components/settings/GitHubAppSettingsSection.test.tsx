// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type {
  TeamMeResponse,
  TeamMembersResponse,
} from "@omnyo/server-contract";
import type { GitHubAppStatus } from "@omnyo/server-contract/github-app";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GitHubAppSettingsSection } from "./GitHubAppSettingsSection";
import { TeamSettingsPage } from "./TeamSettingsPage";

const mocks = vi.hoisted(() => ({
  teamMe: null as TeamMeResponse | null,
  roster: null as TeamMembersResponse | null,
  fetchWithAppSurface: vi.fn<typeof fetch>(),
  openUrlInExternalBrowser: vi.fn<(url: string) => void>(),
}));

vi.mock("@/lib/app-surface", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/app-surface")>();

  return {
    ...actual,
    fetchWithAppSurface: mocks.fetchWithAppSurface,
  };
});

vi.mock("@/lib/url-open-routing", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/url-open-routing")>();

  return {
    ...actual,
    openUrlInExternalBrowser: mocks.openUrlInExternalBrowser,
  };
});

vi.mock("@/lib/team", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/team")>();

  return {
    ...actual,
    useTeamMe: () => ({ data: mocks.teamMe, isFetching: false }),
    useTeamMembers: () => ({
      data: mocks.roster,
      isLoading: false,
    }),
    useTeamOperations: () => ({
      members: {},
      invites: {},
      inviteLinks: {},
    }),
  };
});

function renderWithQuery(ui: React.ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );
}

const ownerMe: TeamMeResponse = {
  userId: "local-owner",
  role: "owner",
  relayUserId: "usr_owner",
  displayName: "Alex",
  handle: "alex",
  avatarUrl: null,
  githubLogin: null,
  onboardingCompletedAt: 1,
  workspaceName: "Acme",
  hasExecutionHost: true,
  hasTeam: true,
  connectPaired: true,
};

const soloMe: TeamMeResponse = {
  ...ownerMe,
  hasTeam: false,
  connectPaired: false,
};

const adminMe: TeamMeResponse = {
  ...ownerMe,
  userId: "usr_admin",
  role: "admin",
  displayName: "Taylor",
  handle: "taylor",
};

const memberMe: TeamMeResponse = {
  ...ownerMe,
  userId: "usr_member",
  role: "member",
  displayName: "Priya",
  handle: "priya",
  hasExecutionHost: false,
};

beforeEach(() => {
  mocks.teamMe = ownerMe;
  mocks.roster = {
    workspaceName: "Acme",
    members: [
      {
        userId: "local-owner",
        relayUserId: "usr_owner",
        role: "owner",
        githubLogin: "owner-gh",
        displayName: "Alex",
        handle: "alex",
        avatarUrl: null,
        onboardingCompletedAt: 1,
        membershipGeneration: 1,
        joinedAt: 1,
      },
      {
        userId: "usr_admin",
        relayUserId: "usr_admin",
        role: "admin",
        githubLogin: "taylor-gh",
        displayName: "Taylor",
        handle: "taylor",
        avatarUrl: null,
        onboardingCompletedAt: 1,
        membershipGeneration: 1,
        joinedAt: 1,
      },
    ],
    invites: [],
  };
  mocks.fetchWithAppSurface.mockReset();
  mocks.openUrlInExternalBrowser.mockReset();
});

afterEach(() => {
  cleanup();
});

describe("GitHubAppSettingsSection", () => {
  it("hides GitHub App section in TeamSettingsPage for solo owners and team members, and shows without custom section for admins", async () => {
    mocks.fetchWithAppSurface.mockResolvedValue(
      Response.json({
        connected: false,
        repositories: [],
        appSlug: null,
        mode: "none",
        personalFallbackAllowed: true,
      } satisfies GitHubAppStatus),
    );

    mocks.teamMe = soloMe;
    mocks.roster = {
      workspaceName: "Acme",
      members: [mocks.roster!.members[0]!],
      invites: [],
    };
    const soloView = renderWithQuery(<TeamSettingsPage />);
    expect(screen.queryByRole("heading", { name: "GitHub App" })).toBeNull();
    soloView.unmount();

    mocks.teamMe = memberMe;
    mocks.roster = {
      workspaceName: "Acme",
      members: [
        mocks.roster!.members[0]!,
        {
          userId: "usr_member",
          relayUserId: "usr_member",
          role: "member",
          githubLogin: "priya-gh",
          displayName: "Priya",
          handle: "priya",
          avatarUrl: null,
          onboardingCompletedAt: 1,
          membershipGeneration: 1,
          joinedAt: 1,
        },
      ],
      invites: [],
    };
    const memberView = renderWithQuery(<TeamSettingsPage />);
    expect(screen.queryByRole("heading", { name: "GitHub App" })).toBeNull();
    memberView.unmount();

    mocks.teamMe = adminMe;
    renderWithQuery(<TeamSettingsPage />);
    await screen.findByRole("heading", { name: "GitHub App" });
    expect(screen.queryByText("Self-hosted GitHub App")).toBeNull();
  });

  it("displays unconfigured state, connects repositories via install URL, and refreshes reconciled status", async () => {
    let currentStatus: GitHubAppStatus = {
      connected: false,
      repositories: [],
      appSlug: null,
      mode: "none",
      personalFallbackAllowed: false,
    };

    mocks.fetchWithAppSurface.mockImplementation(async (input, init) => {
      const url = String(input);

      if (url === "/api/v1/github-app/status") {
        return Response.json(currentStatus);
      }

      if (url === "/api/v1/github-app/install" && init?.method === "POST") {
        expect(JSON.parse(String(init.body))).toEqual({
          repositories: ["acme/widgets", "acme/tools"],
        });

        return Response.json({
          url: "https://github.com/apps/omnyo-relay/installations/new?state=abc",
        });
      }

      if (url === "/api/v1/github-app/reconcile" && init?.method === "POST") {
        currentStatus = {
          connected: true,
          repositories: ["acme/widgets", "acme/tools"],
          appSlug: "omnyo-relay",
          mode: "relay",
          personalFallbackAllowed: false,
        };

        return Response.json(currentStatus);
      }

      throw new Error(`Unexpected request: ${url}`);
    });

    renderWithQuery(<GitHubAppSettingsSection teamMe={ownerMe} />);

    await screen.findByText("Not connected");
    expect(
      screen.getByText(/No workspace GitHub App is connected yet/i),
    ).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Repositories"), {
      target: { value: "invalid-repo-name" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Connect GitHub App" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Invalid repository format",
    );
    expect(mocks.openUrlInExternalBrowser).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("Repositories"), {
      target: { value: "acme/widgets, acme/tools" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Connect GitHub App" }));

    await waitFor(() =>
      expect(mocks.openUrlInExternalBrowser).toHaveBeenCalledWith(
        "https://github.com/apps/omnyo-relay/installations/new?state=abc",
      ),
    );
    expect(screen.getByRole("status").textContent).toContain(
      "Finish installing the GitHub App",
    );

    fireEvent.click(screen.getByRole("button", { name: "Refresh status" }));
    await screen.findByText("Connected");
    expect(screen.getByText("Omnyo Relay")).toBeTruthy();
    expect(screen.getByText("@omnyo-relay")).toBeTruthy();
    const repoList = screen.getByLabelText("Connected repositories");
    expect(within(repoList).getByText("acme/widgets")).toBeTruthy();
    expect(within(repoList).getByText("acme/tools")).toBeTruthy();
  });

  it("supports self-hosted GitHub App save/disconnect with optimistic updates, error rollback, and Checking status on ambiguous timeout", async () => {
    let currentStatus: GitHubAppStatus = {
      connected: false,
      repositories: [],
      appSlug: null,
      mode: "none",
      personalFallbackAllowed: false,
    };

    let customPutMode: "fail-definite" | "timeout-reconcile" | "succeed" =
      "fail-definite";

    interface PendingReconcile {
      resolve: ((res: Response) => void) | null;
    }

    const pendingReconcile: PendingReconcile = { resolve: null };

    mocks.fetchWithAppSurface.mockImplementation(async (input, init) => {
      const url = String(input);

      if (url === "/api/v1/github-app/status") {
        return Response.json(currentStatus);
      }

      if (url === "/api/v1/github-app/custom" && init?.method === "PUT") {
        if (customPutMode === "fail-definite") {
          return Response.json(
            {
              code: "invalid-github-app-signing-key",
              message: "invalid-github-app-signing-key",
            },
            { status: 400 },
          );
        }

        if (customPutMode === "timeout-reconcile") {
          return new Response(JSON.stringify({ code: "gateway_timeout" }), {
            status: 504,
            headers: { "content-type": "application/json" },
          });
        }

        currentStatus = {
          connected: true,
          repositories: ["acme/widgets"],
          appSlug: "acme-custom",
          mode: "custom",
          personalFallbackAllowed: false,
        };

        return new Response(null, { status: 204 });
      }

      if (url === "/api/v1/github-app/custom" && init?.method === "DELETE") {
        currentStatus = {
          connected: false,
          repositories: [],
          appSlug: null,
          mode: "none",
          personalFallbackAllowed: false,
        };

        return new Response(null, { status: 204 });
      }

      if (url === "/api/v1/github-app/reconcile" && init?.method === "POST") {
        if (customPutMode === "timeout-reconcile") {
          return new Promise<Response>((resolve) => {
            pendingReconcile.resolve = resolve;
          });
        }

        return Response.json(currentStatus);
      }

      throw new Error(`Unexpected request: ${url}`);
    });

    const remoteView = renderWithQuery(
      <GitHubAppSettingsSection teamMe={ownerMe} isLocalOwner={false} />,
    );

    await screen.findByText("Not connected");
    expect(screen.queryByText("Self-hosted GitHub App")).toBeNull();
    remoteView.unmount();

    renderWithQuery(<GitHubAppSettingsSection teamMe={ownerMe} isLocalOwner />);
    await screen.findByText("Not connected");

    fireEvent.click(
      screen.getByRole("button", { name: /Self-hosted GitHub App/i }),
    );

    const keyInput = screen.getByLabelText("Private key (PEM)");
    expect(keyInput.tagName).toBe("TEXTAREA");
    expect(keyInput.getAttribute("spellcheck")).toBe("false");
    expect((keyInput as HTMLTextAreaElement).value).toBe("");

    fireEvent.change(screen.getByLabelText("App ID"), {
      target: { value: "123456" },
    });
    fireEvent.change(screen.getByLabelText("App slug"), {
      target: { value: "acme-custom" },
    });
    fireEvent.change(screen.getByLabelText("Installation ID"), {
      target: { value: "78910" },
    });
    fireEvent.change(screen.getByLabelText("Custom app repositories"), {
      target: { value: "acme/widgets" },
    });
    fireEvent.change(keyInput, {
      target: { value: "TEST_SYNTHETIC_PEM_VALUE" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Save custom App" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Invalid GitHub App private key");
    expect(screen.getByText("Not connected")).toBeTruthy();

    customPutMode = "timeout-reconcile";
    fireEvent.click(screen.getByRole("button", { name: "Save custom App" }));
    const statusEl = await screen.findByRole("status");
    expect(statusEl.textContent).toContain("Checking status");

    if (!pendingReconcile.resolve)
      throw new Error("Expected reconcile request");
    currentStatus = {
      connected: true,
      repositories: ["acme/widgets"],
      appSlug: "acme-custom",
      mode: "custom",
      personalFallbackAllowed: false,
    };
    pendingReconcile.resolve(Response.json(currentStatus));

    await screen.findByText("Connected");
    expect(screen.getByText("Self-hosted")).toBeTruthy();
    expect(screen.getByText("@acme-custom")).toBeTruthy();
    expect(screen.getByLabelText("Private key (PEM)")).toHaveProperty(
      "value",
      "",
    );

    customPutMode = "succeed";
    fireEvent.click(
      screen.getByRole("button", { name: "Disconnect custom App" }),
    );
    const confirmDialog = await screen.findByRole("dialog");
    fireEvent.click(
      within(confirmDialog).getByRole("button", {
        name: "Disconnect custom App",
      }),
    );
    await screen.findByText("Not connected");
  });
});
