// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import { discoveryControls, discoveryMigration, getRule } from "./store.js";
import { previewDiscovery } from "./preview.js";
import { DiscoveryPanel, type DiscoveryPanelProps } from "./review.js";
import { draft, fact, monday, owner, weekly } from "./fixtures.test-data.js";

afterEach(cleanup);

function mount(options: Partial<DiscoveryPanelProps> = {}) {
  const db = new Database(":memory:");
  db.exec(discoveryMigration);

  const controls = discoveryControls(db, {
    now: () => monday - 1,
    mayManage: () => true,
    included: () => true,
    bind: vi.fn(),
    stop: async () => "stopped",
  });

  const example = previewDiscovery(
    draft,
    { reads: 1, observations: [fact()], omitted: ["Work"] },
    monday,
  );

  const props: DiscoveryPanelProps = {
    draft,
    current: null,
    example,
    weekly,
    activity: null,
    checkAccess: vi.fn(),
    openRun: vi.fn(),
    once: vi.fn(async () => example),
    review: vi.fn(async (change, input) =>
      controls.review(owner, "routine", change, input),
    ),
    apply: vi.fn(async (proposal, key) => {
      await controls.apply(owner, proposal, key);
    }),
    ...options,
  };

  const mounted = render(<DiscoveryPanel {...props} />);

  function refresh() {
    mounted.rerender(
      <DiscoveryPanel {...props} current={getRule(db, "routine")} />,
    );
  }

  return { db, props, refresh };
}

async function click(name: string) {
  fireEvent.click(await screen.findByRole("button", { name }));
}

it("shows incomplete dry runs without writing and separates save, enable and pause", async () => {
  const { db, props, refresh } = mount();
  await click("Preview with example");
  expect(screen.getByText(/Could not check Work/)).toBeTruthy();
  expect(screen.getByText(/Tests failed/)).toBeTruthy();
  expect(props.once).not.toHaveBeenCalled();
  expect(getRule(db, "routine")).toBeNull();
  await click("Review routine");
  await click("Save disabled rule");
  await waitFor(() => expect(getRule(db, "routine")?.state).toBe("disabled"));
  refresh();
  await click("Review before enabling");
  await click("Enable discovery");
  await waitFor(() => expect(getRule(db, "routine")?.state).toBe("active"));
  refresh();
  expect(screen.getAllByRole("status")).toHaveLength(1);
  await click("Pause discovery");
  await click("Pause discovery");
  await waitFor(() => expect(getRule(db, "routine")?.state).toBe("paused"));
  refresh();
  expect(screen.getByText("Review before resuming")).toBeTruthy();
  db.close();
});

it("preserves the proposed cadence on Escape, restores focus and requires weekly confirmation", async () => {
  const { db, refresh } = mount();
  await click("Review routine");
  await click("Save disabled rule");
  await waitFor(() => expect(getRule(db, "routine")?.state).toBe("disabled"));
  refresh();
  await click("Review before enabling");
  await click("Enable discovery");
  await waitFor(() => expect(getRule(db, "routine")?.state).toBe("active"));
  refresh();
  const before = getRule(db, "routine");
  fireEvent.click(screen.getByText("Timing and limits"));
  fireEvent.change(screen.getByLabelText("Proposed schedule"), {
    target: { value: "0 9,12 * * 1-5" },
  });
  fireEvent.click(screen.getByLabelText("Weekly exploratory review"));
  await click("Review changes");

  const approve = await screen.findByRole("button", {
    name: "Approve changes",
  });

  expect(approve.hasAttribute("disabled")).toBe(true);
  expect(screen.getByText(/Current ·/)).toBeTruthy();
  expect(screen.getByText(/Proposed ·/)).toBeTruthy();
  expect(document.activeElement?.tagName).toBe("H3");
  fireEvent.keyDown(approve, { key: "Escape" });
  expect(document.activeElement?.textContent).toBe("Review changes");
  expect(getRule(db, "routine")).toEqual(before);
  expect(screen.getByDisplayValue("Weekdays at 09:00 and 12:00")).toBeTruthy();
  await click("Review changes");
  fireEvent.click(
    await screen.findByLabelText(
      "Confirm this account, weekly schedule and cap",
    ),
  );
  await click("Approve changes");
  await waitFor(() =>
    expect(getRule(db, "routine")?.mandate.weekly).toEqual(weekly),
  );
  db.close();
});

it("explains an unavailable weekly route and holds after an uncertain command", async () => {
  const { db } = mount({
    weekly: null,
    apply: async () => {
      throw new Error("unknown");
    },
  });

  fireEvent.click(screen.getByText("Timing and limits"));
  expect(
    screen.getByLabelText("Weekly exploratory review").hasAttribute("disabled"),
  ).toBe(true);
  expect(screen.getByText(/Verify included capacity/)).toBeTruthy();
  await click("Review routine");
  await click("Save disabled rule");
  expect(await screen.findByText(/Outcome unknown/)).toBeTruthy();
  expect(screen.queryAllByRole("button")).toHaveLength(0);
  db.close();
});

it("requires a selected source and explicit Luna enrollment before saving the reviewed routine", async () => {
  const lunaBinding = "a".repeat(64);
  const { db, props } = mount({ lunaBinding });
  fireEvent.click(screen.getByText("Timing and limits"));
  const selected = screen.getByLabelText(/github.watch/);
  fireEvent.click(selected);
  expect(
    screen
      .getByRole("button", { name: "Review routine" })
      .hasAttribute("disabled"),
  ).toBe(true);
  fireEvent.click(selected);
  const enroll = screen.getByLabelText("Include in Luna’s private brief");
  expect(enroll).toHaveProperty("checked", false);
  fireEvent.click(enroll);
  await click("Review routine");
  await click("Save disabled rule");
  await waitFor(() =>
    expect(getRule(db, "routine")?.mandate).toMatchObject({
      mode: "luna",
      lunaBinding,
      sources: draft.sources,
    }),
  );
  expect(props.once).not.toHaveBeenCalled();
  db.close();
});
