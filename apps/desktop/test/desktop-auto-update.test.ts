import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { deferred } from "./fixtures/deferred.js";
import { inspectFixtureArtifact } from "./fixtures/desktop-update-artifact.js";
import { publicBetaUpdateFeed } from "../src/public-beta-update.js";
import { describe, expect, it, vi } from "vitest";
import type {
  UpdateCheckResult,
  UpdateDownloadedEvent,
} from "electron-updater";
import {
  createDesktopAutoUpdateService,
  shouldEnableDesktopAutoUpdate,
  type DesktopAutoUpdateDownloadedHandler,
  type DesktopAutoUpdateErrorArgs,
  type DesktopAutoUpdateErrorHandler,
  type DesktopAutoUpdateLogger,
  type DesktopAutoUpdaterAdapter,
} from "../src/desktop-auto-update.js";
import { type DesktopAutoUpdateFeedConfig } from "../src/desktop-update-provider.js";

const checkedAt = "2026-05-21T00:00:00.000Z";

interface LoggerMessages {
  errors: string[];
  infos: string[];
  warnings: string[];
}

class DesktopAutoUpdaterAdapterStub implements DesktopAutoUpdaterAdapter {
  autoDownload: boolean | null = null;
  autoInstallOnAppQuit: boolean | null = null;
  checkForUpdatesCalls = 0;
  downloadUpdateResult: Promise<Array<string>> = Promise.resolve([
    "/tmp/omnyo.zip",
  ]);
  downloadUpdateCalls = 0;
  feedConfigs: DesktopAutoUpdateFeedConfig[] = [];
  forceDevUpdateConfig: boolean | null = null;
  logger: DesktopAutoUpdateLogger | null = null;
  updateCheckResult: UpdateCheckResult | null = null;
  updateCheckError: Error | null = null;

  private readonly errorHandlers = new Set<DesktopAutoUpdateErrorHandler>();
  private readonly updateDownloadedHandlers =
    new Set<DesktopAutoUpdateDownloadedHandler>();

  checkForUpdates(): Promise<UpdateCheckResult | null> {
    this.checkForUpdatesCalls += 1;

    if (this.updateCheckError !== null) {
      return Promise.reject(this.updateCheckError);
    }

    return Promise.resolve(this.updateCheckResult);
  }

  downloadUpdate(): Promise<Array<string>> {
    this.downloadUpdateCalls += 1;

    return this.downloadUpdateResult;
  }

  emitError(args: DesktopAutoUpdateErrorArgs): void {
    for (const handler of this.errorHandlers) {
      handler(args);
    }
  }

  async emitUpdateDownloaded(event: UpdateDownloadedEvent): Promise<void> {
    for (const handler of this.updateDownloadedHandlers) {
      await handler(event);
    }
  }

  onError(handler: DesktopAutoUpdateErrorHandler): void {
    this.errorHandlers.add(handler);
  }

  onUpdateDownloaded(handler: DesktopAutoUpdateDownloadedHandler): void {
    this.updateDownloadedHandlers.add(handler);
  }

  setAutoDownload(enabled: boolean): void {
    this.autoDownload = enabled;
  }

  setAutoInstallOnAppQuit(enabled: boolean): void {
    this.autoInstallOnAppQuit = enabled;
  }

  setFeedURL(config: DesktopAutoUpdateFeedConfig): void {
    this.feedConfigs.push(config);
  }

  setForceDevUpdateConfig(enabled: boolean): void {
    this.forceDevUpdateConfig = enabled;
  }

  setLogger(logger: DesktopAutoUpdateLogger): void {
    this.logger = logger;
  }
}

function createUpdateInfo(
  version: string,
  runtimeVersion = version + "+private.2",
) {
  return {
    omnyoPrivate: {
      appId: "dev.omnyo.private",
      teamId: "Z7T4C33A35",
      runtimeVersion,
      protocolVersion: 270,
    },
    files: [
      {
        sha512: "A".repeat(86) + "==",
        size: 128,
        url: `omnyo-${version}-universal.zip`,
      },
    ],
    path: `omnyo-${version}-universal.zip`,
    releaseDate: checkedAt,
    sha512: "BASE64_SHA512",
    version,
  };
}

