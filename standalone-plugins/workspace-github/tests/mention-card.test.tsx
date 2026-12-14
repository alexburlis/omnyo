// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MentionCard } from "../components/mention-card.js";
import type { MentionGroup } from "../mentions.js";

afterEach(cleanup);

const target = { repo: "org/project", kind: "pr", number: 5 } as const;

const group: MentionGroup = {
  handle: "reviewer",
  mode: "app",
  state: "current",
  observed: 1234,
  retryAt: null,
  expires: null,
  drafts: [
    {
      draftId: "first",
      sourceId: "C1",
      conversation: "conversation",
      anchor: "T1",
      author: "mia",
      url: "https://github.com/org/project/pull/5#discussion_r21",
      revision: "2026-01-03T03:04:05Z",
      previousRevision: "2026-01-02T03:04:05Z",
      verified: 1234,
      transport: "both",
      kind: "inline",
      state: "ready",
      body: "Build failed.",
      version: 0,
    },
  ],
};

it("keeps a single private reply, shows its current evidence and saves locally", async () => {
  const save = vi.fn(async () => {});
  render(<MentionCard group={group} target={target} save={save} refresh={vi.fn()} />);
  expect(screen.getByText("org/project · PR #5")).toBeTruthy();
  expect(screen.getByText(/comment changed/)).toBeTruthy();
  expect(screen.getByRole("link").getAttribute("href")).toBe(group.drafts[0].url);
  expect(screen.getByText(/Relay and refresh/)).toBeTruthy();
  expect(screen.getAllByRole("button")).toHaveLength(1);
  const input = screen.getByRole("textbox");
  fireEvent.change(input, { target: { value: "Private note" } });
  fireEvent.keyDown(input, { key: "Escape" });
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: /Save Private reply/ }));
  await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Saved privately."));
  expect(save).toHaveBeenCalledWith(group.drafts[0], "Private note");
});

it("retains a failed edit and offers only refresh while the source is held", async () => {
  const refresh = vi.fn();

  const save = vi.fn(async () => {
    throw new Error("changed");
  });

  const { rerender } = render(
    <MentionCard group={group} target={target} save={save} refresh={refresh} />,
  );

  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Unfinished" } });
  fireEvent.click(screen.getByRole("button"));
  await waitFor(() => expect(screen.getByRole("status").textContent).toContain("held"));
  expect(document.activeElement).toBe(screen.getByRole("textbox"));
  expect(screen.getByDisplayValue("Unfinished")).toBeTruthy();
  rerender(
    <MentionCard
      group={{ ...group, state: "gap" }}
      target={target}
      save={save}
      refresh={refresh}
    />,
  );
  expect(screen.queryByRole("textbox")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /Refresh comment/ }));
  expect(refresh).toHaveBeenCalledOnce();
  rerender(
    <MentionCard
      group={{ ...group, state: "unavailable", retryAt: Date.now() + 60_000 }}
      target={target}
      save={save}
      refresh={refresh}
    />,
  );
  expect(screen.getByRole("status").textContent).toContain("Last checked");
  expect(screen.getByRole("button").hasAttribute("disabled")).toBe(true);
});

it("keeps local edits separate when another client saved a newer version", () => {
  const save = vi.fn();
  const refresh = vi.fn();

  const { rerender } = render(
    <MentionCard group={group} target={target} save={save} refresh={refresh} />,
  );

  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Local" } });
  const newer = { ...group, drafts: [{ ...group.drafts[0], version: 1, body: "Other device" }] };
  rerender(<MentionCard group={newer} target={target} save={save} refresh={refresh} />);
  expect(screen.getByDisplayValue("Local")).toBeTruthy();
  expect(screen.getByRole("button", { name: /Save Private/ }).hasAttribute("disabled")).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: /Load saved/ }));
  expect(screen.getByDisplayValue("Other device")).toBeTruthy();
  expect(save).not.toHaveBeenCalled();
});
