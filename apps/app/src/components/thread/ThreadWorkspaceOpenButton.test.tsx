// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { WorkspaceOpenTarget } from "@omnyo/host-daemon-contract";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import { ThreadWorkspaceOpenButton } from "./ThreadWorkspaceOpenButton";

afterEach(cleanup);

const vscode: WorkspaceOpenTarget = {
  capabilities: { openDirectory: true, openFile: true, openFileAtLine: true },
  id: "vscode",
  label: "VS Code",
};

it("renders the app logo and chevron as one tight pill with two click targets and no fractured border", () => {
  const onOpenPreferredTarget = vi.fn(async () => {});

  render(
    <TooltipProvider>
      <ThreadWorkspaceOpenButton
        preferredTarget={vscode}
        targets={[vscode]}
        onOpenPreferredTarget={onOpenPreferredTarget}
        onOpenTarget={vi.fn(async () => {})}
      />
    </TooltipProvider>,
  );

  const primary = screen.getByRole("button", {
    name: "Open workspace in VS Code",
  });

  const chevron = screen.getByRole("button", {
    name: "Choose another app to open workspace",
  });

  expect(primary.getAttribute("data-app-command")).toBe(
    "workspace.openPreferred",
  );

  expect(primary.classList.contains("pr-0")).toBe(true);
  expect(chevron.classList.contains("pl-0.5")).toBe(true);
  expect(primary.classList.contains("hover:bg-transparent")).toBe(true);
  expect(chevron.classList.contains("hover:bg-transparent")).toBe(true);
  expect(primary.classList.contains("border-0")).toBe(true);
  expect(chevron.classList.contains("border-0")).toBe(true);
  expect(primary.classList.contains("hover:border-transparent")).toBe(true);
  expect(chevron.classList.contains("hover:border-transparent")).toBe(true);
  expect(primary.classList.contains("border")).toBe(false);
  expect(chevron.classList.contains("border")).toBe(false);
  expect(primary.classList.contains("hover:border-input")).toBe(false);
  expect(chevron.classList.contains("hover:border-input")).toBe(false);
  expect(
    primary.classList.contains("group-hover/open-in:text-muted-foreground"),
  ).toBe(true);
  const group = primary.closest(".group\\/open-in");
  expect(group?.contains(chevron)).toBe(true);
  expect(group?.classList.contains("hover:bg-state-hover")).toBe(true);

  fireEvent.click(primary);
  expect(onOpenPreferredTarget).toHaveBeenCalledOnce();
});

it("suppresses group hover fill and text brightening while an open action is pending", async () => {
  let resolveOpen!: () => void;

  const onOpenPreferredTarget = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        resolveOpen = resolve;
      }),
  );

  render(
    <TooltipProvider>
      <ThreadWorkspaceOpenButton
        preferredTarget={vscode}
        targets={[vscode]}
        onOpenPreferredTarget={onOpenPreferredTarget}
        onOpenTarget={vi.fn(async () => {})}
      />
    </TooltipProvider>,
  );

  const primary = screen.getByRole("button", {
    name: "Open workspace in VS Code",
  });

  const chevron = screen.getByRole("button", {
    name: "Choose another app to open workspace",
  });

  const group = primary.closest(".group\\/open-in");

  fireEvent.click(primary);

  expect(primary.hasAttribute("disabled")).toBe(true);
  expect(chevron.hasAttribute("disabled")).toBe(true);
  expect(group?.classList.contains("hover:bg-state-hover")).toBe(false);
  expect(
    primary.classList.contains("group-hover/open-in:text-muted-foreground"),
  ).toBe(false);
  expect(
    chevron.classList.contains("group-hover/open-in:text-muted-foreground"),
  ).toBe(false);

  await act(async () => {
    resolveOpen();
  });

  expect(primary.hasAttribute("disabled")).toBe(false);
  expect(chevron.hasAttribute("disabled")).toBe(false);
  expect(group?.classList.contains("hover:bg-state-hover")).toBe(true);
  expect(
    primary.classList.contains("group-hover/open-in:text-muted-foreground"),
  ).toBe(true);
});
