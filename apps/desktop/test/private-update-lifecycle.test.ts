import { inspectFixtureArtifact } from "./fixtures/desktop-update-artifact.js";
import { deferred } from "./fixtures/deferred.js";
import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import type {
  UpdateCheckResult,
  UpdateDownloadedEvent,
  UpdateInfo,
} from "electron-updater";
import {
  createDesktopAutoUpdateService,
  type DesktopAutoUpdaterAdapter,
  type DesktopAutoUpdateErrorArgs,
  type DesktopAutoUpdateLogger,
} from "../src/desktop-auto-update.js";
import type { DesktopAutoUpdateFeedConfig } from "../src/desktop-update-provider.js";

const feed: DesktopAutoUpdateFeedConfig = {
  channel: "latest",
  provider: "generic",
  url: "https://fixture.invalid/private/",
};

const update: UpdateInfo & {
  omnyoPrivate: {
    appId: string;
    teamId: string;
    runtimeVersion: string;
    protocolVersion: number;
  };
} = {
  path: "Omnyo-0.46.2-arm64.zip",
  sha512: "A".repeat(86) + "==",
  omnyoPrivate: {
    appId: "dev.omnyo.private",
    teamId: "Z7T4C33A35",
    runtimeVersion: "0.46.2+private.2",
    protocolVersion: 234,
  },
  files: [
    {
      url: "Omnyo-0.46.2-arm64.zip",
      sha512: "A".repeat(86) + "==",
      size: 128,
    },
  ],
  releaseDate: "2026-10-13T00:00:00.000Z",
  version: "0.46.2",
};

const logger: DesktopAutoUpdateLogger = {
  error() {},
  info() {},
  warn() {},
};

class FixtureUpdater extends EventEmitter implements DesktopAutoUpdaterAdapter {
  feed: DesktopAutoUpdateFeedConfig | null = null;
  autoInstallOnAppQuit: boolean | null = null;
  downloads = 0;
  checks = 0;
  async checkForUpdates(): Promise<UpdateCheckResult> {
    this.checks += 1;

    return { isUpdateAvailable: true, updateInfo: update, versionInfo: update };
  }
  async downloadUpdate(): Promise<string[]> {
    this.downloads += 1;

    return ["/owned-fixture/update.zip"];
  }
  onError(handler: (args: DesktopAutoUpdateErrorArgs) => void): void {
    this.on("failure", handler);
  }
  onUpdateDownloaded(handler: (event: UpdateDownloadedEvent) => void): void {
    this.on("downloaded", handler);
  }
  setAutoDownload(): void {}
  setAutoInstallOnAppQuit(enabled: boolean): void {
    this.autoInstallOnAppQuit = enabled;
  }
  setFeedURL(value: DesktopAutoUpdateFeedConfig): void {
    this.feed = value;
  }
  setForceDevUpdateConfig(): void {}
  setLogger(): void {}
}

function createService(
  updater: FixtureUpdater,
  configuredFeed: DesktopAutoUpdateFeedConfig | null = feed,
  isInstalling?: () => boolean,
) {
  return createDesktopAutoUpdateService({
    currentVersion: "0.46.1",
    enabled: true,
    feedConfig: configuredFeed,
    forceDevUpdateConfig: false,
    inspectArtifact: inspectFixtureArtifact,
    ...(isInstalling === undefined ? {} : { isInstalling }),
    logger,
    platform: "macos",
    updater,
  });
}

async function downloadCandidate(
  updater: FixtureUpdater,
  service: ReturnType<typeof createService>,
): Promise<void> {
  await service.checkForUpdates();
  updater.emit("downloaded", {
    ...update,
    downloadedFile: "/owned-fixture/update.zip",
  });
}

describe("private update lifecycle", () => {
  it("shares a pending check across manual and active triggers before duplicate network requests", async () => {
    const updater = new FixtureUpdater();
    const checkDeferred = deferred();
    let checks = 0;

    updater.checkForUpdates = () => {
      checks += 1;

      return checkDeferred.promise.then(() => ({
        isUpdateAvailable: true,
        updateInfo: update,
        versionInfo: update,
      }));
    };

    const service = createService(updater, feed);

    try {
      const manual = service.checkForUpdates();
      const active = service.checkAfterActive();
      expect(checks).toBe(1);
      expect(updater.downloads).toBe(0);
      checkDeferred.resolve();
      await Promise.all([manual, active]);
      expect(checks).toBe(1);
      expect(updater.downloads).toBe(1);
    } finally {
      checkDeferred.resolve();
      service.stop();
    }
  });

  it("selects only the explicitly configured feed and never stages on ordinary quit", () => {
    const updater = new FixtureUpdater();
    createService(updater);
    expect(updater.feed).toEqual(feed);
    expect(updater.autoInstallOnAppQuit).toBe(false);
  });

  it("leaves missing configuration disabled without an implicit network destination", async () => {
    const updater = new FixtureUpdater();
    const service = createService(updater, null);
    await service.checkForUpdates();
    expect(updater.feed).toBeNull();
    expect(updater.checks).toBe(0);
    expect(updater.downloads).toBe(0);
  });

  it("skips background checks and preserves the downloaded candidate while private installation is active", async () => {
    const updater = new FixtureUpdater();
    let installing = false;
    const service = createService(updater, feed, () => installing);
    await downloadCandidate(updater, service);
    const downloaded = service.getDownloadedCandidate();

    installing = true;
    await service.checkForUpdates();
    expect(updater.checks).toBe(1);
    updater.emit("failure", {
      error: new Error("late updater error during install"),
      message: null,
    });
    expect(service.getDownloadedCandidate()).toBe(downloaded);

    installing = false;
    updater.emit("failure", {
      error: new Error("fixture digest mismatch"),
      message: null,
    });
    expect(service.getInfo().updateDownloaded).toBe(false);
    expect(() => service.getDownloadedCandidate()).toThrow(
      /No verified private update/u,
    );
  });

  it("ignores an unsolicited downloaded event before a verified check", async () => {
    const updater = new FixtureUpdater();
    const service = createService(updater);
    updater.emit("downloaded", {
      ...update,
      downloadedFile: "/owned-fixture/update.zip",
    });
    expect(service.getInfo().updateDownloaded).toBe(false);
    expect(() => service.getDownloadedCandidate()).toThrow(
      /No verified private update/u,
    );
  });

  it("ignores a late downloaded event after candidate invalidation", async () => {
    const updater = new FixtureUpdater();
    const service = createService(updater);
    await service.checkForUpdates();
    updater.emit("failure", {
      error: new Error("synthetic failed download"),
      message: null,
    });
    updater.emit("downloaded", {
      ...update,
      downloadedFile: "/owned-fixture/update.zip",
    });
    expect(service.getInfo().updateDownloaded).toBe(false);
    expect(() => service.getDownloadedCandidate()).toThrow(
      /No verified private update/u,
    );
  });
});
