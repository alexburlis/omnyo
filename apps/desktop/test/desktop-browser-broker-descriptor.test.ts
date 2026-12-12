import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DESKTOP_BROWSER_BROKER_DESCRIPTOR_FILE } from "@omnyo/host-daemon-contract";
import {
  isTrustedBrokerDescriptorFile,
  readServerBrokerDescriptor,
  readServerLaunchId,
} from "../src/desktop-browser-broker-client.js";

const privateFile = {
  isFile: true,
  mode: 0o100600,
  ownerUid: 501,
  platform: "darwin" as NodeJS.Platform,
  processUid: 501,
  size: 512,
};

describe("isTrustedBrokerDescriptorFile", () => {
  it("accepts a private file owned by the current user", () => {
    expect(isTrustedBrokerDescriptorFile(privateFile)).toBe(true);
  });

  it("refuses a file other users can read or that another user owns", () => {
    expect(
      isTrustedBrokerDescriptorFile({ ...privateFile, mode: 0o100644 }),
    ).toBe(false);
    expect(
      isTrustedBrokerDescriptorFile({ ...privateFile, ownerUid: 502 }),
    ).toBe(false);
  });

  it("accepts the mode Windows reports for every file", () => {
    expect(
      isTrustedBrokerDescriptorFile({
        ...privateFile,
        mode: 0o100666,
        ownerUid: 0,
        platform: "win32",
        processUid: undefined,
      }),
    ).toBe(true);
  });

  it("refuses directories and oversized files on every platform", () => {
    for (const platform of ["darwin", "win32"] as const) {
      expect(
        isTrustedBrokerDescriptorFile({
          ...privateFile,
          platform,
          isFile: false,
        }),
      ).toBe(false);
      expect(
        isTrustedBrokerDescriptorFile({
          ...privateFile,
          platform,
          size: 16385,
        }),
      ).toBe(false);
    }
  });
});

