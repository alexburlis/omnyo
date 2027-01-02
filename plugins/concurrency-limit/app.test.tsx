// @vitest-environment jsdom
import { useLayoutEffect } from "react";
import { useRpc } from "@omnyo/plugin-sdk/app";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadPluginApp, renderSlot } from "@omnyo/plugin-sdk/testing/app";

const app = await loadPluginApp(() => import("./app"));

afterEach(cleanup);

const hosts = [
  {
    id: "host-a",
    name: "Laptop",
    status: "connected" as const,
    availableParallelism: 8,
    automaticLimit: 8,
    effectiveLimit: 8,
    override: null,
    facts: null,
    takesOverflow: true,
    tags: [],
  },
  {
    id: "host-b",
    name: "Studio",
    status: "disconnected" as const,
    availableParallelism: null,
    automaticLimit: 1,
    effectiveLimit: 1,
    override: null,
    facts: null,
    takesOverflow: true,
    tags: [],
  },
];

const overflowOff = { enabled: false, hosts: [], projectNeeds: [] };

interface ConfigurationInput {
  globalLimit: number | null;
  hostOverrides: Array<{ hostId: string; limit: number }>;
  overflow: unknown;
}

function configurationInput(input: unknown): ConfigurationInput {
  if (typeof input !== "object" || input === null) {
    throw new Error("Expected configuration input");
  }

  const globalLimit = Reflect.get(input, "globalLimit");
  const rawOverrides = Reflect.get(input, "hostOverrides");

  if (
    (globalLimit !== null && typeof globalLimit !== "number") ||
    !Array.isArray(rawOverrides)
  ) {
    throw new Error("Expected configuration input");
  }

  const hostOverrides = rawOverrides.map((rawOverride) => {
    if (typeof rawOverride !== "object" || rawOverride === null) {
      throw new Error("Expected host override");
    }

    const hostId = Reflect.get(rawOverride, "hostId");
    const limit = Reflect.get(rawOverride, "limit");

    if (typeof hostId !== "string" || typeof limit !== "number") {
      throw new Error("Expected host override");
    }

    return { hostId, limit };
  });

  return {
    globalLimit,
    hostOverrides,
    overflow: Reflect.get(input, "overflow"),
  };
}

function renderOverflow(overflow: unknown, availableHosts = hosts) {
  return renderSlot(
    app.settingsSections[0]!,
    {},
    {
      rpc: {
        getConfiguration: () => ({
          globalLimit: 5,
          hostOverrides: [],
          overflow,
          hosts: availableHosts,
          projects: [{ id: "proj-a", name: "App", needs: null }],
        }),
        setConfiguration: (input) => ({
          ...configurationInput(input),
          hosts: availableHosts,
          projects: [{ id: "proj-a", name: "App", needs: null }],
        }),
      },
    },
  );
}

