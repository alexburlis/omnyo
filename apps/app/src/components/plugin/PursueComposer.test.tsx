// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@omnyo/plugin-sdk/testing/app";
import { afterEach, expect, it, vi } from "vitest";

afterEach(cleanup);

const goal = {
  objective: "Verify the recovery plan",
  iterations: 0,
  maxIterations: 12,
  status: "active",
  lastVerdict: null,
};

const [loadPursue] = Object.values(
  import.meta.glob<{ default: unknown }>(
    "../../../../../standalone-plugins/pursue/app.tsx",
  ),
);

async function mountPursue(
  layout: "compact" | "expanded",
  initial: Record<string, typeof goal> = { first: goal },
) {
  const app = await loadPluginApp(loadPursue);

  const banner = app.composerCustomizations
    .filter((entry) => entry.scopes?.includes("thread"))
    .flatMap((entry) => entry.banners ?? [])
    .find((entry) => entry.id === "goal");

  const dialog = app.appOverlays.find((entry) => entry.id === "goal-dialog");

  if (!banner || !dialog)
    throw new Error("Missing Pursue goal banner or dialog");
  expect(banner.experimental_placement).toBe("adjacent-to-composer");

  const goals = vi.fn(
    async (): Promise<{ goals: Record<string, typeof goal> }> => ({
      goals: initial,
    }),
  );

  const options = {
    composer: { layout, scope: { kind: "thread" as const, threadId: "first" } },
    rpc: { pursue_goals: goals },
    resourceScope: {},
  };

  renderSlot(dialog, {}, options);
  const slot = renderSlot(banner, {}, options);

  return { slot, goals };
}

it("shows a newly set goal in an open chat and removes it on clear", async () => {
  const { slot, goals } = await mountPursue("expanded", {});
  await waitFor(() => expect(goals).toHaveBeenCalledTimes(1));
  expect(slot.container.textContent).toBe("");

  goals.mockResolvedValue({ goals: { first: goal } });
  await slot.behavior.emitRealtime("pursue-changed", { threadId: "first" });
  await screen.findByText("Pursue active");

  goals.mockResolvedValue({ goals: {} });
  await slot.behavior.emitRealtime("pursue-changed", { threadId: "first" });
  await waitFor(() => expect(slot.container.textContent).toBe(""));
});

it("offers a retry instead of presenting a failed refresh as live", async () => {
  const { slot, goals } = await mountPursue("compact");
  await screen.findByText("Pursue active");
  goals.mockRejectedValueOnce(new Error("offline"));
  await slot.behavior.emitRealtime("pursue-changed", { threadId: "first" });
  fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
  await screen.findByText("Pursue active");
});

it.each(["compact", "expanded"] as const)(
  "shows Pursue before the first check and opens the same goal in the %s composer",
  async (layout) => {
    const { slot, goals } = await mountPursue(layout);
    const button = await screen.findByRole("button", { name: /Pursue/ });
    expect(button.textContent).toContain("Pursue");
    expect(button.textContent).toContain(goal.objective);
    expect(button.textContent).toContain("0/12 checks");
    expect(goals).toHaveBeenCalledWith({ threadIds: ["first"] });

    fireEvent.click(button);
    const objective = await screen.findByRole("textbox", { name: "Objective" });
    expect(objective).toHaveProperty("value", goal.objective);
    fireEvent.keyDown(objective, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    goals.mockClear();
    await slot.behavior.emitRealtime("pursue-changed", { threadId: "other" });
    expect(goals).not.toHaveBeenCalled();
    goals.mockResolvedValue({ goals: { first: { ...goal, iterations: 1 } } });
    await slot.behavior.emitRealtime("pursue-changed", { threadId: "first" });
    await screen.findByText("1/12 checks");
    await slot.behavior.setComposerScope({ kind: "thread", threadId: "other" });
    expect(screen.queryByText(goal.objective)).toBeNull();
    await waitFor(() =>
      expect(goals).toHaveBeenCalledWith({ threadIds: ["other"] }),
    );
  },
);

it("distinguishes a stopped goal and reconciles a missed clear on reconnect", async () => {
  const { slot, goals } = await mountPursue("compact");
  await screen.findByText("0/12 checks");
  goals.mockResolvedValue({ goals: { first: { ...goal, status: "stopped" } } });
  await slot.behavior.emitRealtime("pursue-changed", { threadId: "first" });
  await screen.findByText("Pursue stopped");
  expect(screen.queryByText("0/12 checks")).toBeNull();
  await slot.behavior.setRealtimeConnectionState("reconnecting");
  goals.mockResolvedValue({ goals: {} });
  await slot.behavior.setRealtimeConnectionState("connected");
  await waitFor(() => expect(slot.container.textContent).toBe(""));
});
