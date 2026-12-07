import { isDeepStrictEqual } from "node:util";
import { assertPublicBetaUpdatePolicy } from "./public-beta-update.js";
import type {
  AppUpdater,
  UpdateCheckResult,
  UpdateDownloadedEvent,
  UpdateInfo,
} from "electron-updater";
import type { OmnyoDesktopInfo } from "@omnyo/desktop-contract";
import { type DesktopAutoUpdateFeedConfig } from "./desktop-update-provider.js";
import {
  parsePrivateReleaseInfo,
  type PrivateReleaseInfo,
} from "./private-update-config.js";
import {
  createDesktopUpdateScheduler,
  type DesktopUpdateService,
} from "./desktop-update-scheduler.js";

export interface DesktopAutoUpdateLogger {
  error(message: string): void;
  info(message: string): void;
  warn(message: string): void;
}

export type DesktopAutoUpdateAvailableHandler = (info: UpdateInfo) => void;

export type DesktopAutoUpdateDownloadedHandler = (
  event: UpdateDownloadedEvent,
) => void;

export type DesktopAutoUpdateNotAvailableHandler = (info: UpdateInfo) => void;

export interface DesktopAutoUpdateErrorArgs {
  error: Error;
  message: string | null;
}

export type DesktopAutoUpdateErrorHandler = (
  args: DesktopAutoUpdateErrorArgs,
) => void;

export interface DesktopAutoUpdaterAdapter {
  checkForUpdates(): Promise<UpdateCheckResult | null>;
  downloadUpdate(): Promise<Array<string>>;
  onError(handler: DesktopAutoUpdateErrorHandler): void;
  onUpdateAvailable(handler: DesktopAutoUpdateAvailableHandler): void;
  onUpdateDownloaded(handler: DesktopAutoUpdateDownloadedHandler): void;
  onUpdateNotAvailable(handler: DesktopAutoUpdateNotAvailableHandler): void;
  quitAndInstall(): void;
  setAutoDownload(enabled: boolean): void;
  setAutoInstallOnAppQuit(enabled: boolean): void;
  setFeedURL(config: DesktopAutoUpdateFeedConfig): void;
  setForceDevUpdateConfig(enabled: boolean): void;
  setLogger(logger: DesktopAutoUpdateLogger): void;
}

interface CreateDesktopAutoUpdateServiceArgs {
  currentVersion: string;
  enabled: boolean;
  feedConfig?: DesktopAutoUpdateFeedConfig | null;
  appId?: string;
  forceDevUpdateConfig: boolean;
  logger: DesktopAutoUpdateLogger;
  now?: () => number;
  platform: OmnyoDesktopInfo["platform"];
  updater: DesktopAutoUpdaterAdapter;
}

interface ShouldEnableDesktopAutoUpdateArgs {
  env: NodeJS.ProcessEnv;
  isPackaged: boolean;
}

export interface PrivateInstallLifecycle {
  acquireInstallHold(): Promise<void>;
  stageNativeUpdate(): Promise<void>;
  finishQuit(): Promise<void>;
}

export interface DesktopAutoUpdateService extends DesktopUpdateService {
  getDownloadedCandidate(): { file: string; release: PrivateReleaseInfo };
  installUpdate(lifecycle: PrivateInstallLifecycle): Promise<void>;
}

function createBaseInfo(
  currentVersion: string,
  platform: OmnyoDesktopInfo["platform"],
): OmnyoDesktopInfo {
  return {
    downloadState: "idle",
    lastCheckedAt: null,
    latestVersion: null,
    pendingVersion: null,
    platform,
    updateAvailable: false,
    updateDownloaded: false,
    version: currentVersion,
  };
}

export function shouldEnableDesktopAutoUpdate(
  args: ShouldEnableDesktopAutoUpdateArgs,
): boolean {
  return args.isPackaged || args.env.OMNYO_DESKTOP_AUTO_UPDATE === "1";
}

