import { createServer } from "node:http";
import { once } from "node:events";
import { machineMetricsSchema } from "@omnyo/domain";
import { expect, it, vi } from "vitest";
import { startMachineMonitor } from "./machine-monitor.js";

it("sends a first ping without counters and keeps reporting while a previous request is stuck", async () => {
  const reports: {
    path?: string;
    auth?: string;
    body: { instanceId: string; metrics: unknown };
  }[] = [];

  const server = createServer(async (req, res) => {
    let raw = "";

    for await (const chunk of req) raw += chunk;
    reports.push({
      path: req.url,
      auth: req.headers.authorization,
      body: JSON.parse(raw),
    });

    if (reports.length === 1) return;
    res.writeHead(204).end();
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();

  if (!address || typeof address === "string")
    throw new Error("Missing test port");
  const warn = vi.fn();

  const stop = startMachineMonitor(
    {
      hostKey: "test-host",
      serverUrl: "http://127.0.0.1:" + address.port,
      instanceId: "test-instance",
    },
    { warn },
  );

  try {
    await vi.waitFor(() => expect(reports.length).toBeGreaterThanOrEqual(3), {
      timeout: 20_000,
      interval: 100,
    });
    expect(reports[0]).toEqual({
      path: "/internal/machine-health",
      auth: "Bearer test-host",
      body: { instanceId: "test-instance", metrics: null },
    });
    const metrics = machineMetricsSchema.parse(reports[2]!.body.metrics);
    expect(metrics.cpuPercent).toEqual(expect.any(Number));
    expect(metrics.memoryTotalBytes).toBeGreaterThan(0);
    expect(warn).toHaveBeenCalledWith({}, "Machine health report failed");
  } finally {
    await stop();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}, 25_000);
