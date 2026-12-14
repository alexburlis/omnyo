// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { FollowCard } from "../components/review-follow-up.js";
import type { FollowDetail } from "../review-follow-up.js";

const navigate = { toPluginPanel: vi.fn(), toThread: vi.fn(), openUrl: vi.fn() };

afterEach(cleanup);

const row: FollowDetail = {
  watchId: "watch",
  project: "Web",
  head: "a".repeat(40),
  observedAt: 100,
  version: "current",
  review: "Requested",
  merge: null,
  work: null,
  deployment: null,
  history: [],
  workers: [
    { id: "first", label: "One" },
    { id: "second", label: "Two" },
  ],
  obligations: [
    { kind: "draft", id: "draft", revision: "v1", label: "Reply", threadId: "thr_private" },
  ],
  events: [
    {
      kind: "comment",
      id: "1",
      revision: "1",
      summary: "Change the example",
      url: "https://github.com/example/web/pull/42",
      at: 100,
    },
  ],
  remaining: { comment: 7, cycles: 2 },
  hold: null,
  canResume: false,
  canTakeOver: false,
  canClose: true,
  held: null,
  delivery: null,
  decision: null,
};

const pull = { repo: "example/web", number: 42 };

it("requires a worker choice before asking for a private explanation", () => {
  const send = vi.fn();
  render(<FollowCard navigate={navigate} pull={pull} row={row} busy={false} send={send} />);
  const action = screen.getByRole("button", { name: /one explanation/ });
  expect(action.hasAttribute("disabled")).toBe(true);
  fireEvent.change(screen.getByRole("combobox", { name: /Worker for Web/ }), {
    target: { value: "second" },
  });
  fireEvent.click(action);
  expect(send).toHaveBeenCalledWith({
    kind: "continue",
    workerId: "second",
    version: "current",
    watchId: "watch",
    batch: "comment",
  });
});

it("keeps a merged PR visible with a draft, cancels by keyboard and opens its owner independently", () => {
  const send = vi.fn();
  render(
    <FollowCard
      navigate={navigate}
      pull={pull}
      row={{
        ...row,
        work: { key: "WEB-1", stage: "Review", at: "2026-02-01" },
        merge: { sha: row.head, at: "2026-02-01" },
        hold: "Merged",
      }}
      busy={false}
      send={send}
    />,
  );
  expect(screen.getByText(/Deployment unknown/)).toBeDefined();
  expect(screen.getByText(/Merged · 2026/)).toBeDefined();
  const review = screen.getByRole("button", { name: /Review closure/ });
  fireEvent.click(review);
  expect(screen.getByRole("button", { name: "Take over" }).hasAttribute("disabled")).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: /closure in Work/ }));
  expect(navigate.toPluginPanel).toHaveBeenCalledWith("tasks", { subPath: "work/all?item=WEB-1" });
  fireEvent.keyDown(screen.getByText("Keep open"), { key: "Escape" });
  expect(document.activeElement).toBe(review);
  fireEvent.click(screen.getByRole("button", { name: "Open Reply" }));
  expect(navigate.toThread).toHaveBeenCalledWith("thr_private");
  expect(send).not.toHaveBeenCalled();
  fireEvent.click(review);
  fireEvent.click(screen.getByText("Close after settlement"));
  expect(send).toHaveBeenCalledWith({
    kind: "disposition",
    choice: "close-after-settlement",
    version: "current",
    watchId: "watch",
  });
});
