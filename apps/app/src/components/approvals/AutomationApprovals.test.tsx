// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Provider } from "jotai";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Approval } from "omnyo-plugin-automations/script-approval-schema";
import {
  AutomationApprovals,
  usePendingApprovalCount,
} from "./AutomationApprovals";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  owner: true,
  changes: new Set<(event: { entity: string }) => void>(),
  listeners: new Set<(event: { pluginId: string; channel: string }) => void>(),
}));

vi.mock("@/lib/sdk", () => ({ sdk: { plugins: { callRpc: mocks.rpc } } }));

vi.mock("@/lib/ws", () => ({
  wsManager: {
    onPluginSignal(fn: (event: { pluginId: string; channel: string }) => void) {
      mocks.listeners.add(fn);

      return () => mocks.listeners.delete(fn);
    },
    onChanged(fn: (event: { entity: string }) => void) {
      mocks.changes.add(fn);

      return () => mocks.changes.delete(fn);
    },
    onConnected: () => () => {},
  },
}));

vi.mock("@/lib/team", () => ({
  useTeamMe: () => ({
    data: { role: mocks.owner ? "owner" : "member", userId: "owner" },
  }),
}));

vi.mock("@/hooks/queries/plugin-settings-queries", () => ({
  usePluginList: () => ({
    data: {
      plugins: [{ id: "automations", enabled: true, status: "running" }],
    },
  }),
}));

vi.mock("@/components/ui/app-route-anchor", () => ({
  RouteAnchor: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

vi.mock("@/components/sidebar/sidebarScope", () => ({
  INBOX_SIDEBAR_SCOPE: { kind: "inbox" },
  sidebarSpaceRoute: () => "/plugins/chat-topics/inbox",
}));

const request: Approval = {
  id: "req1",
  name: "Keep eval history",
  threadId: "chat",
  projectId: "project",
  automationId: "automation",
  hostId: "air",
  hostName: "MacBook Air",
  cron: "14 * * * *",
  timezone: "UTC",
  scheduleLabel: "Every hour at 14 minutes past the hour",
  state: "pending",
  review: "a".repeat(64),
  unavailable: null,
  runStatus: null,
  nextRunAt: null,
};

let current: Approval;

function Count() {
  return <output data-testid="count">{usePendingApprovalCount()}</output>;
}

function open() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  render(
    <Provider>
      <QueryClientProvider client={client}>
        <Count />
        <div data-testid="inbox">
          <AutomationApprovals surface="inbox" />
        </div>
        <div data-testid="chat">
          <AutomationApprovals surface="chat" threadId="chat" />
        </div>
        <div data-testid="other">
          <AutomationApprovals surface="chat" threadId="different" />
        </div>
      </QueryClientProvider>
    </Provider>,
  );

  return {
    chat: within(screen.getByTestId("chat")),
    inbox: within(screen.getByTestId("inbox")),
  };
}

function signal() {
  act(() => {
    for (const receive of mocks.listeners)
      receive({ pluginId: "automations", channel: "automations" });
  });
}

beforeEach(() => {
  current = { ...request };
  mocks.owner = true;
  localStorage.clear();
  mocks.rpc
    .mockReset()
    .mockImplementation(async ({ method, input, outputSchema }) => {
      if (method === "automation_approvals")
        return outputSchema.parse({ requests: [current] });

      if (method === "automation_approval_detail")
        return outputSchema.parse({
          interpreter: "sh",
          script: "echo hello",
          workingDirectory: "automation-storage",
          timeoutMs: 1000,
          envKeys: ["MODE"],
        });

      if (method !== "automation_approval_decide")
        throw Error("unexpected rpc");
      current = {
        ...current,
        state:
          input.action === "approve"
            ? "approved"
            : input.action === "revoke"
              ? "revoked"
              : "declined",
        review: "b".repeat(64),
        runStatus: input.action === "approve" ? "running" : null,
      };

      return outputSchema.parse({ ok: true });
    });
});

afterEach(() => {
  cleanup();
  expect(mocks.listeners.size).toBe(0);
  expect(mocks.changes.size).toBe(0);
});

it("shares one live request with Inbox, defers only the originating prompt and verifies the run separately", async () => {
  const { chat, inbox } = open();
  await chat.findByText("Allow & start");
  expect(mocks.listeners.size).toBe(1);
  expect(screen.getByTestId("count").textContent).toBe("1");
  expect(screen.getByTestId("other").textContent).toBe("");
  expect(mocks.rpc).toHaveBeenCalledTimes(1);
  fireEvent.click(chat.getByText("Later"));
  expect(chat.queryByText("Allow & start")).toBeNull();
  expect(chat.getByRole("link").getAttribute("href")).toBe(
    "/plugins/chat-topics/inbox",
  );
  expect(mocks.rpc).toHaveBeenCalledTimes(1);
  fireEvent.click(inbox.getByText("Allow & start"));
  await inbox.findByText("First run in progress");
  expect(mocks.rpc).toHaveBeenCalledWith(
    expect.objectContaining({
      method: "automation_approval_decide",
      input: { id: request.id, action: "approve", review: request.review },
    }),
  );
  expect(screen.getByTestId("count").textContent).toBe("0");
  expect(chat.queryByRole("link")).toBeNull();
  current = {
    ...current,
    runStatus: "succeeded",
    nextRunAt: Date.now() + 1000,
  };
  signal();
  await inbox.findByText("First run succeeded");
  fireEvent.click(inbox.getByText("Revoke access"));
  await inbox.findByText("Access revoked");
});

it("loads script details only on demand and declines in chat without starting", async () => {
  const { chat, inbox } = open();
  fireEvent.click(await chat.findByText("Review script and access"));
  await chat.findByText("echo hello");
  expect(chat.getByText("Variables · MODE")).toBeTruthy();
  fireEvent.click(chat.getByText("Decline"));
  await chat.findByText("Declined");
  await waitFor(() => expect(inbox.queryByText("Allow & start")).toBeNull());
  expect(
    mocks.rpc.mock.calls
      .filter(([call]) => call.method === "automation_approval_decide")
      .map(([call]) => call.input.action),
  ).toEqual(["decline"]);
});

it("keeps unavailable devices blocked, updates both views when another device decides", async () => {
  current = { ...request, unavailable: "Offline" };
  const { chat, inbox } = open();
  expect(
    (await chat.findByText("Allow & start")).closest("button")?.disabled,
  ).toBe(true);
  expect(inbox.getByText("Offline")).toBeTruthy();
  expect(inbox.getByText(/hour \(UTC\)/)).toBeTruthy();
  expect(inbox.getByText("Open chat").getAttribute("href")).toContain("chat");
  current = { ...request, confirmOnDesktop: true };
  act(() => {
    for (const receive of mocks.changes) receive({ entity: "host" });
  });
  await chat.findByText("aaaaaaaa");
  expect(chat.getByText("Allow & start").closest("button")?.disabled).toBe(
    false,
  );
  current = { ...request, state: "approved", runStatus: "failed" };
  signal();
  await chat.findByText("First run failed");
  expect(inbox.queryByText("Allow & start")).toBeNull();
  expect(screen.getByTestId("count").textContent).toBe("0");
});

it("does not ask for approvals for a non-owner", () => {
  mocks.owner = false;
  open();
  expect(mocks.rpc).not.toHaveBeenCalled();
});
