// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { Environment, Host, ThreadWithRuntime } from "@omnyo/domain";
import { makeHost as makeHostFixture } from "@omnyo/test-helpers/domain-fixtures";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getThreadRoutePath } from "@/lib/route-paths";
import { ContinueInOwnChatBar } from "./ContinueInOwnChatBar";

const mocks = vi.hoisted(() => ({
  hosts: [] as Host[],
  environments: [] as Environment[],
  providers: [] as Array<{ id: string; displayName: string }>,
  navigate: vi.fn(),
  continuePost: vi.fn(),
}));

vi.mock("@/components/ui/app-route-anchor", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/components/ui/app-route-anchor")>();

  return {
    ...actual,
    useImmediateRouteNavigate: () => mocks.navigate,
  };
});

vi.mock("@/hooks/queries/host-queries", () => ({
  useHosts: () => ({ data: mocks.hosts, isLoading: false }),
}));

vi.mock("@/hooks/queries/system-queries", () => ({
  useSystemProviders: () => ({ data: mocks.providers, isLoading: false }),
}));

vi.mock("@/lib/sdk", () => ({
  sdk: {
    environments: {
      list: vi.fn(async () => mocks.environments),
    },
  },
}));

vi.mock("@/lib/api-server", () => ({
  apiClient: {
    threads: {
      ":id": {
        "continue-in-my-own-chat": {
          $post: mocks.continuePost,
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

function makeHost(
  id: string,
  name: string,
  status: "connected" | "disconnected",
): Host {
  return makeHostFixture({
    id,
    name,
    status,
  });
}

function renderContinueBar(
  props?: Partial<React.ComponentProps<typeof ContinueInOwnChatBar>>,
) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <ContinueInOwnChatBar
        threadId="thr_shared"
        threadTitle="Shared debugging session"
        projectId="proj_1"
        defaultProviderId="codex"
        effectivePermission="view"
        {...props}
      />
    </QueryClientProvider>,
  );
}

describe("ContinueInOwnChatBar", () => {
  beforeEach(() => {
    mocks.hosts = [
      makeHost("host_offline", "Backup PC", "disconnected"),
      makeHost("host_mac", "Alex Mac", "connected"),
    ];
    mocks.environments = [];
    mocks.providers = [{ id: "codex", displayName: "Codex" }];
    mocks.navigate.mockReset();
    mocks.continuePost.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it("defaults to connected host, calls continue-in-my-own-chat, and navigates to the new thread", async () => {
    mocks.continuePost.mockResolvedValueOnce(
      jsonResponse(
        {
          id: "thr_personal_new",
          projectId: "proj_1",
        } as ThreadWithRuntime,
        201,
      ),
    );

    renderContinueBar({ effectivePermission: "view" });

    expect(
      screen.queryByRole("button", { name: "Reply with comment" }),
    ).toBeNull();

    const button = await screen.findByRole("button", {
      name: "Continue in my own chat",
    });

    fireEvent.click(button);

    await waitFor(() => {
      expect(mocks.continuePost).toHaveBeenCalledTimes(1);
    });

    const callArg = mocks.continuePost.mock.calls[0]![0];
    expect(callArg.param).toEqual({ id: "thr_shared" });
    expect(callArg.json.submissionId).toMatch(/^sub_[0-9a-f]{32}$/);
    expect(callArg.json.environment).toEqual({
      type: "host",
      hostId: "host_mac",
      workspace: { type: "personal" },
    });
    expect(callArg.json.providerId).toBe("codex");
    expect(callArg.json.input).toEqual([
      { type: "text", text: "Continue from this shared chat." },
    ]);

    expect(mocks.navigate).toHaveBeenCalledWith(
      getThreadRoutePath({
        projectId: "proj_1",
        threadId: "thr_personal_new",
      }),
    );
  });

  it("exposes Reply with comment when permission is comment and sends typed instruction", async () => {
    const onReplyWithComment = vi.fn();
    mocks.continuePost.mockResolvedValueOnce(
      jsonResponse(
        {
          id: "thr_personal_2",
          projectId: "proj_1",
        } as ThreadWithRuntime,
        201,
      ),
    );

    renderContinueBar({
      effectivePermission: "comment",
      onReplyWithComment,
    });

    const replyButton = screen.getByRole("button", {
      name: "Reply with comment",
    });

    fireEvent.click(replyButton);
    expect(onReplyWithComment).toHaveBeenCalledTimes(1);

    const promptInput = screen.getByLabelText(
      "Follow-up prompt for your own chat",
    );

    fireEvent.change(promptInput, {
      target: { value: "Verify the migration script" },
    });

    fireEvent.click(
      screen.getByRole("button", { name: "Continue in my own chat" }),
    );

    await waitFor(() => {
      expect(mocks.continuePost).toHaveBeenCalledTimes(1);
    });
    expect(mocks.continuePost.mock.calls[0]![0].json.input).toEqual([
      { type: "text", text: "Verify the migration script" },
    ]);
  });

  it("renders accessible error alert when continuation fails", async () => {
    mocks.continuePost.mockResolvedValueOnce(
      jsonResponse({ error: "continuation_context_too_large" }, 413),
    );

    renderContinueBar();

    fireEvent.click(
      await screen.findByRole("button", { name: "Continue in my own chat" }),
    );

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain(
        "too large to continue",
      );
    });
    expect(mocks.navigate).not.toHaveBeenCalled();
  });
});