function createUpdateCheckResult(
  version: string,
  options: { isUpdateAvailable?: boolean; runtimeVersion?: string } = {},
): UpdateCheckResult {
  const updateInfo = createUpdateInfo(version, options.runtimeVersion);

  return {
    downloadPromise: null,
    isUpdateAvailable: options.isUpdateAvailable ?? true,
    updateInfo,
    versionInfo: updateInfo,
  };
}

function createDownloadedEvent(version: string): UpdateDownloadedEvent {
  return {
    ...createUpdateInfo(version),
    downloadedFile: "/tmp/omnyo.zip",
  };
}

function createLoggerMessages(): LoggerMessages {
  return {
    errors: [],
    infos: [],
    warnings: [],
  };
}

function createLogger(messages: LoggerMessages): DesktopAutoUpdateLogger {
  return {
    error(message) {
      messages.errors.push(message);
    },
    info(message) {
      messages.infos.push(message);
    },
    warn(message) {
      messages.warnings.push(message);
    },
  };
}

describe("desktop auto-update scheduler integration", () => {
  const feedConfig: DesktopAutoUpdateFeedConfig = {
    provider: "generic",
    channel: "latest",
    url: "https://fixture.invalid/releases/",
  };

  function service(
    updater: DesktopAutoUpdaterAdapterStub,
    messages = createLoggerMessages(),
    now = () => Date.parse(checkedAt),
    inspectArtifact = inspectFixtureArtifact,
  ) {
    return createDesktopAutoUpdateService({
      currentVersion: "0.0.1",
      enabled: true,
      feedConfig,
      forceDevUpdateConfig: false,
      inspectArtifact,
      logger: createLogger(messages),
      now,
      platform: "macos",
      updater,
    });
  }

  it("publishes Install only after inspection, then rechecks the digest without unpacking twice", async () => {
    const updater = new DesktopAutoUpdaterAdapterStub();
    const result = createUpdateCheckResult("0.0.2");
    const bytes = await readFile(__filename);
    Object.assign(result.updateInfo.files[0]!, {
      size: bytes.length,
      sha512: createHash("sha512").update(bytes).digest("base64"),
    });
    updater.updateCheckResult = result;
    const gate = deferred();

    const inspect = vi.fn(
      async (candidate: Parameters<typeof inspectFixtureArtifact>[0]) => {
        await gate.promise;

        return inspectFixtureArtifact(candidate);
      },
    );

    const owner = service(updater, undefined, undefined, inspect);
    await owner.checkForUpdates();

    const event = {
      ...result.updateInfo,
      downloadedFile: __filename,
    };

    const pending = updater.emitUpdateDownloaded(event);
    expect(inspect).toHaveBeenCalledOnce();
    expect(owner.getInfo()).toMatchObject({
      updateDownloaded: false,
      pendingVersion: null,
    });
    expect(() => owner.getDownloadedCandidate()).toThrow();
    await updater.emitUpdateDownloaded(event);
    await owner.checkForUpdates();
    expect(updater.downloadUpdateCalls).toBe(1);
    gate.resolve();
    await pending;
    expect(owner.getInfo().updateDownloaded).toBe(true);
    const prepared = owner.getDownloadedCandidate();
    expect(prepared.artifact.version).toBe("0.0.2");
    await owner.checkForUpdates();
    expect(await owner.getInstallCandidate()).toBe(prepared);
    expect(inspect).toHaveBeenCalledOnce();
  });

  it("withdraws a prepared update if the file no longer matches at install time", async () => {
    const updater = new DesktopAutoUpdaterAdapterStub();
    const result = createUpdateCheckResult("0.0.2");
    result.updateInfo.files[0]!.size = (await readFile(__filename)).length;
    updater.updateCheckResult = result;
    const owner = service(updater);
    await owner.checkForUpdates();
    await updater.emitUpdateDownloaded({
      ...result.updateInfo,
      downloadedFile: __filename,
    });
    await expect(owner.getInstallCandidate()).rejects.toThrow(/changed/);
    expect(owner.getInfo()).toMatchObject({
      updateDownloaded: false,
      downloadState: "failed",
    });
    expect(() => owner.getDownloadedCandidate()).toThrow();
  });

  it("never promotes a failed or superseded inspection and can retry", async () => {
    const updater = new DesktopAutoUpdaterAdapterStub();
    updater.updateCheckResult = createUpdateCheckResult("0.0.2");
    const gate = deferred();

    const inspect = vi
      .fn(inspectFixtureArtifact)
      .mockRejectedValueOnce(new Error("synthetic failure"))
      .mockImplementationOnce(async (candidate) => {
        await gate.promise;

        return inspectFixtureArtifact(candidate);
      });

    const owner = service(updater, undefined, undefined, inspect);
    await owner.checkForUpdates();
    await updater.emitUpdateDownloaded(createDownloadedEvent("0.0.2"));
    expect(owner.getInfo().downloadState).toBe("failed");
    expect(() => owner.getDownloadedCandidate()).toThrow();
    await owner.checkForUpdates();
    const late = updater.emitUpdateDownloaded(createDownloadedEvent("0.0.2"));
    updater.emitError({ error: new Error("invalidated"), message: null });
    updater.updateCheckResult = createUpdateCheckResult("0.0.3");
    await owner.checkForUpdates();
    await updater.emitUpdateDownloaded(createDownloadedEvent("0.0.3"));
    gate.resolve();
    await late;
    expect(owner.getInfo().pendingVersion).toBe("0.0.3");
    expect(owner.getDownloadedCandidate().artifact.version).toBe("0.0.3");
  });

  it("discovers a newly published update at the next minute and stops scheduled checks", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(checkedAt);
    const updater = new DesktopAutoUpdaterAdapterStub();
    const owner = service(updater, createLoggerMessages(), () => Date.now());

    try {
      owner.start();
      await owner.checkForUpdates();
      await vi.advanceTimersByTimeAsync(59_999);
      expect(updater.checkForUpdatesCalls).toBe(1);
      expect(owner.getInfo().updateAvailable).toBe(false);

      updater.updateCheckResult = createUpdateCheckResult("0.0.2");
      await vi.advanceTimersByTimeAsync(1);
      expect(updater.checkForUpdatesCalls).toBe(2);
      expect(updater.downloadUpdateCalls).toBe(1);
      expect(owner.getInfo().updateAvailable).toBe(true);

      owner.stop();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(updater.checkForUpdatesCalls).toBe(2);
    } finally {
      owner.stop();
      vi.useRealTimers();
    }
  });

  it("checks again on activation after one minute without checking earlier", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(checkedAt);
    const updater = new DesktopAutoUpdaterAdapterStub();
    const owner = service(updater, createLoggerMessages(), () => Date.now());

    try {
      await owner.checkForUpdates();
      updater.updateCheckResult = createUpdateCheckResult("0.0.2");
      await vi.advanceTimersByTimeAsync(59_999);
      await owner.checkAfterActive();
      expect(updater.checkForUpdatesCalls).toBe(1);
      expect(owner.getInfo().updateAvailable).toBe(false);

      await vi.advanceTimersByTimeAsync(1);
      await owner.checkAfterActive();
      expect(updater.checkForUpdatesCalls).toBe(2);
      expect(updater.downloadUpdateCalls).toBe(1);
      expect(owner.getInfo().updateAvailable).toBe(true);
    } finally {
      owner.stop();
      vi.useRealTimers();
    }
  });

  it("downloads a validated Windows NSIS candidate without installing on quit", async () => {
    const updater = new DesktopAutoUpdaterAdapterStub();
    const result = createUpdateCheckResult("0.0.2");

    const updateInfo = {
      ...result.updateInfo,
      files: [{ url: "private.exe", size: 128, sha512: "A".repeat(86) + "==" }],
      omnyoPrivate: {
        appId: "dev.bb.private",
        teamId: "",
        platform: "windows",
        runtimeVersion: "0.0.2+private.2",
        protocolVersion: 236,
        runtimeSha256: "a".repeat(64),
        desktopSha256: "b".repeat(64),
        executableSha256: "c".repeat(64),
      },
    };

    updater.updateCheckResult = { ...result, updateInfo };

    const owner = createDesktopAutoUpdateService({
      appId: "dev.bb.private",
      currentVersion: "0.0.1",
      enabled: true,
      feedConfig,
      forceDevUpdateConfig: false,
      inspectArtifact: inspectFixtureArtifact,
      logger: createLogger(createLoggerMessages()),
      platform: "windows",
      updater,
    });

    await owner.checkForUpdates();
    expect(updater.downloadUpdateCalls).toBe(1);
    expect(updater.autoInstallOnAppQuit).toBe(false);
  });

  it("downloads a validated Linux AppImage candidate without installing on quit", async () => {
    const updater = new DesktopAutoUpdaterAdapterStub();
    const result = createUpdateCheckResult("1.0.351");

    const updateInfo = {
      ...result.updateInfo,
      files: [
        {
          url: "omnyo-1.0.351-arm64.AppImage",
          size: 128,
          sha512: "A".repeat(86) + "==",
        },
      ],
      omnyoPrivate: {
        appId: "dev.omnyo.beta",
        teamId: "",
        platform: "linux",
        runtimeVersion: "1.0.351",
        protocolVersion: 270,
        runtimeSha256: "a".repeat(64),
        desktopSha256: "b".repeat(64),
        executableSha256: "c".repeat(64),
      },
    };

    updater.updateCheckResult = { ...result, updateInfo };

    const owner = createDesktopAutoUpdateService({
      appId: "dev.omnyo.beta",
      currentVersion: "1.0.350",
      enabled: true,
      feedConfig: publicBetaUpdateFeed("linux", "arm64"),
      forceDevUpdateConfig: false,
      inspectArtifact: inspectFixtureArtifact,
      logger: createLogger(createLoggerMessages()),
      platform: "linux",
      updater,
    });

    await owner.checkForUpdates();
    expect(updater.downloadUpdateCalls).toBe(1);
    expect(updater.autoInstallOnAppQuit).toBe(false);
    await updater.emitUpdateDownloaded({
      ...updateInfo,
      downloadedFile: "/tmp/omnyo-1.0.351-arm64.AppImage",
    });
    expect(owner.getInfo()).toMatchObject({
      latestVersion: "1.0.351",
      pendingVersion: "1.0.351",
      downloadState: "downloaded",
      updateAvailable: true,
      updateDownloaded: true,
    });
    expect(owner.getDownloadedCandidate().file).toBe(
      "/tmp/omnyo-1.0.351-arm64.AppImage",
    );
  });

  it("rechecks the feed for newer releases without re-downloading the already downloaded candidate", async () => {
    const updater = new DesktopAutoUpdaterAdapterStub();
    updater.updateCheckResult = createUpdateCheckResult("0.0.2");
    let time = Date.parse(checkedAt);
    const owner = service(updater, createLoggerMessages(), () => time);
    await owner.checkForUpdates();
    await updater.emitUpdateDownloaded(createDownloadedEvent("0.0.2"));
    await owner.checkForUpdates();
    time += 16 * 60 * 1000;
    await owner.checkAfterActive();
    expect(updater.checkForUpdatesCalls).toBe(3);
    expect(updater.downloadUpdateCalls).toBe(1);
    expect(owner.getInfo()).toMatchObject({
      pendingVersion: "0.0.2",
      updateDownloaded: true,
    });

    updater.updateCheckResult = createUpdateCheckResult("0.0.3");
    await owner.checkForUpdates();
    expect(updater.downloadUpdateCalls).toBe(2);
    expect(owner.getInfo()).toMatchObject({
      latestVersion: "0.0.3",
      downloadState: "downloading",
    });

    await updater.emitUpdateDownloaded(createDownloadedEvent("0.0.3"));
    expect(owner.getInfo()).toMatchObject({
      latestVersion: "0.0.3",
      pendingVersion: "0.0.3",
      downloadState: "downloaded",
      updateDownloaded: true,
    });
  });

  it("preserves an already verified downloaded candidate across transient recheck errors", async () => {
    const updater = new DesktopAutoUpdaterAdapterStub();
    updater.updateCheckResult = createUpdateCheckResult("0.0.2");
    const owner = service(updater, createLoggerMessages());
    await owner.checkForUpdates();
    await updater.emitUpdateDownloaded(createDownloadedEvent("0.0.2"));

    updater.updateCheckError = new Error("transient network timeout");
    await owner.checkForUpdates();

    expect(owner.getInfo()).toMatchObject({
      pendingVersion: "0.0.2",
      downloadState: "downloaded",
      updateDownloaded: true,
    });
  });
  it("reports failed checks with safe error codes without echoing upstream payload and permits recovery", async () => {
    const updater = new DesktopAutoUpdaterAdapterStub();

    const errorWithUrl = Object.assign(
      new Error("https://secret.example/synthetic-private-url"),
      {
        code: "ERR_UPDATER_CHANNEL_FILE_NOT_FOUND",
        statusCode: 404,
      },
    );

    updater.updateCheckError = errorWithUrl;
    const messages = createLoggerMessages();
    const owner = service(updater, messages);
    await owner.checkForUpdates();
    expect(owner.getInfo().updateAvailable).toBe(false);
    expect(messages.errors.join(" ")).toContain("HTTP 404");
    expect(messages.errors.join(" ")).toContain(
      "ERR_UPDATER_CHANNEL_FILE_NOT_FOUND",
    );
    expect(messages.errors.join(" ")).not.toContain("synthetic-private-url");
    updater.updateCheckError = null;
    updater.updateCheckResult = createUpdateCheckResult("0.0.2");
    await owner.checkForUpdates();
    expect(owner.getInfo().updateAvailable).toBe(true);
    expect(messages.infos.some((line) => line.includes("0.0.1 -> 0.0.2"))).toBe(
      true,
    );
  });
  it("reports rejected downloads and clears installation eligibility", async () => {
    const updater = new DesktopAutoUpdaterAdapterStub();
    updater.updateCheckResult = createUpdateCheckResult("0.0.2");
    updater.downloadUpdateResult = Promise.reject(
      new Error("synthetic-private-url"),
    );
    void updater.downloadUpdateResult.catch(() => {});
    const messages = createLoggerMessages();
    const owner = service(updater, messages);
    await owner.checkForUpdates();
    expect(owner.getInfo().downloadState).toBe("failed");
    expect(owner.getInfo().updateDownloaded).toBe(false);
    expect(messages.errors.join(" ")).toContain(
      "Desktop update download failed",
    );
    expect(messages.errors.join(" ")).not.toContain("synthetic-private-url");
  });
  it("does not initialize updater in development without the explicit override", async () => {
    const updater = new DesktopAutoUpdaterAdapterStub();
    const messages = createLoggerMessages();

    const enabled = shouldEnableDesktopAutoUpdate({
      env: {},
      isPackaged: false,
    });

    const owner = createDesktopAutoUpdateService({
      currentVersion: "0.0.1",
      enabled,
      feedConfig,
      forceDevUpdateConfig: false,
      inspectArtifact: inspectFixtureArtifact,
      logger: createLogger(messages),
      platform: "macos",
      updater,
    });

    owner.start();
    await owner.checkForUpdates();
    expect(updater.feedConfigs).toEqual([]);
    expect(updater.checkForUpdatesCalls).toBe(0);
    expect(messages.infos).toEqual([]);
  });
  it("allows the explicit development override", () => {
    expect(
      shouldEnableDesktopAutoUpdate({
        env: { OMNYO_DESKTOP_AUTO_UPDATE: "1" },
        isPackaged: false,
      }),
    ).toBe(true);
    expect(
      shouldEnableDesktopAutoUpdate({
        env: {},
        isPackaged: true,
        platform: "linux",
      }),
    ).toBe(false);
    expect(
      shouldEnableDesktopAutoUpdate({
        env: { APPIMAGE: "/home/user/Omnyo-Linux-arm64.AppImage" },
        isPackaged: true,
        platform: "linux",
      }),
    ).toBe(true);
  });
});