export function createElectronAutoUpdaterAdapter(
  updater: AppUpdater,
): DesktopAutoUpdaterAdapter {
  return {
    checkForUpdates() {
      return updater.checkForUpdates();
    },
    downloadUpdate() {
      return updater.downloadUpdate();
    },
    onError(handler) {
      updater.on("error", (error, message) => {
        handler({ error, message: message ?? null });
      });
    },
    onUpdateAvailable(handler) {
      updater.on("update-available", handler);
    },
    onUpdateDownloaded(handler) {
      updater.on("update-downloaded", handler);
    },
    onUpdateNotAvailable(handler) {
      updater.on("update-not-available", handler);
    },
    quitAndInstall() {
      updater.quitAndInstall();
    },
    setAutoDownload(enabled) {
      updater.autoDownload = enabled;
    },
    setAutoInstallOnAppQuit(enabled) {
      updater.autoInstallOnAppQuit = enabled;
    },
    setFeedURL(config) {
      updater.disableDifferentialDownload = true;
      updater.setFeedURL(config);
    },
    setForceDevUpdateConfig(enabled) {
      updater.forceDevUpdateConfig = enabled;
    },
    setLogger(logger) {
      updater.logger = logger;
    },
  };
}

const SAFE_RELEASE_GATE_PATTERN =
  /^Private update (?:configuration|release) is invalid \([a-zA-Z-]+\)$/;

const SAFE_ERROR_CODE_PATTERN = /^[A-Z0-9_]{2,64}$/;

function extractSafeErrorParts(error: unknown): string[] {
  const parts: string[] = [];

  const collect = (value: unknown) => {
    if (value === null || value === undefined || typeof value !== "object") {
      return;
    }

    if (
      value instanceof Error &&
      (SAFE_RELEASE_GATE_PATTERN.test(value.message) ||
        value.message.startsWith("Public macOS update policy differs"))
    ) {
      parts.push(value.message);
    }

    if (
      "statusCode" in value &&
      typeof value.statusCode === "number" &&
      Number.isInteger(value.statusCode) &&
      value.statusCode >= 100 &&
      value.statusCode < 600
    ) {
      parts.push(`HTTP ${value.statusCode}`);
    }

    if (
      "code" in value &&
      typeof value.code === "string" &&
      SAFE_ERROR_CODE_PATTERN.test(value.code)
    ) {
      parts.push(value.code);
    }
  };

  collect(error);

  if (
    error !== null &&
    typeof error === "object" &&
    "cause" in error &&
    error.cause !== error
  ) {
    collect(error.cause);
  }

  return [...new Set(parts)];
}

function formatSafeDetail(error: unknown): string {
  const parts = extractSafeErrorParts(error);

  return parts.length === 0 ? "" : ` (${parts.join(", ")})`;
}

function describeUpdateFailure(
  stage: "check" | "download" | "validation",
  error: unknown,
  preservingDownloaded: boolean,
): string {
  const detail = formatSafeDetail(error);

  return preservingDownloaded
    ? `Desktop update ${stage} failed${detail}; keeping verified downloaded update.`
    : `Desktop update ${stage} failed${detail}; installation is unavailable.`;
}

function feedHostLabel(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "invalid-host";
  }
}

