// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import type { MachineHealth, MachineSample } from "@omnyo/domain";
import { makeHost } from "@omnyo/test-helpers/domain-fixtures";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sdk } from "@/lib/sdk";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import {
  MachineHealthMonitor,
  MachineHealthRow,
  MachineStatusMark,
} from "./MachineHealthMonitor";

vi.mock("@/lib/sdk", () => ({ sdk: { hosts: { health: vi.fn() } } }));

vi.mock("@/lib/ws", () => ({
  wsManager: { subscribe: vi.fn(), unsubscribe: vi.fn() },
}));

const NOW = Date.parse("2026-12-19T13:00:00Z");

const GB = 1024 ** 3;

const host = makeHost({ id: "host_build", name: "Build", lastSeenAt: null });

const sample: MachineSample = {
  at: NOW,
  cpuPercent: 12.5,
  gpuPercent: 0,
  vramUsedBytes: 4 * GB,
  vramTotalBytes: 16 * GB,
  memoryUsedBytes: 24 * GB,
  memoryTotalBytes: 32 * GB,
  memoryPressurePercent: 46,
  swapUsedBytes: GB,
  swapTotalBytes: null,
  diskBusyPercent: null,
  diskLatencyMs: 1.25,
  diskFreeBytes: 200 * GB,
  diskTotalBytes: 500 * GB,
};

const health: MachineHealth = {
  hostId: host.id,
  status: "healthy",
  lastPingAt: NOW,
  lastWorkerAt: NOW - 2_000,
  lastCommandAt: null,
  reason: null,
  samples: [sample],
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.mocked(sdk.hosts.health).mockResolvedValue({ hosts: [health] });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  Reflect.deleteProperty(document, "visibilityState");
  vi.resetAllMocks();
});

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function mount(machine = host) {
  const { wrapper } = createQueryClientTestHarness();

  const view = render(
    <TooltipProvider>
      <MachineHealthMonitor>
        <MachineStatusMark host={machine} now={NOW} platformLabel="Linux">
          <span />
        </MachineStatusMark>
        <MachineHealthRow host={machine} />
      </MachineHealthMonitor>
    </TooltipProvider>,
    { wrapper },
  );

  await advance(5);

  return view;
}

function visibility(state: "hidden" | "visible") {
  act(() => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: state,
    });
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

function expectMark(name: string | RegExp, color: string) {
  const mark = screen.getByRole("img", { name });
  expect(mark.querySelectorAll(".rounded-full")).toHaveLength(1);
  expect(mark.querySelector(".rounded-full")?.classList.contains(color)).toBe(
    true,
  );
}