it("pins beta at construction and stays immutable if the caller mutates its config", async () => {
  const updater = new DesktopAutoUpdaterAdapterStub();
  const feed = publicBetaUpdateFeed();

  const args = {
    currentVersion: "0.46.316+private.1",
    enabled: true,
    feedConfig: feed,
    appId: "dev.omnyo.beta",
    forceDevUpdateConfig: false,
    inspectArtifact: inspectFixtureArtifact,
    logger: createLogger(createLoggerMessages()),
    platform: "macos" as const,
    updater,
  };

  expect(() =>
    createDesktopAutoUpdateService({ ...args, appId: "dev.omnyo.private" }),
  ).toThrow("policy differs");
  expect(() =>
    createDesktopAutoUpdateService({
      ...args,
      feedConfig: {
        ...feed,
        url: "https://github.com/other/repo/releases/download/macos/",
      },
    }),
  ).toThrow("policy differs");
  expect(updater.feedConfigs).toEqual([]);
  const owner = createDesktopAutoUpdateService(args);
  feed.url = "https://github.com/other/repo/releases/download/macos/";
  expect(updater.feedConfigs).toEqual([publicBetaUpdateFeed()]);

  const updateInfo = {
    ...createUpdateInfo("0.46.317"),
    omnyoPrivate: {
      ...createUpdateInfo("0.46.317").omnyoPrivate,
      appId: "dev.omnyo.beta",
    },
  };

  updater.updateCheckResult = {
    ...createUpdateCheckResult("0.46.317"),
    updateInfo,
  };
  await owner.checkForUpdates();
  expect(updater.checkForUpdatesCalls).toBe(1);
  expect(updater.downloadUpdateCalls).toBe(1);
  expect(owner.getInfo().updateAvailable).toBe(true);
  owner.stop();
});