describe("Concurrency limit settings", () => {
  it("shows configuration disconnects locally without reporting a terminal RPC failure", async () => {
    const Settings = app.settingsSections[0]!.component;
    let call: ReturnType<typeof vi.spyOn> | undefined;

    function Probe() {
      const rpc = useRpc();
      useLayoutEffect(() => {
        const spy = vi.spyOn(rpc, "call");
        call = spy;

        return () => spy.mockRestore();
      }, [rpc]);

      return <Settings />;
    }

    const slot = renderSlot(
      { component: Probe },
      {},
      {
        rpc: {
          getConfiguration: () => {
            throw new TypeError("Failed to fetch");
          },
        },
      },
    );

    expect((await slot.findByRole("alert")).textContent).toContain(
      "Failed to fetch",
    );
    expect(call).toHaveBeenCalledWith("getConfiguration", null, {
      handlesConnectionFailure: true,
    });
  });

  it("keeps legacy routing until the owner switches to an empty trust list", async () => {
    const overflow = { ...overflowOff, enabled: true };
    const slot = renderOverflow(overflow);

    const migrate = await slot.findByRole("button", {
      name: "Use per-machine rules",
    });

    expect(slot.queryByRole("checkbox")).toBeNull();
    expect(
      slot.rpcCalls.some((call) => call.method === "setConfiguration"),
    ).toBe(false);
    fireEvent.click(migrate);
    await slot.findByRole("switch", { name: "Send new chats from Laptop" });
    expect(slot.rpcCalls.at(-1)).toEqual({
      method: "setConfiguration",
      input: {
        globalLimit: 5,
        hostOverrides: [],
        overflow: { ...overflow, origins: [] },
      },
    });
  });

  it("trusts only selected destinations and saves local edits separately while globally paused", async () => {
    const slot = renderOverflow({ ...overflowOff, origins: [] });

    const send = await slot.findByRole("switch", {
      name: "Send new chats from Laptop",
    });

    const global = slot.getByRole("switch", {
      name: "Start waiting chats on a free machine",
    });

    expect(global.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(send);

    const studio = await slot.findByRole("checkbox", {
      name: "Trust Studio for Laptop",
    });

    expect(studio.getAttribute("aria-checked")).toBe("false");
    expect(
      slot.queryByRole("checkbox", { name: "Trust Laptop for Laptop" }),
    ).toBeNull();
    expect(slot.getByText("Choose a destination to send chats.")).toBeTruthy();
    fireEvent.click(studio);
    await waitFor(() =>
      expect(studio.getAttribute("aria-checked")).toBe("true"),
    );

    const history = slot.getByRole("checkbox", {
      name: "Move waiting follow-ups from Laptop",
    });

    expect(history.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(history);
    await waitFor(() =>
      expect(history.getAttribute("aria-checked")).toBe("true"),
    );

    const older = slot.getByRole("checkbox", {
      name: "Include older chats from Laptop",
    });

    expect(older.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(older);
    await waitFor(() =>
      expect(older.getAttribute("aria-checked")).toBe("true"),
    );

    const edits = slot.getByRole("checkbox", {
      name: "Include local edits from Laptop",
    });

    expect(edits.getAttribute("aria-checked")).toBe("false");
    expect(
      slot.getByText(/staged, unstaged, and eligible untracked files/),
    ).toBeTruthy();
    fireEvent.click(edits);
    await waitFor(() =>
      expect(edits.getAttribute("aria-checked")).toBe("true"),
    );

    const origins = [
      {
        hostId: "host-a",
        enabled: true,
        destinationHostIds: ["host-b"],
        includeLocalEdits: true,
        existingChats: "include-older",
      },
    ];

    expect(slot.rpcCalls.at(-1)?.input).toEqual({
      globalLimit: 5,
      hostOverrides: [],
      overflow: { ...overflowOff, origins },
    });
    fireEvent.click(global);
    await waitFor(() =>
      expect(global.getAttribute("aria-checked")).toBe("true"),
    );
    fireEvent.click(send);
    await waitFor(() =>
      expect(send.getAttribute("aria-checked")).toBe("false"),
    );
    expect(slot.rpcCalls.at(-1)?.input).toEqual({
      globalLimit: 5,
      hostOverrides: [],
      overflow: {
        ...overflowOff,
        enabled: true,
        origins: [{ ...origins[0], enabled: false }],
      },
    });
  });

  it("distinguishes namesakes and shows why a trusted destination cannot start a chat", async () => {
    const unavailable = {
      ...hosts[0]!,
      id: "host-c",
      name: "Studio",
      overflowUnavailableReason: "High memory pressure",
    };

    const slot = renderOverflow(
      {
        ...overflowOff,
        enabled: true,
        origins: [
          { hostId: "host-a", enabled: true, destinationHostIds: ["host-b"] },
        ],
      },
      [...hosts, unavailable],
    );

    expect(
      (
        await slot.findByRole("checkbox", {
          name: "Trust Studio (host-b) for Laptop",
        })
      ).getAttribute("aria-checked"),
    ).toBe("true");
    expect(
      slot
        .getByRole("checkbox", { name: "Trust Studio (host-c) for Laptop" })
        .getAttribute("aria-checked"),
    ).toBe("false");
    expect(slot.getByText("High memory pressure")).toBeTruthy();
    expect(slot.getAllByText("Offline")).toHaveLength(2);
  });

  it("allows revocation through a receiver veto and leaves other origins and newly connected hosts alone", async () => {
    const laptop = {
      hostId: "host-a",
      enabled: true,
      destinationHostIds: ["host-b"],
    };

    const studio = {
      hostId: "host-b",
      enabled: true,
      destinationHostIds: ["host-a"],
    };

    const overflow = {
      ...overflowOff,
      enabled: true,
      origins: [laptop, studio],
      hosts: [{ hostId: "host-b", takesOverflow: false, tags: ["fast"] }],
    };

    const slot = renderOverflow(overflow, [
      hosts[0]!,
      { ...hosts[1]!, takesOverflow: false },
      { ...hosts[0]!, id: "host-c", name: "Desktop" },
    ]);

    const vetoed = await slot.findByRole("checkbox", {
      name: "Trust Studio for Laptop",
    });

    expect(slot.getByText("Receiving off")).toBeTruthy();
    expect(
      slot
        .getByRole("checkbox", { name: "Trust Desktop for Laptop" })
        .getAttribute("aria-checked"),
    ).toBe("false");
    expect(
      slot
        .getByRole("switch", { name: "Send new chats from Desktop" })
        .getAttribute("aria-checked"),
    ).toBe("false");
    fireEvent.click(vetoed);
    await waitFor(() =>
      expect(vetoed.getAttribute("aria-checked")).toBe("false"),
    );
    expect(vetoed.hasAttribute("disabled")).toBe(true);
    expect(slot.rpcCalls.at(-1)?.input).toEqual({
      globalLimit: 5,
      hostOverrides: [],
      overflow: {
        ...overflow,
        origins: [{ ...laptop, destinationHostIds: [] }, studio],
      },
    });
  });

  it("shows compact automatic per-host defaults", async () => {
    const slot = renderSlot(
      app.settingsSections[0]!,
      {},
      {
        rpc: {
          getConfiguration: () => ({
            globalLimit: null,
            hostOverrides: [],
            overflow: overflowOff,
            hosts,
            projects: [],
          }),
          setConfiguration: (input) => ({
            ...configurationInput(input),
            hosts,
            projects: [],
          }),
        },
      },
    );

    expect(await slot.findByText("Host limits")).toBeTruthy();
    expect(
      slot.getByText(/High load or memory pressure can reduce any host limit/u),
    ).toBeTruthy();
    expect(slot.getByText("8 processors")).toBeTruthy();
    expect(slot.getByText("Offline")).toBeTruthy();
    expect(
      slot
        .getByRole("spinbutton", { name: "Laptop thread limit" })
        .getAttribute("placeholder"),
    ).toBe("Auto (8)");
  });

  it("shows a temporary pause without replacing the automatic limit", async () => {
    const slot = renderOverflow(overflowOff, [
      { ...hosts[0]!, effectiveLimit: 0 },
    ]);

    expect(
      await slot.findByText("New turns paused automatically · 8 processors"),
    ).toBeTruthy();
    expect(
      slot
        .getByRole("spinbutton", { name: "Laptop thread limit" })
        .getAttribute("placeholder"),
    ).toBe("Auto (8)");
  });

  it("saves overall and per-host limits without accepting invalid numbers", async () => {
    const slot = renderSlot(
      app.settingsSections[0]!,
      {},
      {
        rpc: {
          getConfiguration: () => ({
            globalLimit: null,
            hostOverrides: [],
            overflow: overflowOff,
            hosts,
            projects: [],
          }),
          setConfiguration: (input) => {
            const configuration = configurationInput(input);

            return {
              ...configuration,
              projects: [],
              hosts: hosts.map((host) => {
                const override = configuration.hostOverrides.find(
                  (candidate) => candidate.hostId === host.id,
                );

                return override === undefined
                  ? host
                  : {
                      ...host,
                      effectiveLimit: override.limit,
                      override: override.limit,
                    };
              }),
            };
          },
        },
      },
    );

    const overall = await slot.findByRole("spinbutton", {
      name: "Overall thread limit",
    });

    fireEvent.change(overall, { target: { value: "1.5" } });
    fireEvent.blur(overall);
    expect((await slot.findByRole("alert")).textContent).toBe(
      "Use a whole number from 0 to 10000, or leave blank.",
    );
    expect(
      slot.rpcCalls.filter((call) => call.method === "setConfiguration"),
    ).toHaveLength(0);

    fireEvent.change(overall, { target: { value: "3" } });
    fireEvent.blur(overall);
    await waitFor(() =>
      expect(slot.rpcCalls).toContainEqual({
        method: "setConfiguration",
        input: { globalLimit: 3, hostOverrides: [], overflow: overflowOff },
      }),
    );

    const laptop = slot.getByRole("spinbutton", {
      name: "Laptop thread limit",
    });

    fireEvent.change(laptop, { target: { value: "2" } });
    fireEvent.blur(laptop);
    await waitFor(() =>
      expect(slot.rpcCalls).toContainEqual({
        method: "setConfiguration",
        input: {
          globalLimit: 3,
          hostOverrides: [{ hostId: "host-a", limit: 2 }],
          overflow: overflowOff,
        },
      }),
    );
  });

  it("returns a host to Auto when its override is cleared", async () => {
    const configuredHosts = [
      { ...hosts[0]!, effectiveLimit: 2, override: 2 },
      hosts[1]!,
    ];

    const slot = renderSlot(
      app.settingsSections[0]!,
      {},
      {
        rpc: {
          getConfiguration: () => ({
            globalLimit: null,
            hostOverrides: [{ hostId: "host-a", limit: 2 }],
            overflow: overflowOff,
            hosts: configuredHosts,
            projects: [],
          }),
          setConfiguration: (input) => ({
            ...configurationInput(input),
            hosts,
            projects: [],
          }),
        },
      },
    );

    const laptop = await slot.findByRole("spinbutton", {
      name: "Laptop thread limit",
    });

    fireEvent.change(laptop, { target: { value: "" } });
    fireEvent.blur(laptop);

    await waitFor(() =>
      expect(slot.rpcCalls).toContainEqual({
        method: "setConfiguration",
        input: { globalLimit: null, hostOverrides: [], overflow: overflowOff },
      }),
    );
  });

  it("records which machines take overflow and what projects need", async () => {
    const overflowOn = { enabled: true, hosts: [], projectNeeds: [] };
    const laptopOff = [{ hostId: "host-a", takesOverflow: false, tags: [] }];

    const appNeeds = [
      {
        projectId: "proj-a",
        needs: [
          { kind: "os", os: "macos" },
          { kind: "tool", tool: "xcode" },
        ],
      },
    ];

    const slot = renderSlot(
      app.settingsSections[0]!,
      {},
      {
        rpc: {
          getConfiguration: () => ({
            globalLimit: null,
            hostOverrides: [],
            overflow: overflowOn,
            hosts,
            projects: [{ id: "proj-a", name: "App", needs: null }],
          }),
          setConfiguration: (input) => ({
            ...configurationInput(input),
            hosts,
            projects: [{ id: "proj-a", name: "App", needs: null }],
          }),
        },
      },
    );

    fireEvent.click(
      await slot.findByRole("switch", {
        name: "Laptop takes waiting chats from full machines",
      }),
    );
    await waitFor(() =>
      expect(slot.rpcCalls).toContainEqual({
        method: "setConfiguration",
        input: {
          globalLimit: null,
          hostOverrides: [],
          overflow: { ...overflowOn, hosts: laptopOff },
        },
      }),
    );

    const needs = slot.getByRole("textbox", { name: "App needs" });

    fireEvent.change(needs, { target: { value: "quantum" } });
    fireEvent.blur(needs);
    expect((await slot.findByRole("alert")).textContent).toContain("xcode");

    fireEvent.change(needs, { target: { value: "macos, xcode" } });
    fireEvent.blur(needs);
    await waitFor(() =>
      expect(slot.rpcCalls).toContainEqual({
        method: "setConfiguration",
        input: {
          globalLimit: null,
          hostOverrides: [],
          overflow: { ...overflowOn, hosts: laptopOff, projectNeeds: appNeeds },
        },
      }),
    );

    fireEvent.click(
      slot.getByRole("switch", {
        name: "Start waiting chats on a free machine",
      }),
    );
    await waitFor(() =>
      expect(slot.rpcCalls).toContainEqual({
        method: "setConfiguration",
        input: {
          globalLimit: null,
          hostOverrides: [],
          overflow: {
            enabled: false,
            hosts: laptopOff,
            projectNeeds: appNeeds,
          },
        },
      }),
    );
  });

  it("saves any-os as an empty project needs list", async () => {
    const overflowOn = { enabled: true, hosts: [], projectNeeds: [] };

    const slot = renderSlot(
      app.settingsSections[0]!,
      {},
      {
        rpc: {
          getConfiguration: () => ({
            globalLimit: null,
            hostOverrides: [],
            overflow: overflowOn,
            hosts,
            projects: [{ id: "proj-a", name: "App", needs: null }],
          }),
          setConfiguration: (input) => ({
            ...configurationInput(input),
            hosts,
            projects: [{ id: "proj-a", name: "App", needs: [] }],
          }),
        },
      },
    );

    const needs = await slot.findByRole("textbox", { name: "App needs" });
    fireEvent.change(needs, { target: { value: "any-os" } });
    fireEvent.blur(needs);
    await waitFor(() =>
      expect(slot.rpcCalls).toContainEqual({
        method: "setConfiguration",
        input: {
          globalLimit: null,
          hostOverrides: [],
          overflow: {
            ...overflowOn,
            projectNeeds: [{ projectId: "proj-a", needs: [] }],
          },
        },
      }),
    );
  });
});