describe("Machine health", () => {
  it("prioritizes disconnection over a cached healthy sample", async () => {
    await mount({ ...host, status: "disconnected" });
    expectMark("Linux · Offline", "bg-destructive");
    expect(screen.queryByText("Healthy")).toBeNull();
    expect(screen.getByText(/Stale/)).toBeDefined();
  });

  it("shows measured zero, missing readings, raw peaks and capacities in the right time window", async () => {
    vi.mocked(sdk.hosts.health).mockResolvedValue({
      hosts: [
        {
          ...health,
          status: "busy",
          reason: "GPU busy",
          samples: [
            { ...sample, at: NOW - 901_000, cpuPercent: 100 },
            { ...sample, at: NOW - 890_000, cpuPercent: 97 },
            { ...sample, at: NOW - 10_000, cpuPercent: 64 },
            { ...sample, at: NOW - 5_000, cpuPercent: null },
            sample,
          ],
        },
      ],
    });
    await mount();

    const row = screen.getByRole("button");
    expectMark("Linux · Online · Busy · GPU busy", "bg-warning");
    expect(within(row).queryByText("Busy")).toBeNull();
    expect(screen.queryByText("GPU busy")).toBeNull();
    expect(within(row).getByText("12.5%")).toBeDefined();
    expect(within(row).getByText("75%")).toBeDefined();
    expect(within(row).getByText("0%")).toBeDefined();
    expect(within(row).getByText("—")).toBeDefined();
    expect(screen.queryByText("Peak 97%")).toBeNull();

    fireEvent.click(row);
    expect(row.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("GPU busy")).toBeDefined();
    expect(screen.getByText("15-minute history")).toBeDefined();
    expect(screen.getByText("Peak 97%")).toBeDefined();
    expect(screen.queryByText("Peak 100%")).toBeNull();
    expect(screen.getByText("24 GB / 32 GB")).toBeDefined();
    expect(screen.getByText("4.0 GB / 16 GB")).toBeDefined();
    expect(screen.getByText("1.0 GB / —")).toBeDefined();
    expect(screen.getByText("46%")).toBeDefined();
    expect(screen.getByText("1.25 ms")).toBeDefined();
    expect(screen.getByText("Low 200 GB")).toBeDefined();
    expect(screen.getByText("200 GB / 500 GB")).toBeDefined();
    expect(screen.getByText("2s ago")).toBeDefined();
    fireEvent.click(row);
    expect(row.getAttribute("aria-expanded")).toBe("false");
  });

  it("graphs home disk usage separately from activity and reveals capacity on hover", async () => {
    vi.mocked(sdk.hosts.health).mockResolvedValue({
      hosts: [
        {
          ...health,
          samples: [
            { ...sample, at: NOW - 5000, diskFreeBytes: 100 * GB },
            sample,
          ],
        },
      ],
    });
    await mount();
    const row = screen.getByRole("button");
    const disk = within(row).getByText("Disk used");
    expect(within(row).getByText("60%")).toBeDefined();
    expect(within(row).getByText("Disk busy")).toBeDefined();
    fireEvent.pointerMove(disk, { pointerType: "mouse" });
    await advance(750);
    const tip = screen.getByRole("tooltip", { hidden: true });
    expect(tip.textContent).toContain("300 GB / 500 GB");
    expect(tip.textContent).toContain("200 GB free");
    expect(tip.textContent).toContain("Peak 80%");
    expect(row.getAttribute("aria-expanded")).toBe("false");
    fireEvent.keyDown(document, { key: "Escape" });
    await advance(200);
    expect(screen.queryByRole("tooltip", { hidden: true })).toBeNull();
    fireEvent.click(disk);
    expect(screen.getByText("Peak 80%")).toBeDefined();
    expect(screen.getByText("300 GB / 500 GB")).toBeDefined();
  });

  it.each([
    [0, 500, "100%"],
    [500, 500, "0%"],
    [null, 500, "—"],
    [100, null, "—"],
    [0, 0, "—"],
    [501, 500, "—"],
  ] as const)(
    "handles disk free %s and total %s",
    async (diskFreeBytes, diskTotalBytes, expected) => {
      vi.mocked(sdk.hosts.health).mockResolvedValue({
        hosts: [
          {
            ...health,
            samples: [{ ...sample, diskFreeBytes, diskTotalBytes }],
          },
        ],
      });
      await mount();
      const label = screen.getByText("Disk used");
      expect(label.parentElement?.textContent).toBe("Disk used" + expected);
    },
  );

  it("smooths three consecutive samples while preserving the original peak and resetting at a gap", async () => {
    vi.mocked(sdk.hosts.health).mockResolvedValue({
      hosts: [
        {
          ...health,
          samples: [0, 0, 90, 30, null, 60].map((cpuPercent, index) => ({
            ...sample,
            cpuPercent,
            at: NOW - 5000 * (5 - index),
          })),
        },
      ],
    });
    await mount();
    const row = screen.getByRole("button");
    const graph = row.querySelector("svg g");
    expect(
      graph?.querySelector("path[fill='none']")?.getAttribute("d"),
    ).toContain(" 67.6 ");
    expect(
      graph?.querySelector("path[fill='none']")?.getAttribute("d"),
    ).toContain("M99 41.2h0");
    expect(
      graph?.querySelector("path[fill='currentColor']")?.getAttribute("d"),
    ).toContain(" 14.8L");
    fireEvent.click(row);
    expect(screen.getByText("Peak 90%")).toBeDefined();
  });

  it("polls once per five seconds, freezes unchanged samples and resumes after the tab returns", async () => {
    const view = await mount();
    expectMark("Linux · Online", "bg-success");
    expect(screen.queryByText("Healthy")).toBeNull();
    await advance(4_990);
    expect(sdk.hosts.health).toHaveBeenCalledTimes(1);
    await advance(10);
    expect(sdk.hosts.health).toHaveBeenCalledTimes(2);
    visibility("hidden");
    await advance(20_000);
    expect(sdk.hosts.health).toHaveBeenCalledTimes(2);
    visibility("visible");
    await advance(5);
    expectMark("Linux · Online · Health unknown", "bg-warning");
    expect(screen.getByText("Stale · Last seen 25s ago")).toBeDefined();
    expect(screen.getByText("12.5%")).toBeDefined();

    vi.mocked(sdk.hosts.health).mockResolvedValue({
      hosts: [
        {
          ...health,
          status: "degraded",
          samples: [{ ...sample, at: NOW + 30_000, cpuPercent: 41 }],
        },
      ],
    });
    await advance(5_000);
    expect(screen.getByText("41%")).toBeDefined();
    expectMark("Linux · Online · Degraded", "bg-warning");
    expect(screen.queryByText(/Stale/)).toBeNull();
    const calls = vi.mocked(sdk.hosts.health).mock.calls.length;
    view.unmount();
    await advance(10_000);
    expect(sdk.hosts.health).toHaveBeenCalledTimes(calls);
  });

  it("distinguishes an unreachable worker from a failed refresh without losing readings", async () => {
    vi.mocked(sdk.hosts.health)
      .mockResolvedValueOnce({
        hosts: [
          {
            ...health,
            status: "unreachable",
            reason: "No worker heartbeat",
          },
        ],
      })
      .mockRejectedValueOnce(new Error("network"));
    await mount();
    expectMark("Linux · Unreachable · No worker heartbeat", "bg-destructive");
    expect(screen.getByText(/Last seen/)).toBeDefined();
    await advance(5_000);
    expect(screen.getByText(/Couldn't refresh machine health/)).toBeDefined();
    expectMark("Linux · Online · Health unknown", "bg-warning");
    expect(screen.getByText("12.5%")).toBeDefined();
    await advance(5_000);
    expectMark("Linux · Online", "bg-success");
    expect(screen.queryByText("Healthy")).toBeNull();
    expect(screen.queryByText(/Couldn't refresh/)).toBeNull();
  });
});
