// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  createFakePluginHost,
  makeThreadIdleEvent,
  makeThreadResponse,
} from "@omnyo/plugin-sdk/testing";
import {
  installTestPluginRuntime,
  renderSlot,
  loadPluginApp,
} from "@omnyo/plugin-sdk/testing/app";
import { handoffCommand } from "./bot-handoff-contract.js";
import { HandoffDetails } from "./bot-handoff-panel.js";
import plugin from "./server.js";
import {
  ask,
  broadcast,
  handoffFixture,
  owner,
  member,
} from "./bot-handoff-fixture.js";

installTestPluginRuntime();

afterEach(cleanup);

it("opens the Bots handoff route, reconnects to a lost decision and clears a revoked view", async () => {
  const f = handoffFixture();

  try {
    f.options.review = true;
    const service = f.service();
    const { id } = await service.request("A", ask("B"));
    const app = await loadPluginApp(() => import("../app.js"));

    const panel = renderSlot(
      app.navPanels[0]!,
      { subPath: "handoff/" + id },
      {
        rpc: {
          bot_handoff: async (raw) => {
            const cmd = handoffCommand.parse(raw);
            const view = await service.command(cmd, owner);

            if (cmd.action === "send") throw new Error("disconnected");

            return view;
          },
        },
      },
    );

    fireEvent.click(await screen.findByText("Send to B"));
    await screen.findByText(/Handoff unavailable/);
    expect(screen.queryByText("Send to B")).toBeNull();
    fireEvent.click(screen.getByText("Check status"));
    await screen.findByText("Waiting for a reply");
    expect(f.started).toEqual(["B"]);
    f.options.current = "revoked";
    await act(async () =>
      panel.emitRealtime("bot-handoffs", { kind: "changed" }),
    );
    await screen.findByText(/Handoff unavailable/);
    expect(screen.queryByText(f.options.selection)).toBeNull();
  } finally {
    f.close();
  }
});

it("uses the registered tool and RPC, holds the same worker on idle, and hides private results from other members", async () => {
  const f = handoffFixture();
  const host = createFakePluginHost({ pluginId: "automations" });

  try {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(f.options.now);
    host.harness.sdk.stub("system.config", async () => ({
      primaryHostId: "host-local",
    }));
    Object.assign(host.api.experimental_team!, { protectedHandoffs: f.core });
    await plugin(host.api);
    await expect(
      host.harness.callAgentTool(
        "omnyo_bot_handoff",
        { ...ask("B"), sender: "B" },
        { threadId: "A" },
      ),
    ).rejects.toThrow();
    await host.harness.callAgentTool("omnyo_bot_handoff", ask("B"), {
      threadId: "A",
    });
    const id = [...f.charges.keys()][0]!;
    f.finish("B", "Background task running");
    f.workers.get("B")!.pendingOperations = ["command"];

    const idle = makeThreadIdleEvent({
      thread: makeThreadResponse({ id: "B", status: "idle" }),
    });

    expect(
      (await host.harness.emitThreadEvent("thread.idle", idle)).errors,
    ).toEqual([]);
    expect(f.deliveries.size).toBe(0);
    const cmd = { id, action: "read" };
    await expect(
      host.harness.callRpc("bot_handoff", cmd, member),
    ).resolves.toMatchObject({ phase: "active", requester: "A" });
    await expect(
      host.harness.callRpc("bot_handoff", cmd, {
        ...member,
        experimental_callerUser: { role: "member", userId: "other" },
      }),
    ).rejects.toThrow();
    expect(f.started).toEqual(["B"]);
  } finally {
    vi.useRealTimers();
    await host.harness.dispose();
    f.close();
  }
});

it("renders the exact decision, focus, cancellation and decline without dispatch", async () => {
  const f = handoffFixture();

  try {
    f.options.review = true;
    const service = f.service();
    const { id } = await service.request("A", ask("B"));
    const view = await service.command({ id, action: "read" }, owner);
    const act = vi.fn();
    const panel = render(<HandoffDetails view={view} busy={false} act={act} />);
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "A → B" }),
    );
    expect(screen.getByText(f.options.selection)).toBeTruthy();
    expect(screen.getByText(/Room · #release/)).toBeTruthy();
    expect(screen.getByText(/Return to original/)).toBeTruthy();
    expect(screen.getByText(/host-B/)).toBeTruthy();
    expect(screen.getByText("read")).toBeTruthy();
    expect(screen.queryByText("publish")).toBeNull();
    expect(screen.getAllByRole("status")).toHaveLength(1);
    fireEvent.keyDown(screen.getByText("Send to B"), { key: "Escape" });
    expect(act).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Keep with A"));
    expect(act).toHaveBeenCalledWith("decline");
    const declined = await service.command({ id, action: "decline" }, owner);
    panel.rerender(<HandoffDetails view={declined} busy={false} act={act} />);
    expect(screen.getByRole("status").textContent).toContain(
      "kept the request",
    );
    expect(screen.queryByText("Send to B")).toBeNull();
    expect(f.started).toHaveLength(0);
  } finally {
    f.close();
  }
});

it("shows every sibling, held exit, late outcome and revocation without repeat controls", async () => {
  const f = handoffFixture();

  try {
    f.options.transfers = 3;
    const service = f.service();
    const { id } = await service.request("A", broadcast);
    const initial = await service.command({ id, action: "read" }, owner);
    const act = vi.fn();

    const panel = render(
      <HandoffDetails view={initial} busy={false} act={act} />,
    );

    expect(screen.getByText(/No forwarding/)).toBeTruthy();
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    await service.command({ id, action: "send" }, owner);

    const refresh = async () => {
      const view = await service.command({ id, action: "read" }, member);
      panel.rerender(<HandoffDetails view={view} busy={false} act={act} />);

      return view;
    };

    await refresh();
    expect(screen.getAllByText("Waiting for a reply")).toHaveLength(3);
    expect(screen.getByText("0 of 3 transfers left")).toBeTruthy();
    expect(screen.queryByText("Send to B, C, D")).toBeNull();
    f.finish("B", "Diagnosis");
    f.workers.get("D")!.state = "unavailable";
    await service.recover();
    f.options.now += 900_000;
    await service.recover();
    await refresh();
    expect(screen.getByText("Diagnosis")).toBeTruthy();
    expect(screen.getByText("Host unavailable")).toBeTruthy();
    expect(screen.getByText(/Stop requested/)).toBeTruthy();
    expect(screen.queryByText(/Request stop for/)).toBeNull();
    f.options.stop = "unknown";
    await service.recover();
    await refresh();
    expect(screen.getByText(/Worker status unknown/)).toBeTruthy();
    f.finish("C", "After cutoff");
    await service.recover();
    const latest = await refresh();
    expect(screen.getByText(/Late reply · After cutoff/)).toBeTruthy();
    panel.rerender(
      <HandoffDetails
        view={{ ...latest, phase: "revoked" }}
        busy={false}
        act={act}
      />,
    );
    expect(screen.queryByText(f.options.selection)).toBeNull();
    expect(screen.queryByText("Diagnosis")).toBeNull();
  } finally {
    f.close();
  }
});