export function createDesktopAutoUpdateService(
  args: CreateDesktopAutoUpdateServiceArgs,
): DesktopAutoUpdateService {
  const now = args.now ?? (() => Date.now());

  const feed =
    args.feedConfig == null ? null : Object.freeze({ ...args.feedConfig });

  if (feed !== null)
    assertPublicBetaUpdatePolicy(feed, args.appId, args.platform);

  const enabled =
    args.enabled &&
    feed !== null &&
    (args.platform === "macos" || args.platform === "windows");

  type AutoUpdateCandidateState =
    | { kind: "idle"; generation: number }
    | {
        kind: "selected";
        generation: number;
        candidate: PrivateReleaseInfo;
        fallback: { file: string; release: PrivateReleaseInfo } | null;
      }
    | {
        kind: "downloaded";
        generation: number;
        candidate: { file: string; release: PrivateReleaseInfo };
      };

  let candidateState: AutoUpdateCandidateState = {
    kind: "idle",
    generation: 0,
  };

  let checkSequence = 0;
  let installing: Promise<void> | null = null;
  let started = false;
  let lastLoggedUpToDateKey: string | null = null;

  function currentCandidateState(): AutoUpdateCandidateState {
    return candidateState;
  }

  function isSameCandidateRelease(
    left: PrivateReleaseInfo,
    right: PrivateReleaseInfo,
  ): boolean {
    return (
      left.version === right.version &&
      isDeepStrictEqual(left.files, right.files) &&
      isDeepStrictEqual(left.omnyoPrivate, right.omnyoPrivate)
    );
  }

  const scheduler = createDesktopUpdateScheduler({
    enabled,
    initialInfo: createBaseInfo(args.currentVersion, args.platform),
    now,
    runCheck,
    shouldSkipCheck: () => installing !== null,
  });

  function restoreDownloadedCandidate(
    downloaded: { file: string; release: PrivateReleaseInfo },
    checkedAt?: string,
  ): void {
    candidateState = {
      kind: "downloaded",
      generation: candidateState.generation + 1,
      candidate: downloaded,
    };
    const previous = scheduler.getInfo();
    scheduler.updateInfo({
      ...previous,
      ...(checkedAt === undefined ? {} : { lastCheckedAt: checkedAt }),
      latestVersion: downloaded.release.version,
      pendingVersion: downloaded.release.version,
      downloadState: "downloaded",
      updateAvailable: true,
      updateDownloaded: true,
    });
  }

  function fail(message: string): void {
    checkSequence += 1;
    candidateState = {
      kind: "idle",
      generation: candidateState.generation + 1,
    };
    scheduler.updateInfo({
      ...scheduler.getInfo(),
      downloadState: "failed",
      pendingVersion: null,
      updateDownloaded: false,
      updateAvailable: false,
    });
    args.logger.error(message);
  }

  async function runCheck(checkedAt: string): Promise<void> {
    const checkId = ++checkSequence;

    const previousDownloaded =
      candidateState.kind === "downloaded" ? candidateState.candidate : null;

    if (previousDownloaded === null) {
      candidateState = {
        kind: "idle",
        generation: candidateState.generation + 1,
      };
    }

    let stage: "check" | "download" = "check";

    try {
      const result = await args.updater.checkForUpdates();

      if (checkId !== checkSequence || installing !== null) return;

      if (result === null || feed === null) {
        if (previousDownloaded !== null) {
          restoreDownloadedCandidate(previousDownloaded, checkedAt);
        }

        return;
      }

      const candidate = parsePrivateReleaseInfo(
        result.updateInfo,
        feed.url,
        args.currentVersion,
        args.appId,
        args.platform,
      );

      if (!result.isUpdateAvailable || candidate === null) {
        candidateState = {
          kind: "idle",
          generation: candidateState.generation + 1,
        };
        scheduler.updateInfo({
          ...scheduler.getInfo(),
          lastCheckedAt: checkedAt,
          latestVersion: args.currentVersion,
          downloadState: "idle",
          pendingVersion: null,
          updateAvailable: false,
          updateDownloaded: false,
        });

        const feedVersion = String(result.updateInfo.version);
        const key = `${args.currentVersion}->${feedVersion}`;

        if (lastLoggedUpToDateKey !== key) {
          lastLoggedUpToDateKey = key;
          args.logger.info(
            `Desktop update check: up to date (current=${args.currentVersion}, feed=${feedVersion})`,
          );
        }

        return;
      }

      lastLoggedUpToDateKey = null;

      if (
        previousDownloaded !== null &&
        isSameCandidateRelease(previousDownloaded.release, candidate)
      ) {
        restoreDownloadedCandidate(previousDownloaded, checkedAt);

        return;
      }

      candidateState = {
        kind: "selected",
        generation: candidateState.generation + 1,
        candidate,
        fallback: previousDownloaded,
      };
      scheduler.updateInfo({
        ...scheduler.getInfo(),
        lastCheckedAt: checkedAt,
        latestVersion: candidate.version,
        downloadState: "downloading",
        updateAvailable: true,
        updateDownloaded: false,
        pendingVersion: null,
      });
      args.logger.info(
        `Desktop update available (${args.currentVersion} -> ${candidate.version}); downloading`,
      );
      stage = "download";
      await args.updater.downloadUpdate();
    } catch (error) {
      if (checkId !== checkSequence) return;

      if (previousDownloaded !== null) {
        if (installing === null) {
          args.logger.warn(describeUpdateFailure(stage, error, true));
          restoreDownloadedCandidate(previousDownloaded, checkedAt);
        }

        return;
      }

      fail(describeUpdateFailure(stage, error, false));
    }
  }

  args.updater.setAutoInstallOnAppQuit(false);

  if (enabled && feed !== null) {
    args.updater.setLogger({
      error: (message?: unknown) =>
        args.logger.error(
          `Desktop updater reported an error${formatSafeDetail(message)}.`,
        ),
      info: () => {},
      warn: () => args.logger.warn("Desktop updater reported a warning."),
    });
    args.updater.setFeedURL(feed);
    args.updater.setAutoDownload(false);
    args.updater.setForceDevUpdateConfig(args.forceDevUpdateConfig);
    args.updater.onUpdateDownloaded((event) => {
      const current = currentCandidateState();

      if (current.kind !== "selected" || feed === null || installing !== null)
        return;

      try {
        const candidate = parsePrivateReleaseInfo(
          event,
          feed.url,
          args.currentVersion,
          args.appId,
          args.platform,
        );

        if (
          candidate === null ||
          !isSameCandidateRelease(current.candidate, candidate) ||
          !event.downloadedFile
        )
          return;

        candidateState = {
          kind: "downloaded",
          generation: current.generation,
          candidate: { file: event.downloadedFile, release: candidate },
        };
        scheduler.updateInfo({
          ...scheduler.getInfo(),
          latestVersion: candidate.version,
          downloadState: "downloaded",
          pendingVersion: candidate.version,
          updateAvailable: true,
          updateDownloaded: true,
        });
        args.logger.info(`Desktop update ready (${candidate.version})`);
      } catch (error) {
        if (current.fallback !== null) {
          args.logger.warn(describeUpdateFailure("validation", error, true));
          restoreDownloadedCandidate(current.fallback);

          return;
        }

        fail(describeUpdateFailure("validation", error, false));
      }
    });
    args.updater.onError(({ error }) => {
      const current = currentCandidateState();
      const detail = formatSafeDetail(error);

      if (current.kind === "selected" && current.fallback !== null) {
        args.logger.warn(
          `Desktop updater error while checking newer update${detail}; keeping previous verified download.`,
        );
        restoreDownloadedCandidate(current.fallback);

        return;
      }

      fail(`Desktop updater failed${detail}; installation is unavailable.`);
    });
  }

  function getDownloadedCandidate() {
    const current = currentCandidateState();

    if (current.kind !== "downloaded")
      throw new Error("No verified private update is downloaded");

    return current.candidate;
  }

  return {
    ...scheduler,
    start() {
      if (enabled && feed !== null && !started) {
        started = true;
        args.logger.info(
          `Desktop updater started (channel=${feed.channel}, current=${args.currentVersion}, host=${feedHostLabel(feed.url)})`,
        );
      }

      scheduler.start();
    },
    getDownloadedCandidate,
    installUpdate(lifecycle) {
      if (installing !== null) return installing;

      const operation = (async () => {
        const candidate = getDownloadedCandidate();
        await lifecycle.acquireInstallHold();
        await lifecycle.stageNativeUpdate();

        const current = currentCandidateState();

        if (current.kind !== "downloaded" || current.candidate !== candidate)
          throw new Error("Private update candidate was invalidated");
        await lifecycle.finishQuit();
        args.updater.quitAndInstall();
      })();

      installing = operation;
      void operation
        .finally(() => {
          if (installing === operation) installing = null;
        })
        .catch(() => {});

      return operation;
    },
  };
}
