// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type {
  ResourceAuditResponse,
  ResourceGrantSummary,
  ResourceGrantsResponse,
  ResourceVisibilityResponse,
  TeamMeResponse,
  TeamMembersResponse,
} from "@omnyo/server-contract";
import { createDeferredPromise } from "@omnyo/test-helpers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SharePopover } from "./SharePopover";

const mocks = vi.hoisted(() => ({
  teamMe: null as TeamMeResponse | null,
  roster: null as TeamMembersResponse | null,
  visibilityGet: vi.fn(),
  visibilityPut: vi.fn(),
  grantsGet: vi.fn(),
  grantsPost: vi.fn(),
  grantPatch: vi.fn(),
  grantDelete: vi.fn(),
  auditGet: vi.fn(),
}));

vi.mock("@/lib/team", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/team")>();

  return {
    ...actual,
    useTeamMe: () => ({ data: mocks.teamMe ?? undefined, isLoading: false }),
    useTeamMembers: () => ({
      data: mocks.roster ?? undefined,
      isLoading: false,
    }),
  };
});

vi.mock("@/lib/api-server", () => ({
  apiClient: {
    grants: {
      ":kind": {
        ":id": {
          $get: mocks.grantsGet,
          $post: mocks.grantsPost,
          visibility: {
            $get: mocks.visibilityGet,
            $put: mocks.visibilityPut,
          },
          audit: {
            $get: mocks.auditGet,
          },
          ":grantId": {
            $patch: mocks.grantPatch,
            $delete: mocks.grantDelete,
          },
        },
      },
    },
  },
}));

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeOwnerTeamMe(): TeamMeResponse {
  return {
    userId: "usr_owner",
    role: "owner",
    relayUserId: null,
    workspaceName: "Acme",
    hasTeam: true,
    hasExecutionHost: true,
    displayName: "Alex",
    handle: "alex",
    avatarUrl: null,
    githubLogin: null,
    onboardingCompletedAt: 1000,
    connectPaired: true,
  };
}

function makeRoster(): TeamMembersResponse {
  return {
    workspaceName: "Acme",
    members: [
      {
        userId: "usr_owner",
        relayUserId: null,
        role: "owner",
        membershipGeneration: 1,
        removalState: "active",
        githubLogin: null,
        displayName: "Alex",
        handle: "alex",
        avatarUrl: null,
        joinedAt: 1000,
        onboardingCompletedAt: 1000,
      },
      {
        userId: "usr_bob",
        relayUserId: null,
        role: "member",
        membershipGeneration: 3,
        removalState: "active",
        githubLogin: null,
        displayName: "Bob Builder",
        handle: "bob",
        avatarUrl: null,
        joinedAt: 1000,
        onboardingCompletedAt: 1000,
      },
    ],
    invites: [],
  };
}

function renderSharePopover(threadId = "thr_1") {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });

  return {
    queryClient,
    ...render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <SharePopover threadId={threadId} threadTitle="API design" />
        </TooltipProvider>
      </QueryClientProvider>,
    ),
  };
}

if (typeof Element !== "undefined" && !Element.prototype.hasPointerCapture) {
  Element.prototype.hasPointerCapture = () => false;
}