it("disables differential downloads for both private latest and public-beta feeds", async () => {
  const { createElectronAutoUpdaterAdapter } =
    await import("../src/desktop-auto-update.js");

  for (const config of [
    {
      provider: "generic" as const,
      channel: "latest" as const,
      url: "https://fixture.invalid/private/",
    },
    publicBetaUpdateFeed(),
  ]) {
    const fakeUpdater = {
      disableDifferentialDownload: false,
      setFeedURL: vi.fn(),
    };

    const adapter = createElectronAutoUpdaterAdapter(fakeUpdater as never);
    adapter.setFeedURL(config);
    expect(fakeUpdater.disableDifferentialDownload).toBe(true);
    expect(fakeUpdater.setFeedURL).toHaveBeenCalledWith(config);
  }
});

it("detects untagged 1.0.283 -> 1.0.284 releases and logs up-to-date transitions without repetition", async () => {
  const updater = new DesktopAutoUpdaterAdapterStub();
  const messages = createLoggerMessages();
  updater.updateCheckResult = createUpdateCheckResult("1.0.283", {
    isUpdateAvailable: false,
    runtimeVersion: "1.0.283",
  });

  const owner = createDesktopAutoUpdateService({
    currentVersion: "1.0.283",
    enabled: true,
    feedConfig: {
      provider: "generic",
      channel: "latest",
      url: "https://fixture.invalid/releases/",
    },
    forceDevUpdateConfig: false,
    inspectArtifact: inspectFixtureArtifact,
    logger: createLogger(messages),
    platform: "macos",
    updater,
  });

  owner.start();
  await owner.checkForUpdates();
  await owner.checkForUpdates();

  const upToDateLogs = messages.infos.filter((line) =>
    line.includes("up to date"),
  );

  expect(upToDateLogs).toHaveLength(1);
  expect(upToDateLogs[0]).toContain("current=1.0.283, feed=1.0.283");

  const next = createUpdateCheckResult("1.0.284", {
    runtimeVersion: "1.0.284",
  });

  updater.updateCheckResult = next;
  await owner.checkForUpdates();
  await updater.emitUpdateDownloaded({
    ...next.updateInfo,
    downloadedFile: "/tmp/omnyo-1.0.284.zip",
  });
  expect(owner.getInfo()).toMatchObject({
    version: "1.0.283",
    latestVersion: "1.0.284",
    pendingVersion: "1.0.284",
    updateAvailable: true,
    updateDownloaded: true,
    downloadState: "downloaded",
  });
  expect(
    messages.infos.some((line) => line.includes("1.0.283 -> 1.0.284")),
  ).toBe(true);
  expect(
    messages.infos.some((line) =>
      line.includes("Desktop update ready (1.0.284)"),
    ),
  ).toBe(true);
  owner.stop();
});

