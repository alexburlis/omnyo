// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { makeThread } from "@omnyo/test-helpers/domain-fixtures";
import { afterEach, expect, it, vi } from "vitest";
import { ThreadDeleteDialog } from "./ThreadDeleteDialog";

afterEach(cleanup);

it("allows confirming while loading and blocks only when failed or handoff token is missing", () => {
  const thread = makeThread();
  const onDelete = vi.fn();
  const props = { onDelete, onOpenChange: vi.fn() };
  const button = () => screen.getByRole("button", { name: "Delete thread" });

  const view = render(
    <ThreadDeleteDialog
      {...props}
      target={{ thread, childSummaryState: "loading" }}
    />,
  );

  fireEvent.click(button());
  expect(onDelete).toHaveBeenCalledTimes(1);
  view.rerender(
    <ThreadDeleteDialog
      {...props}
      target={{ thread, childSummaryState: "failed" }}
    />,
  );
  expect(screen.getByText(/Cancel and try again/)).toBeTruthy();
  fireEvent.click(button());
  expect(onDelete).toHaveBeenCalledTimes(1);
  view.rerender(
    <ThreadDeleteDialog
      {...props}
      target={{ thread, childSummaryState: "ready" }}
    />,
  );
  fireEvent.click(button());
  expect(onDelete).toHaveBeenCalledTimes(2);
});

it("distinguishes every affected chat and only confirms a reviewed group", () => {
  const onDelete = vi.fn();
  const thread = makeThread({ id: "thr_first" });

  const handoffDeletion = {
    incomplete: true,
    token: "manual",
    providers: ["codex"],
    memberIds: [thread.id, "thr_second"],
    members: [
      { id: thread.id, providerId: "codex", dependent: false },
      { id: "thr_second", providerId: "codex", dependent: true },
    ],
  };

  const target = {
    thread,
    childSummaryState: "ready" as const,
    handoffDeletion,
  };

  const props = { target, onDelete, onOpenChange: vi.fn() };
  const view = render(<ThreadDeleteDialog {...props} />);
  expect(screen.getByText(/Automatic deletion is paused/)).toBeTruthy();
  expect(screen.getAllByRole("listitem").map((row) => row.textContent)).toEqual(
    ["codex thr_first", "codex thr_second (dependent chat)"],
  );
  fireEvent.click(screen.getByRole("button", { name: "Delete listed chats" }));
  expect(onDelete).toHaveBeenCalledWith(target);
  view.rerender(
    <ThreadDeleteDialog
      {...props}
      target={{
        ...target,
        handoffDeletion: {
          ...handoffDeletion,
          token: undefined,
          blockedReason: "A listed chat is in use.",
        },
      }}
    />,
  );
  expect(screen.getByText(/A listed chat is in use/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Delete listed chats" }));
  expect(onDelete).toHaveBeenCalledOnce();
});
