// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { makeSidebarBootstrapResponse } from "@/test/fixtures/projects";
import { NativeShellInboxPage } from "./NativeShellInboxPage";

const mocks = vi.hoisted(() => ({ failed: false }));

vi.mock("@/hooks/queries/sidebar-navigation-query", () => ({
  useSidebarNavigation: () => ({
    data: mocks.failed ? undefined : makeSidebarBootstrapResponse(),
    isError: mocks.failed,
  }),
}));

vi.mock("@/components/approvals/AutomationApprovals", () => ({
  AutomationApprovals: ({ surface }: { surface: string }) => (
    <div>Approvals in {surface}</div>
  ),
}));

afterEach(cleanup);

it("keeps approvals reachable if the chat list fails or is empty", () => {
  const page = () => (
    <MemoryRouter>
      <NativeShellInboxPage />
    </MemoryRouter>
  );

  mocks.failed = true;
  const { rerender } = render(page());
  const approvals = screen.getByText("Approvals in inbox");
  expect(screen.getByRole("alert")).toBeTruthy();
  mocks.failed = false;
  rerender(page());
  expect(screen.getByText("Approvals in inbox")).toBe(approvals);
  expect(screen.getByText("No chats to review")).toBeTruthy();
});