it("ignores an unsolicited or mismatched downloaded candidate and surfaces validation failure cleanly", async () => {
  const updater = new DesktopAutoUpdaterAdapterStub();
  const baseInfo = createUpdateInfo("0.46.317");
  updater.updateCheckResult = {
    ...createUpdateCheckResult("0.46.317"),
    updateInfo: baseInfo,
  };
  const messages = createLoggerMessages();

  const owner = createDesktopAutoUpdateService({
    currentVersion: "0.46.316+private.1",
    enabled: true,
    feedConfig: {
      provider: "generic",
      channel: "latest",
      url: "https://fixture.invalid/releases/",
    },
    forceDevUpdateConfig: false,
    inspectArtifact: inspectFixtureArtifact,
    logger: createLogger(messages),
    platform: "macos",
    updater,
  });

  await owner.checkForUpdates();
  expect(updater.downloadUpdateCalls).toBe(1);

  const mismatchedDownloadedEvent = {
    ...baseInfo,
    omnyoPrivate: { ...baseInfo.omnyoPrivate, teamId: "OTHERTEAM1" },
    downloadedFile: "/synthetic/invalid.zip",
  };

  await updater.emitUpdateDownloaded(mismatchedDownloadedEvent);
  expect(owner.getInfo().downloadState).toBe("failed");
  expect(() => owner.getDownloadedCandidate()).toThrow();
  expect(messages.errors.join(" ")).toContain("teamId");
  owner.stop();
});

