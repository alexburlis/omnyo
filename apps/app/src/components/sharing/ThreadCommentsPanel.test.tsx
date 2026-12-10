// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type {
  ResourceVisibilityResponse,
  TeamMeResponse,
  TeamMembersResponse,
  ThreadComment,
  ThreadCommentsResponse,
} from "@omnyo/server-contract";
import { createDeferredPromise } from "@omnyo/test-helpers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sharingCommentsQueryKey } from "@/hooks/cache-owners/sharing-cache-owner";
import { ThreadCommentsPanel } from "./ThreadCommentsPanel";

const mocks = vi.hoisted(() => ({
  teamMe: null as TeamMeResponse | null,
  roster: null as TeamMembersResponse | null,
  visibilityGet: vi.fn(),
  commentsGet: vi.fn(),
  commentsPost: vi.fn(),
  commentPatch: vi.fn(),
  commentDelete: vi.fn(),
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
          visibility: {
            $get: mocks.visibilityGet,
          },
        },
      },
    },
    threads: {
      ":id": {
        comments: {
          $get: mocks.commentsGet,
          $post: mocks.commentsPost,
          ":commentId": {
            $patch: mocks.commentPatch,
            $delete: mocks.commentDelete,
          },
        },
        replies: {
          $post: vi.fn(),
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

function makeTeamMe(
  userId = "usr_bob",
  role: "owner" | "member" = "member",
): TeamMeResponse {
  return {
    userId,
    role,
    relayUserId: null,
    workspaceName: "Acme",
    hasTeam: true,
    hasExecutionHost: true,
    displayName: userId === "usr_owner" ? "Alex" : "Bob Builder",
    handle: userId === "usr_owner" ? "alex" : "bob",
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
        membershipGeneration: 2,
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

function renderCommentsPanel(options?: {
  threadId?: string;
  seedComments?: ThreadComment[];
}) {
  const threadId = options?.threadId ?? "thr_1";

  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });

  if (options?.seedComments) {
    queryClient.setQueryData<ThreadCommentsResponse>(
      sharingCommentsQueryKey(threadId),
      { comments: options.seedComments },
    );
  }

  return {
    queryClient,
    ...render(
      <QueryClientProvider client={queryClient}>
        <ThreadCommentsPanel threadId={threadId} />
      </QueryClientProvider>,
    ),
  };
}

describe("ThreadCommentsPanel", () => {
  beforeEach(() => {
    mocks.teamMe = makeTeamMe("usr_bob", "member");
    mocks.roster = makeRoster();
    mocks.visibilityGet.mockReset();
    mocks.commentsGet.mockReset();
    mocks.commentsPost.mockReset();
    mocks.commentPatch.mockReset();
    mocks.commentDelete.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it("hides when solo and no comments exist, but shows cached comments if they exist", () => {
    mocks.teamMe = { ...makeTeamMe(), hasTeam: false };
    const { container, unmount } = renderCommentsPanel();
    expect(container.innerHTML).toBe("");
    unmount();

    renderCommentsPanel({
      seedComments: [
        {
          kind: "comment",
          id: "cmt_old",
          threadId: "thr_1",
          authorUserId: "usr_owner",
          anchorMessageId: null,
          body: "Archived discussion note",
          createdAt: 1000,
          updatedAt: 1000,
          deletedAt: null,
        },
      ],
    });
    expect(screen.getByText("Archived discussion note")).toBeTruthy();
    expect(screen.queryByPlaceholderText("Write a comment...")).toBeNull();
  });

  it("posts comments optimistically and rolls back cleanly restoring draft on definite failure", async () => {
    mocks.visibilityGet.mockResolvedValue(
      jsonResponse({
        visibility: "restricted",
        canManage: false,
        effectivePermission: "comment",
      } satisfies ResourceVisibilityResponse),
    );
    mocks.commentsGet.mockResolvedValue(jsonResponse({ comments: [] }));

    const deferredPost = createDeferredPromise<Response>();
    mocks.commentsPost.mockReturnValueOnce(deferredPost.promise);

    renderCommentsPanel();

    const textarea = (await screen.findByPlaceholderText(
      "Write a comment...",
    )) as HTMLTextAreaElement;

    fireEvent.change(textarea, {
      target: { value: "Check timeout edge case" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Comment" }));

    await waitFor(() => {
      expect(screen.getByText("Check timeout edge case")).toBeTruthy();
      expect(textarea.value).toBe("");
    });

    deferredPost.resolve(jsonResponse({ error: "forbidden" }, 403));

    await waitFor(() => {
      expect(document.querySelector("[data-comment-id]")).toBeNull();
      expect(textarea.value).toBe("Check timeout edge case");
      expect(screen.getByRole("alert").textContent).toContain(
        "don't have permission",
      );
    });
  });

  it("shows Checking status on ambiguous comment error and reconciles", async () => {
    mocks.visibilityGet.mockResolvedValue(
      jsonResponse({
        visibility: "restricted",
        canManage: false,
        effectivePermission: "comment",
      } satisfies ResourceVisibilityResponse),
    );
    const reconcileComments = createDeferredPromise<Response>();
    mocks.commentsGet
      .mockResolvedValueOnce(jsonResponse({ comments: [] }))
      .mockReturnValueOnce(reconcileComments.promise);
    mocks.commentsPost.mockRejectedValueOnce(new TypeError("Failed to fetch"));

    renderCommentsPanel();

    const textarea = await screen.findByPlaceholderText("Write a comment...");
    fireEvent.change(textarea, { target: { value: "Network glitch note" } });
    fireEvent.click(screen.getByRole("button", { name: "Comment" }));

    await waitFor(() => {
      expect(screen.getByText("Checking status")).toBeTruthy();
    });

    reconcileComments.resolve(
      jsonResponse({
        comments: [
          {
            kind: "comment",
            id: "cmt_srv",
            threadId: "thr_1",
            authorUserId: "usr_bob",
            anchorMessageId: null,
            body: "Network glitch note",
            createdAt: 2000,
            updatedAt: 2000,
            deletedAt: null,
          },
        ],
      } satisfies ThreadCommentsResponse),
    );

    await waitFor(() => {
      expect(screen.queryByText("Checking status")).toBeNull();
      expect(screen.getByText("Network glitch note")).toBeTruthy();
    });
  });

  it("renders read-only without comment box for view-only teammates", async () => {
    mocks.visibilityGet.mockResolvedValue(
      jsonResponse({
        visibility: "workspace",
        canManage: false,
        effectivePermission: "view",
      } satisfies ResourceVisibilityResponse),
    );
    mocks.commentsGet.mockResolvedValue(
      jsonResponse({
        comments: [
          {
            kind: "comment",
            id: "cmt_1",
            threadId: "thr_1",
            authorUserId: "usr_bob",
            anchorMessageId: null,
            body: "FYI review note",
            createdAt: 1000,
            updatedAt: 1000,
            deletedAt: null,
          },
        ],
      } satisfies ThreadCommentsResponse),
    );

    renderCommentsPanel();

    await screen.findByText("FYI review note");
    expect(screen.queryByPlaceholderText("Write a comment...")).toBeNull();
    expect(screen.queryByRole("button", { name: /Edit comment/i })).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Delete comment/i }),
    ).toBeNull();
  });

  it("allows author to edit/delete own comment and owner to moderate teammate comments", async () => {
    mocks.teamMe = makeTeamMe("usr_owner", "owner");
    mocks.visibilityGet.mockResolvedValue(
      jsonResponse({
        visibility: "restricted",
        canManage: true,
        effectivePermission: "owner",
      } satisfies ResourceVisibilityResponse),
    );
    mocks.commentsGet.mockResolvedValue(
      jsonResponse({
        comments: [
          {
            kind: "comment",
            id: "cmt_owner",
            threadId: "thr_1",
            authorUserId: "usr_owner",
            anchorMessageId: null,
            body: "Owner original",
            createdAt: 1000,
            updatedAt: 1000,
            deletedAt: null,
          },
          {
            kind: "comment",
            id: "cmt_bob",
            threadId: "thr_1",
            authorUserId: "usr_bob",
            anchorMessageId: null,
            body: "Teammate comment",
            createdAt: 1100,
            updatedAt: 1100,
            deletedAt: null,
          },
        ],
      } satisfies ThreadCommentsResponse),
    );
    mocks.commentPatch.mockResolvedValueOnce(
      jsonResponse({
        comment: {
          kind: "comment",
          id: "cmt_owner",
          threadId: "thr_1",
          authorUserId: "usr_owner",
          anchorMessageId: null,
          body: "Owner edited",
          createdAt: 1000,
          updatedAt: 2000,
          deletedAt: null,
        },
      }),
    );
    mocks.commentDelete.mockResolvedValueOnce(jsonResponse({ ok: true }));

    renderCommentsPanel();

    await screen.findByText("Owner original");
    expect(
      screen.getByRole("button", { name: "Edit comment by Alex" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Edit comment by Bob Builder" }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Delete comment by Bob Builder" }),
    ).toBeTruthy();

    fireEvent.click(
      screen.getByRole("button", { name: "Edit comment by Alex" }),
    );
    const editBox = screen.getByLabelText("Edit comment");
    fireEvent.change(editBox, { target: { value: "Owner edited" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(screen.getByText("Owner edited")).toBeTruthy();
    });

    fireEvent.click(
      screen.getByRole("button", { name: "Delete comment by Bob Builder" }),
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: "Confirm delete comment by Bob Builder",
      }),
    );
    await waitFor(() => {
      expect(screen.queryByText("Teammate comment")).toBeNull();
    });
  });
});
