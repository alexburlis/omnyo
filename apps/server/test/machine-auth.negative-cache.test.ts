import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const verifyApiKeySpy = vi.fn();

vi.mock("better-auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("better-auth")>();

  return {
    ...actual,
    betterAuth(options: Parameters<typeof actual.betterAuth>[0]) {
      const instance = actual.betterAuth(options);

      const apiWithVerifyApiKey = instance.api as unknown as {
        verifyApiKey: (...callArgs: unknown[]) => unknown;
      };

      const originalVerifyApiKey = apiWithVerifyApiKey.verifyApiKey;

      apiWithVerifyApiKey.verifyApiKey = async (...args: unknown[]) => {
        verifyApiKeySpy(...args);

        return originalVerifyApiKey(...args);
      };

      return instance;
    },
  };
});

import { initDb } from "../src/db.js";
import { createMachineAuthService } from "../src/services/machine-auth.js";
import { openSecretVault } from "../src/services/secret-storage/index.js";

const tempDirs: string[] = [];

const testLogger = {
  debug(): void {},
  error(): void {},
  info(): void {},
  warn(): void {},
};

async function createMachineAuthHarness() {
  const dataDir = await mkdtemp(join(tmpdir(), "omnyo-machine-auth-neg-"));
  tempDirs.push(dataDir);
  const db = initDb(":memory:");

  const machineAuth = await createMachineAuthService({
    db,
    logger: testLogger,
    vault: await openSecretVault(dataDir),
  });

  await machineAuth.ensureReady();

  return { db, machineAuth };
}

afterEach(async () => {
  verifyApiKeySpy.mockReset();
  vi.useRealTimers();
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { force: true, recursive: true })),
  );
});

describe("machine auth invalid daemon key negative cache", () => {
  it("calls auth.api.verifyApiKey only once within 60s TTL for repeated invalid tokens", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { db, machineAuth } = await createMachineAuthHarness();

    const startedAt = Date.now();
    const invalidToken = "omnyodh_invalid_repeated_token";

    expect(await machineAuth.verifyDaemonHostKey(invalidToken)).toBeNull();
    expect(verifyApiKeySpy).toHaveBeenCalledTimes(1);

    vi.setSystemTime(startedAt + 59_999);
    db.$client.close();

    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect(await machineAuth.verifyDaemonHostKey(invalidToken)).toBeNull();
    }

    expect(verifyApiKeySpy).toHaveBeenCalledTimes(1);
  });

  it("expires negative cache entries after 60 seconds and re-verifies", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { machineAuth } = await createMachineAuthHarness();

    const startedAt = Date.now();
    const invalidToken = "omnyodh_expiring_invalid_token";

    expect(await machineAuth.verifyDaemonHostKey(invalidToken)).toBeNull();
    expect(verifyApiKeySpy).toHaveBeenCalledTimes(1);

    vi.setSystemTime(startedAt + 60_000);
    expect(await machineAuth.verifyDaemonHostKey(invalidToken)).toBeNull();
    expect(verifyApiKeySpy).toHaveBeenCalledTimes(2);
  });

  it("clears the negative cache when a new daemon host key is issued or enrolled", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { machineAuth } = await createMachineAuthHarness();

    const invalidToken = "omnyodh_cleared_on_issue";
    expect(await machineAuth.verifyDaemonHostKey(invalidToken)).toBeNull();
    expect(await machineAuth.verifyDaemonHostKey(invalidToken)).toBeNull();
    expect(verifyApiKeySpy).toHaveBeenCalledTimes(1);

    const issued = await machineAuth.issueDaemonHostKey({ hostId: "host-a" });
    expect(await machineAuth.verifyDaemonHostKey(invalidToken)).toBeNull();
    expect(verifyApiKeySpy).toHaveBeenCalledTimes(2);
    expect(await machineAuth.verifyDaemonHostKey(issued)).toMatchObject({
      metadata: { hostId: "host-a" },
    });

    const invalidTokenForEnroll = "omnyodh_cleared_on_enroll";
    verifyApiKeySpy.mockClear();
    expect(
      await machineAuth.verifyDaemonHostKey(invalidTokenForEnroll),
    ).toBeNull();
    expect(
      await machineAuth.verifyDaemonHostKey(invalidTokenForEnroll),
    ).toBeNull();
    expect(verifyApiKeySpy).toHaveBeenCalledTimes(1);

    const enroll = await machineAuth.issueHostEnrollKey({
      hostId: "host-b",
      enrollSource: "loopback",
    });

    const enrolled = await machineAuth.enrollHost({
      hostId: "host-b",
      token: enroll.key,
    });

    expect(enrolled).not.toBeNull();
    verifyApiKeySpy.mockClear();

    expect(
      await machineAuth.verifyDaemonHostKey(invalidTokenForEnroll),
    ).toBeNull();
    expect(verifyApiKeySpy).toHaveBeenCalledTimes(1);
    expect(
      await machineAuth.verifyDaemonHostKey(enrolled!.hostKey),
    ).toMatchObject({
      metadata: { hostId: "host-b" },
    });
  });

  it("evicts the least-recently-used negative cache entry past 1024 entries", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { machineAuth } = await createMachineAuthHarness();

    for (let index = 0; index < 1024; index += 1) {
      expect(
        await machineAuth.verifyDaemonHostKey(`omnyodh_lru_${index}`),
      ).toBeNull();
    }

    expect(verifyApiKeySpy).toHaveBeenCalledTimes(1024);

    expect(await machineAuth.verifyDaemonHostKey("omnyodh_lru_0")).toBeNull();
    expect(verifyApiKeySpy).toHaveBeenCalledTimes(1024);

    expect(
      await machineAuth.verifyDaemonHostKey("omnyodh_lru_overflow"),
    ).toBeNull();
    expect(verifyApiKeySpy).toHaveBeenCalledTimes(1025);

    expect(await machineAuth.verifyDaemonHostKey("omnyodh_lru_0")).toBeNull();
    expect(verifyApiKeySpy).toHaveBeenCalledTimes(1025);

    expect(await machineAuth.verifyDaemonHostKey("omnyodh_lru_1")).toBeNull();
    expect(verifyApiKeySpy).toHaveBeenCalledTimes(1026);
  });
});