describe("readServerBrokerDescriptor", () => {
  const serverOrigin = "https://coordinator.example.test:8443";
  const brokerValue = "a".repeat(64);
  const homes: string[] = [];

  afterEach(async () => {
    await Promise.all(
      homes.splice(0).map((home) => rm(home, { recursive: true, force: true })),
    );
  });

  it.each([".omnyo-machines", ".bb-machines"])(
    "finds a machine broker under %s",
    async (machinesRoot) => {
      const homeDir = await mkdtemp(join(tmpdir(), "omnyo-broker-root-"));
      homes.push(homeDir);

      const dataDir = join(
        homeDir,
        machinesRoot,
        "coordinator.example.test-8443",
      );

      await mkdir(dataDir, { recursive: true });
      await writeFile(
        join(dataDir, DESKTOP_BROWSER_BROKER_DESCRIPTOR_FILE),
        JSON.stringify({
          version: 1,
          hostId: "host_broker",
          serverUrl: serverOrigin,
          url: "ws://127.0.0.1:4000/desktop-browser",
          token: brokerValue,
        }),
        { mode: 0o600 },
      );

      await expect(
        readServerBrokerDescriptor({
          dataDir: join(homeDir, "desktop-profile"),
          homeDir,
          serverOrigin,
          readLaunchId: unexpectedLaunchIdRead,
          differentServers: new Map(),
        }),
      ).resolves.toMatchObject({ hostId: "host_broker" });
    },
  );

  async function writeLoopbackBroker() {
    const dataDir = await mkdtemp(join(tmpdir(), "omnyo-broker-data-"));
    homes.push(dataDir);
    await writeFile(
      join(dataDir, DESKTOP_BROWSER_BROKER_DESCRIPTOR_FILE),
      JSON.stringify({
        version: 1,
        hostId: "host_coordinator",
        serverUrl: "http://127.0.0.1:38886",
        url: "ws://127.0.0.1:4001/desktop-browser",
        token: brokerValue,
      }),
      { mode: 0o600 },
    );

    return dataDir;
  }

  function launchIds(byOrigin: Record<string, string | null | Error>) {
    const reads: string[] = [];

    return {
      reads,
      async read(origin: string) {
        reads.push(origin);
        const value = byOrigin[origin];

        if (value === undefined)
          throw new Error(`Unexpected read of ${origin}`);

        if (value instanceof Error) throw value;

        return value;
      },
    };
  }

  it("pairs with the coordinator's loopback broker when both addresses report the same server launch", async () => {
    const dataDir = await writeLoopbackBroker();

    const identity = launchIds({
      [serverOrigin]: "launch-1",
      "http://127.0.0.1:38886": "launch-1",
    });

    await expect(
      readServerBrokerDescriptor({
        dataDir,
        homeDir: dataDir,
        serverOrigin,
        readLaunchId: identity.read,
        differentServers: new Map(),
      }),
    ).resolves.toMatchObject({ hostId: "host_coordinator" });
  });

  it.each([
    ["another server launch", "launch-2"],
    ["no launch identity", null],
  ])(
    "refuses a broker whose server reports %s and does not ask again within a minute",
    async (_label, brokerLaunchId) => {
      const dataDir = await writeLoopbackBroker();

      const identity = launchIds({
        [serverOrigin]: "launch-1",
        "http://127.0.0.1:38886": brokerLaunchId,
      });

      const differentServers = new Map<string, number>();

      const read = () =>
        readServerBrokerDescriptor({
          dataDir,
          homeDir: dataDir,
          serverOrigin,
          readLaunchId: identity.read,
          differentServers,
        });

      await expect(read()).rejects.toThrow("No desktop broker found");
      await expect(read()).rejects.toThrow("No desktop broker found");
      expect(identity.reads).toHaveLength(2);
    },
  );

  it("asks again after a server identity read fails", async () => {
    const dataDir = await writeLoopbackBroker();

    const identity = launchIds({
      [serverOrigin]: "launch-1",
      "http://127.0.0.1:38886": new Error("connection refused"),
    });

    const differentServers = new Map<string, number>();

    const read = () =>
      readServerBrokerDescriptor({
        dataDir,
        homeDir: dataDir,
        serverOrigin,
        readLaunchId: identity.read,
        differentServers,
      });

    await expect(read()).rejects.toThrow("No desktop broker found");
    await expect(read()).rejects.toThrow("No desktop broker found");
    expect(identity.reads).toHaveLength(4);
    expect(differentServers.size).toBe(0);
  });

  it("does not cache a mismatch when the selected server reports null before auth, and separates selected vs broker readers", async () => {
    const dataDir = await writeLoopbackBroker();
    const differentServers = new Map<string, number>();

    let selectedCalls = 0;
    let brokerCalls = 0;

    const read = () =>
      readServerBrokerDescriptor({
        dataDir,
        homeDir: dataDir,
        serverOrigin,
        readLaunchId: async (origin) => {
          expect(origin).toBe(serverOrigin);
          selectedCalls += 1;

          return selectedCalls === 1 ? null : "launch-1";
        },
        readBrokerLaunchId: async (origin) => {
          expect(origin).toBe("http://127.0.0.1:38886");
          brokerCalls += 1;

          return "launch-1";
        },
        differentServers,
      });

    await expect(read()).rejects.toThrow(
      "Selected server did not report a launch identity",
    );
    expect(differentServers.size).toBe(0);
    expect(brokerCalls).toBe(0);

    await expect(read()).resolves.toMatchObject({ hostId: "host_coordinator" });
    expect(selectedCalls).toBe(2);
    expect(brokerCalls).toBe(1);
  });

  it("discovers a machine broker stored in an alias subdirectory under .omnyo-machines", async () => {
    const homeDir = await mkdtemp(join(tmpdir(), "omnyo-broker-alias-"));
    homes.push(homeDir);

    const aliasDir = join(homeDir, ".omnyo-machines", "mac-pro-lan.local");
    await mkdir(aliasDir, { recursive: true });
    await writeFile(
      join(aliasDir, DESKTOP_BROWSER_BROKER_DESCRIPTOR_FILE),
      JSON.stringify({
        version: 1,
        hostId: "host_alias",
        serverUrl: "http://127.0.0.1:38886",
        url: "ws://127.0.0.1:4002/desktop-browser",
        token: brokerValue,
      }),
      { mode: 0o600 },
    );

    const identity = launchIds({
      [serverOrigin]: "launch-1",
      "http://127.0.0.1:38886": "launch-1",
    });

    await expect(
      readServerBrokerDescriptor({
        dataDir: join(homeDir, "desktop-profile"),
        homeDir,
        serverOrigin,
        readLaunchId: identity.read,
        differentServers: new Map(),
      }),
    ).resolves.toMatchObject({ hostId: "host_alias" });
  });

  it("discovers the default ~/.omnyo coordinator broker from a public desktop profile", async () => {
    const homeDir = await mkdtemp(join(tmpdir(), "omnyo-broker-home-"));
    homes.push(homeDir);

    const standaloneDataDir = join(homeDir, ".omnyo");
    await mkdir(standaloneDataDir, { recursive: true });
    await writeFile(
      join(standaloneDataDir, DESKTOP_BROWSER_BROKER_DESCRIPTOR_FILE),
      JSON.stringify({
        version: 1,
        hostId: "host_standalone",
        serverUrl: "http://127.0.0.1:38886",
        url: "ws://127.0.0.1:4003/desktop-browser",
        token: brokerValue,
      }),
      { mode: 0o600 },
    );

    await expect(
      readServerBrokerDescriptor({
        dataDir: join(
          homeDir,
          "Library",
          "Application Support",
          "Omnyo",
          "local-instance",
        ),
        homeDir,
        serverOrigin: "http://127.0.0.1:38886",
        readLaunchId: unexpectedLaunchIdRead,
        differentServers: new Map(),
      }),
    ).resolves.toMatchObject({ hostId: "host_standalone" });

    const mismatch = launchIds({
      "http://127.0.0.1:47431": "builtin-launch",
      "http://127.0.0.1:38886": "standalone-launch",
    });

    await expect(
      readServerBrokerDescriptor({
        dataDir: join(
          homeDir,
          "Library",
          "Application Support",
          "Omnyo",
          "local-instance",
        ),
        homeDir,
        serverOrigin: "http://127.0.0.1:47431",
        readLaunchId: mismatch.read,
        differentServers: new Map(),
      }),
    ).rejects.toThrow("No desktop broker found");
  });
});

