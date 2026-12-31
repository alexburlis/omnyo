// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup } from "@testing-library/react";
import { checkBoardMove } from "./board-stability.js";
import { mountProjectBoard } from "./project-board.js";
import { mountWorkBoard } from "./work-board.js";

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(cleanup);

describe.each([
  ["project", mountProjectBoard],
  ["Work", mountWorkBoard],
] as const)("%s board continuity", (_, mount) => {
  it("keeps the dropped card through a stale read and confirmation", () =>
    checkBoardMove(mount, true));
  it("only rolls back once the write is rejected", () =>
    checkBoardMove(mount, false));
});

it("keeps a confirmed project move when the old reconnect read arrives late", () =>
  checkBoardMove(
    (commit, browser) => mountProjectBoard(commit, browser, true),
    true,
  ));

it.each([
  ["missing", "expected one copy, found 0"],
  ["duplicate", "expected one copy, found 2"],
  ["snap back", "expected in_progress, saw todo"],
  ["skeleton", "loading placeholder"],
  ["blur", "lost neighbor focus"],
])(
  "remembers a single bad commit after recovery (%s)",
  async (defect, reason) => {
    const run = checkBoardMove((commit, browser) => {
      const fixture = mountProjectBoard(commit, browser);

      return {
        ...fixture,
        async refresh(confirmed) {
          await fixture.refresh(confirmed);

          if (confirmed) return;

          const card = document.querySelector<HTMLElement>(fixture.card)!;

          const neighbor = document.querySelector<HTMLElement>(
            fixture.neighbor,
          )!;

          const lane = card.closest<HTMLElement>("[data-board-column]")!;
          const duplicate = card.cloneNode(true) as HTMLElement;

          if (defect === "missing") card.remove();

          if (defect === "duplicate") lane.append(duplicate);

          if (defect === "snap back")
            lane.setAttribute(fixture.lane, fixture.from);

          if (defect === "skeleton")
            lane.setAttribute("data-board-loading", "");

          if (defect === "blur") neighbor.blur();
          commit();
          duplicate.remove();

          if (!card.isConnected) lane.append(card);
          lane.setAttribute(fixture.lane, fixture.to);
          lane.removeAttribute("data-board-loading");
          neighbor.focus();
          commit();
        },
      };
    }, true);

    await expect(run).rejects.toThrow(reason);
  },
);