describe("SharePopover", () => {
  beforeEach(() => {
    mocks.teamMe = makeOwnerTeamMe();
    mocks.roster = makeRoster();
    mocks.visibilityGet.mockReset();
    mocks.visibilityPut.mockReset();
    mocks.grantsGet.mockReset();
    mocks.grantsPost.mockReset();
    mocks.grantPatch.mockReset();
    mocks.grantDelete.mockReset();
    mocks.auditGet.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it("hides completely when workspace is solo (hasTeam is false)", () => {
    mocks.teamMe = { ...makeOwnerTeamMe(), hasTeam: false };
    const { container } = renderSharePopover();
    expect(container.innerHTML).toBe("");
    expect(mocks.visibilityGet).not.toHaveBeenCalled();
  });

  it("updates visibility optimistically, rolls back on rejection, and lazy-loads audit log only when expanded", async () => {
    const initialVisibility: ResourceVisibilityResponse = {
      visibility: "private",
      canManage: true,
      effectivePermission: "owner",
    };

    const initialGrants: ResourceGrantsResponse = { grants: [] };

    const auditResponse: ResourceAuditResponse = {
      events: [
        {
          id: "aud_1",
          actorUserId: "usr_owner",
          actorRole: "owner",
          action: "grant.created",
          resourceKind: "thread",
          resourceId: "thr_1",
          outcome: "allow",
          detail: {
            grants: [
              {
                grantId: "gr_1",
                subjectType: "user",
                subjectId: "usr_bob",
                membershipGeneration: 3,
                permission: "comment",
                operation: "granted",
              },
            ],
          },
          createdAt: 1700000000000,
        },
      ],
    };

    mocks.visibilityGet.mockResolvedValue(jsonResponse(initialVisibility));
    mocks.grantsGet.mockResolvedValue(jsonResponse(initialGrants));
    mocks.auditGet.mockResolvedValue(jsonResponse(auditResponse));

    const deferredPut = createDeferredPromise<Response>();
    mocks.visibilityPut.mockReturnValueOnce(deferredPut.promise);

    renderSharePopover();

    const trigger = await screen.findByRole("button", {
      name: /Private chat visibility/i,
    });

    expect(trigger.textContent?.trim()).toBe("");
    expect(trigger.getAttribute("data-thread-visibility-state")).toBe(
      "private",
    );

    fireEvent.click(trigger);

    await screen.findByText("Everyone in Acme");
    expect(mocks.auditGet).not.toHaveBeenCalled();

    const workspaceRadio = screen.getByRole("radio", {
      name: /Everyone in Acme/i,
    });

    fireEvent.click(workspaceRadio);

    await waitFor(() => {
      expect(trigger.getAttribute("data-thread-visibility-state")).toBe(
        "shared",
      );
      expect(trigger.textContent?.trim()).toBe("");
    });

    deferredPut.resolve(jsonResponse({ error: "forbidden" }, 403));

    await waitFor(() => {
      expect(trigger.getAttribute("data-thread-visibility-state")).toBe(
        "private",
      );
      expect(screen.getByRole("alert").textContent).toContain(
        "don't have permission",
      );
    });

    const activityToggle = screen.getByRole("button", { name: /Activity/i });
    fireEvent.click(activityToggle);

    await waitFor(() => {
      expect(mocks.auditGet).toHaveBeenCalledTimes(1);
      expect(
        screen.getByText(/Alex shared with Bob Builder \(comment\)/i),
      ).toBeTruthy();
    });
  });

  it("shows Checking status while reconciling an ambiguous visibility failure", async () => {
    mocks.visibilityGet
      .mockResolvedValueOnce(
        jsonResponse({
          visibility: "private",
          canManage: true,
          effectivePermission: "owner",
        } satisfies ResourceVisibilityResponse),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          visibility: "workspace",
          canManage: true,
          effectivePermission: "owner",
        } satisfies ResourceVisibilityResponse),
      );
    mocks.grantsGet.mockResolvedValue(jsonResponse({ grants: [] }));

    mocks.visibilityPut.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const reconcileGrants = createDeferredPromise<Response>();
    mocks.grantsGet
      .mockResolvedValueOnce(jsonResponse({ grants: [] }))
      .mockReturnValueOnce(reconcileGrants.promise);

    renderSharePopover();
    fireEvent.click(
      await screen.findByRole("button", { name: /Private chat visibility/i }),
    );
    fireEvent.click(
      await screen.findByRole("radio", { name: /Everyone in Acme/i }),
    );

    await waitFor(() => {
      expect(screen.getByText("Checking status")).toBeTruthy();
    });

    reconcileGrants.resolve(
      jsonResponse({
        grants: [
          {
            id: "gr_ws",
            resourceKind: "thread",
            resourceId: "thr_1",
            subjectType: "workspace",
            subjectId: "default",
            permission: "view",
            grantedByUserId: "usr_owner",
            membershipGeneration: 0,
            createdAt: 100,
            revokedAt: null,
          },
        ],
      } satisfies ResourceGrantsResponse),
    );

    await waitFor(() => {
      expect(screen.queryByText("Checking status")).toBeNull();

      const updatedTrigger = screen.getByRole("button", {
        name: /Shared chat visibility/i,
      });

      expect(updatedTrigger.getAttribute("data-thread-visibility-state")).toBe(
        "shared",
      );
      expect(updatedTrigger.textContent?.trim()).toBe("");
    });
  });

  it("passes expectedMembershipGeneration when adding and revoking a teammate grant", async () => {
    const bobGrant: ResourceGrantSummary = {
      id: "gr_bob",
      resourceKind: "thread",
      resourceId: "thr_1",
      subjectType: "user",
      subjectId: "usr_bob",
      permission: "comment",
      grantedByUserId: "usr_owner",
      membershipGeneration: 3,
      createdAt: 100,
      revokedAt: null,
    };

    mocks.visibilityGet.mockResolvedValue(
      jsonResponse({
        visibility: "private",
        canManage: true,
        effectivePermission: "owner",
      }),
    );
    mocks.grantsGet.mockResolvedValue(jsonResponse({ grants: [] }));
    mocks.grantsPost.mockResolvedValueOnce(jsonResponse({ grant: bobGrant }));
    mocks.grantDelete.mockResolvedValueOnce(jsonResponse({ ok: true }));

    renderSharePopover();

    fireEvent.click(
      await screen.findByRole("button", { name: /Private chat visibility/i }),
    );
    fireEvent.click(
      await screen.findByRole("radio", { name: /Specific people/i }),
    );

    const addButton = await screen.findByRole("button", { name: "Add" });
    fireEvent.click(addButton);

    await waitFor(() => {
      expect(mocks.grantsPost).toHaveBeenCalledWith({
        param: { kind: "thread", id: "thr_1" },
        json: {
          subjectType: "user",
          subjectId: "usr_bob",
          expectedMembershipGeneration: 3,
          permission: "comment",
        },
      });
    });

    const removeButton = await screen.findByRole("button", {
      name: "Remove Bob Builder",
    });

    fireEvent.click(removeButton);

    await waitFor(() => {
      expect(mocks.grantDelete).toHaveBeenCalledWith({
        param: { kind: "thread", id: "thr_1", grantId: "gr_bob" },
        query: { expectedMembershipGeneration: 3 },
      });
    });
  });

  it("renders read-only access summary without edit controls when canManage is false", async () => {
    mocks.visibilityGet.mockResolvedValue(
      jsonResponse({
        visibility: "restricted",
        canManage: false,
        effectivePermission: "comment",
      } satisfies ResourceVisibilityResponse),
    );

    renderSharePopover();

    const trigger = await screen.findByRole("button", {
      name: /Shared chat visibility/i,
    });

    fireEvent.click(trigger);

    await screen.findByText("Shared with specific teammates");
    expect(screen.getByText("Can comment")).toBeTruthy();
    expect(
      screen.getByText("Access details are managed by the chat owner."),
    ).toBeTruthy();
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(screen.queryByRole("button", { name: /Remove/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /Activity/i })).toBeNull();
    expect(mocks.grantsGet).not.toHaveBeenCalled();
    expect(mocks.auditGet).not.toHaveBeenCalled();
  });

  it("supports controlled open with hideTrigger for compact menu handoff", async () => {
    mocks.visibilityGet.mockResolvedValue(
      jsonResponse({
        visibility: "private",
        canManage: true,
        effectivePermission: "edit",
      } satisfies ResourceVisibilityResponse),
    );

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });

    const onOpenChange = vi.fn();

    render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <SharePopover
            threadId="thr_1"
            threadTitle="API design"
            open={true}
            onOpenChange={onOpenChange}
            hideTrigger
          />
        </TooltipProvider>
      </QueryClientProvider>,
    );

    expect(
      screen.queryByRole("button", { name: /Private chat visibility/i }),
    ).toBeNull();
    expect(await screen.findByText("Share chat")).toBeTruthy();
  });
});