it("preserves a verified downloaded update when a newer candidate fails artifact inspection", async () => {
  const updater = new DesktopAutoUpdaterAdapterStub();
  const messages = createLoggerMessages();
  const v1 = createUpdateCheckResult("1.0.1", { runtimeVersion: "1.0.1" });
  const v2 = createUpdateCheckResult("1.0.2", { runtimeVersion: "1.0.2" });
  let inspectCount = 0;

  const owner = createDesktopAutoUpdateService({
    currentVersion: "1.0.0",
    enabled: true,
    feedConfig: {
      provider: "generic",
      channel: "latest",
      url: "https://fixture.invalid/releases/",
    },
    forceDevUpdateConfig: false,
    inspectArtifact: async (candidate) => {
      inspectCount += 1;

      if (inspectCount === 2) throw new Error("corrupt v2");

      return inspectFixtureArtifact(candidate);
    },
    logger: createLogger(messages),
    platform: "macos",
    updater,
  });

  updater.updateCheckResult = v1;
  await owner.checkForUpdates();
  await updater.emitUpdateDownloaded({
    ...v1.updateInfo,
    downloadedFile: "/tmp/v1.zip",
  });
  const firstCandidate = owner.getDownloadedCandidate();

  updater.updateCheckResult = v2;
  await owner.checkForUpdates();
  await updater.emitUpdateDownloaded({
    ...v2.updateInfo,
    downloadedFile: "/tmp/v2.zip",
  });

  expect(owner.getDownloadedCandidate()).toBe(firstCandidate);
  expect(owner.getInfo().updateDownloaded).toBe(true);
  expect(owner.getInfo().pendingVersion).toBe("1.0.1");
  expect(messages.warnings.join(" ")).toContain(
    "keeping verified downloaded update",
  );
  owner.stop();
});

