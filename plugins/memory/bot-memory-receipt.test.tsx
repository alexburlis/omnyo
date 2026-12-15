// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { BotLearningControls, BotMemoryReceipt } from "./bot-memory-receipt.js";
import { fact, fixture, permitted, space } from "./bot-memory-fixture.js";
import { learningDefaults, saveSettings, settings } from "./bot-memory-turn.js";
import { markWrong } from "./bot-memory-context.js";
import { Knowledge } from "./bot-memory-data.js";

afterEach(cleanup);

it("shows the effective personal default, remembers independent changes and discloses restrictions", () => {
  const f = fixture();
  const allowed = { ...permitted, reflection: false };

  const form = render(
    <BotLearningControls
      project="Web"
      allowed={allowed}
      value={learningDefaults(true, allowed)}
      onChange={(values) =>
        saveSettings(f.library.db, f.access, allowed, 0, values)
      }
    />,
  );

  const toggle = form.getByRole("checkbox", { name: "Save automatically" });
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  expect(
    form
      .getByRole("checkbox", { name: /reflection.*Restricted/ })
      .hasAttribute("disabled"),
  ).toBe(true);
  fireEvent.click(toggle);
  const reopened = fixture(f.capture());
  expect(
    settings(new Knowledge(reopened.library.db, reopened.access), allowed)
      .effective,
  ).toEqual({
    automatic: false,
    remember: true,
    recall: true,
    reflection: false,
  });
  reopened.library.db.close();
});

it("opens a scoped version, excludes it without deletion and hides withdrawn text", async () => {
  const f = fixture();
  const ref = f.save(f.repair).heads[0]!;
  const c = f.context("B");
  const block = c.prepare({ kind: "start" }, space);
  c.provided(block.batch!);
  const opened: string[] = [];

  const props = {
    onOpen: (h: typeof ref) => opened.push(h.id),
    onWrong: async (h: typeof ref) => {
      markWrong(f.library, f.turn("B"), h, f.access);
    },
  };

  const page = render(<BotMemoryReceipt receipt={c.receipt()} {...props} />);
  const trigger = page.getByRole("button", { name: "What reached this turn?" });
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(trigger);
  expect(page.getByText(/Provided to this turn/)).toBeTruthy();
  fireEvent.click(page.getByRole("button", { name: /Open Generate/ }));
  expect(opened).toEqual([ref.id]);
  const wrong = page.getByRole("button", { name: /Wrong for this task/ });
  fireEvent.click(wrong);
  await waitFor(() =>
    expect(page.getByRole("status").textContent).toMatch(/Excluded/),
  );
  expect(c.receipt().items[0]?.feedback).toBe("wrong");
  expect(f.library.store.get(f.access, ref.id)?.fact.value).toBe(
    f.repair.value,
  );
  fireEvent.keyDown(wrong, { key: "Escape" });
  expect(document.activeElement).toBe(trigger);
  f.revoked.add("repo");
  page.rerender(<BotMemoryReceipt receipt={c.receipt()} {...props} />);
  fireEvent.click(trigger);
  expect(page.queryByText(/Generate fixture/)).toBeNull();
  expect(page.getByText(/Start a clean context/)).toBeTruthy();
  f.library.db.close();
});

it("shows abstention and withholds both sides of a conflict", () => {
  const f = fixture();
  f.task.operation = "live";
  const c = f.context("easy");
  c.prepare({ kind: "start" }, space);

  const props = {
    onWrong: async () => {
      throw new Error("No entry");
    },
    onOpen: () => {
      throw new Error("No entry");
    },
  };

  const page = render(<BotMemoryReceipt receipt={c.receipt()} {...props} />);
  fireEvent.click(
    page.getByRole("button", { name: "What reached this turn?" }),
  );
  expect(page.getByText(/No memory used/)).toBeTruthy();
  const a = f.save(fact("first", "fixture value")).heads[0]!;
  f.save(
    fact("second", "other fixture", {
      links: [{ ...a, relation: "contradicts" }],
    }),
  );
  f.task.operation = "recall";
  const next = f.context("conflict");
  next.prepare({ kind: "start" }, space);
  page.rerender(<BotMemoryReceipt receipt={next.receipt()} {...props} />);
  expect(page.getByText(/Review the disagreement/)).toBeTruthy();
  expect(page.queryByText(/fixture/)).toBeNull();
  f.library.db.close();
});

it("resolves a private run from its route and removes the receipt on access loss", async () => {
  const { loadPluginApp, renderSlot } =
    await import("@omnyo/plugin-sdk/testing/app");

  const app = await loadPluginApp(() => import("./app"));
  const f = fixture();
  f.save(f.repair);
  const context = f.context("B");
  const block = context.prepare({ kind: "start" }, space);
  context.provided(block.batch!);
  const target = { projectId: "web", assignmentId: "a", generation: 1 };
  const panel = app.navPanels.find((p) => p.path === "knowledge")!;
  let allowed = true;

  const view = renderSlot(
    panel,
    { subPath: "web/a/1/turn/B" },
    {
      rpc: {
        botMemoryTargets: () =>
          allowed ? [{ target, name: "Reviewer", project: "Web" }] : [],
        botLearningSettings: () => ({
          revision: 0,
          canChange: true,
          allowed: permitted,
          effective: permitted,
        }),
        botMemoryList: () => f.library.store.list(f.access),
        botContextReceipt: (input: unknown) => {
          expect(input).toEqual({ target, turnId: "B" });

          return context.receipt();
        },
      },
    },
  );

  await view.findByText(/Provided to this turn/);
  expect(
    view.getByRole("button", { name: /Wrong for this task/ }),
  ).toBeTruthy();
  allowed = false;
  await view.behavior.emitRealtime("bot-knowledge-changed", {});
  await view.findByText(/no longer available/);
  expect(view.queryByText(/Provided to this turn/)).toBeNull();
  view.unmount();
  f.library.db.close();
});