describe("readServerLaunchId", () => {
  it("forwards credentials option and returns launchId on 200 JSON, null on 401 or HTML", async () => {
    const seen: Array<{
      url: string;
      credentials: RequestCredentials | undefined;
    }> = [];

    const makeFetch =
      (response: Response) =>
      async (input: string, init?: RequestInit): Promise<Response> => {
        seen.push({ url: input, credentials: init?.credentials });

        return response;
      };

    await expect(
      readServerLaunchId("https://alexb.omnyo.link", {
        credentials: "include",
        fetchImpl: makeFetch(
          new Response(JSON.stringify({ ok: true, launchId: "launch-42" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        ),
      }),
    ).resolves.toBe("launch-42");

    await expect(
      readServerLaunchId("https://alexb.omnyo.link", {
        credentials: "include",
        fetchImpl: makeFetch(
          new Response(JSON.stringify({ error: "reauthentication_required" }), {
            status: 401,
          }),
        ),
      }),
    ).resolves.toBeNull();

    await expect(
      readServerLaunchId("https://alexb.omnyo.link", {
        credentials: "omit",
        fetchImpl: makeFetch(
          new Response("<!doctype html><html>Sign in</html>", {
            status: 200,
            headers: { "content-type": "text/html" },
          }),
        ),
      }),
    ).resolves.toBeNull();

    expect(seen).toEqual([
      { url: "https://alexb.omnyo.link/health", credentials: "include" },
      { url: "https://alexb.omnyo.link/health", credentials: "include" },
      { url: "https://alexb.omnyo.link/health", credentials: "omit" },
    ]);
  });
});

async function unexpectedLaunchIdRead(origin: string): Promise<string> {
  throw new Error(`Unexpected server identity read of ${origin}`);
}