it("preserves a verified downloaded update when updater emits error during artifact inspection", async () => {
  const updater = new DesktopAutoUpdaterAdapterStub();
  const messages = createLoggerMessages();
  const v1 = createUpdateCheckResult("1.0.1", { runtimeVersion: "1.0.1" });
  const v2 = createUpdateCheckResult("1.0.2", { runtimeVersion: "1.0.2" });
  let releaseV2Inspect!: () => void;
  let inspectCount = 0;

  const owner = createDesktopAutoUpdateService({
    currentVersion: "1.0.0",
    enabled: true,
    feedConfig: {
      provider: "generic",
      channel: "latest",
      url: "https://fixture.invalid/releases/",
    },
    forceDevUpdateConfig: false,
    inspectArtifact: async (candidate) => {
      inspectCount += 1;

      if (inspectCount === 2) {
        await new Promise<void>((r) => (releaseV2Inspect = r));
      }

      return inspectFixtureArtifact(candidate);
    },
    logger: createLogger(messages),
    platform: "macos",
    updater,
  });

  updater.updateCheckResult = v1;
  await owner.checkForUpdates();
  await updater.emitUpdateDownloaded({
    ...v1.updateInfo,
    downloadedFile: "/tmp/v1.zip",
  });
  const firstCandidate = owner.getDownloadedCandidate();

  updater.updateCheckResult = v2;
  await owner.checkForUpdates();

  const v2Download = updater.emitUpdateDownloaded({
    ...v2.updateInfo,
    downloadedFile: "/tmp/v2.zip",
  });

  updater.emitError({
    error: new Error("transient feed failure"),
    message: null,
  });
  releaseV2Inspect();
  await v2Download;

  expect(owner.getDownloadedCandidate()).toBe(firstCandidate);
  expect(owner.getInfo().updateDownloaded).toBe(true);
  expect(owner.getInfo().pendingVersion).toBe("1.0.1");
  owner.stop();
});

