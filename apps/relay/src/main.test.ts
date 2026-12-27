import { link, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { flockSingleWriterLock, startRelay, unwindRelay } from "./main.js";
import { createFileCertificateStore } from "./acme.js";
import { sourceMigrationDirectories } from "./migrations.js";
import * as egress from "./egress.js";

describe("relay lifecycle", () => {
  it("requires this process's exclusive flock on the configured file", async ({
    onTestFinished,
  }) => {
    const dir = await mkdtemp(join(tmpdir(), "relay-lock-"));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, "relay.lock");
    const lock = flockSingleWriterLock(path, dir);
    await writeFile(path, "");
    await expect(lock.verify()).rejects.toThrow("Cannot verify");
    await mkdir(join(dir, "fd"));
    await mkdir(join(dir, "fdinfo"));
    await expect(lock.verify()).rejects.toThrow("does not own");

    const record = (owner: number, mode = "WRITE") =>
      `pos:\t0\nlock:\t1: FLOCK  ADVISORY  ${mode} ${owner} 00:01:2 0 EOF\n`;

    await writeFile(join(dir, "fd", "3"), "");
    await writeFile(join(dir, "fdinfo", "3"), record(process.pid));
    await expect(lock.verify()).rejects.toThrow("does not own");
    await link(path, join(dir, "fd", "4"));
    const info = join(dir, "fdinfo", "4");

    for (const wrong of [
      "pos:\t0\n",
      record(process.pid + 1),
      record(process.pid, "READ"),
    ]) {
      await writeFile(info, wrong);
      await expect(lock.verify()).rejects.toThrow("does not own");
    }

    await writeFile(info, record(process.pid));
    await expect(lock.verify()).resolves.toBeUndefined();
  });

  it("runs each closer once in reverse order after a flush failure", async () => {
    const order: string[] = [];
    const error = new Error("flush failed");

    const steps = [
      () => {
        order.push("health");
      },
      async () => {
        order.push("database");
      },
      () => {
        order.push("flush");
        throw error;
      },
    ];

    await expect(unwindRelay(steps)).rejects.toBe(error);
    await unwindRelay(steps);
    expect(order).toEqual(["flush", "database", "health"]);
  });

  it("applies the administrator cap only to the configured account at startup", async ({
    onTestFinished,
  }) => {
    const directory = await mkdtemp(join(tmpdir(), "relay-quota-"));
    onTestFinished(() => rm(directory, { recursive: true, force: true }));
    const counter = vi.spyOn(egress, "createEgressCounter");
    onTestFinished(() => {
      counter.mockRestore();
    });

    const relay = await startRelay({
      env: {
        BASE_DOMAIN: "relay.localhost",
        APP_URL: "http://relay.localhost",
        BETTER_AUTH_SECRET: "a".repeat(40),
        GITHUB_CLIENT_ID: "fixture",
        GITHUB_CLIENT_SECRET: "fixture",
        DATABASE_PATH: join(directory, "relay.sqlite"),
        PORT: "0",
        HEALTH_PORT: "0",
        RELAY_CLIENT_IP_SOURCE: "xff-rightmost",
        RELAY_USER_EGRESS_GB_PER_MONTH: "1",
        RELAY_EGRESS_ADMIN_USER_ID: "admin",
      },
      migrations: sourceMigrationDirectories(),
      lock: () => ({ verify: async () => {} }),
      certificates: createFileCertificateStore,
      log: { info: () => {}, warn: () => {}, error: () => {} },
    });

    try {
      const meter = counter.mock.results[0]!.value;

      for (const id of ["admin", "ordinary"]) meter.add(id, 1_000_000_001);
      expect(meter.isOverCap("ordinary")).toBe(true);
      expect(meter.isOverCap("admin")).toBe(false);
    } finally {
      await relay.shutdown();
    }
  });
});