it("times out a hung updater check without locking future checks", async () => {
  const updater = new DesktopAutoUpdaterAdapterStub();
  const messages = createLoggerMessages();

  const pending: {
    resolve: ((value: UpdateCheckResult | null) => void) | null;
  } = { resolve: null };

  const pendingCheck = new Promise<UpdateCheckResult | null>((resolve) => {
    pending.resolve = resolve;
  });

  let callCount = 0;

  updater.checkForUpdates = () => {
    callCount += 1;

    if (callCount === 1) {
      return pendingCheck;
    }

    return Promise.resolve(
      createUpdateCheckResult("1.0.0", {
        isUpdateAvailable: false,
        runtimeVersion: "1.0.0",
      }),
    );
  };

  const owner = createDesktopAutoUpdateService({
    checkTimeoutMs: 25,
    currentVersion: "1.0.0",
    enabled: true,
    feedConfig: {
      provider: "generic",
      channel: "latest",
      url: "https://fixture.invalid/releases/",
    },
    forceDevUpdateConfig: false,
    inspectArtifact: inspectFixtureArtifact,
    logger: createLogger(messages),
    platform: "macos",
    updater,
  });

  const timedOutInfo = await owner.checkForUpdates();
  expect(callCount).toBe(1);
  expect(timedOutInfo.downloadState).toBe("idle");
  expect(messages.warnings.join(" ")).toContain("timed out after 25ms");

  const recoveredInfo = await owner.checkForUpdates();
  expect(callCount).toBe(2);
  expect(recoveredInfo.latestVersion).toBe("1.0.0");

  pending.resolve?.(null);
  owner.stop();
});
