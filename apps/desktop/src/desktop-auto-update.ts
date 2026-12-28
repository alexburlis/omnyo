import { isDeepStrictEqual } from "node:util";
import { verifyExpectedFileDigest } from "./private-update-archive-common.js";
import type { PrivateUpdateArtifact } from "./private-update-install.js";
import { assertPublicBetaUpdatePolicy } from "./public-beta-update.js";
import type {
  AppUpdater,
  UpdateCheckResult,
  UpdateDownloadedEvent,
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

export type DesktopAutoUpdateDownloadedHandler = (
  event: UpdateDownloadedEvent,
) => Promise<void>;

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
  onUpdateDownloaded(handler: DesktopAutoUpdateDownloadedHandler): void;
  setAutoDownload(enabled: boolean): void;
  setAutoInstallOnAppQuit(enabled: boolean): void;
  setFeedURL(config: DesktopAutoUpdateFeedConfig): void;
  setForceDevUpdateConfig(enabled: boolean): void;
  setLogger(logger: DesktopAutoUpdateLogger): void;
}

interface DownloadedUpdate {
  file: string;
  release: PrivateReleaseInfo;
}

interface PreparedUpdate extends DownloadedUpdate {
  artifact: PrivateUpdateArtifact;
}

interface CreateDesktopAutoUpdateServiceArgs {
  checkTimeoutMs?: number;
  inspectArtifact(candidate: DownloadedUpdate): Promise<PrivateUpdateArtifact>;
  currentVersion: string;
  enabled: boolean;
  feedConfig?: DesktopAutoUpdateFeedConfig | null;
  appId?: string;
  forceDevUpdateConfig: boolean;
  isInstalling?: () => boolean;
  logger: DesktopAutoUpdateLogger;
  now?: () => number;
  platform: OmnyoDesktopInfo["platform"];
  updater: DesktopAutoUpdaterAdapter;
}

interface ShouldEnableDesktopAutoUpdateArgs {
  env: NodeJS.ProcessEnv;
  isPackaged: boolean;
  platform?: OmnyoDesktopInfo["platform"];
}

export interface DesktopAutoUpdateService extends DesktopUpdateService {
  getDownloadedCandidate(): PreparedUpdate;
  getInstallCandidate(): Promise<PreparedUpdate>;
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
  if (args.env.OMNYO_DESKTOP_AUTO_UPDATE === "1") return true;

  if (!args.isPackaged) return false;

  if (args.platform === "linux") {
    return (
      typeof args.env.APPIMAGE === "string" && args.env.APPIMAGE.length > 0
    );
  }

  return true;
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
    onUpdateDownloaded(handler) {
      updater.on("update-downloaded", (event) => {
        void handler(event);
      });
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
        value.message.startsWith("Public desktop update policy differs") ||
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

const DEFAULT_CHECK_TIMEOUT_MS = 15_000;

class UpdateCheckTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`Desktop update check timed out after ${timeoutMs}ms`);
    this.name = "UpdateCheckTimeoutError";
  }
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
    (args.platform === "macos" ||
      args.platform === "windows" ||
      args.platform === "linux");

  type AutoUpdateCandidateState =
    | { kind: "idle" }
    | {
        kind: "selected";
        candidate: PrivateReleaseInfo;
        fallback: PreparedUpdate | null;
      }
    | { kind: "preparing"; fallback: PreparedUpdate | null }
    | { kind: "downloaded"; candidate: PreparedUpdate };

  let candidateState: AutoUpdateCandidateState = {
    kind: "idle",
  };

  let checkSequence = 0;
  const isInstalling = () => args.isInstalling?.() ?? false;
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
    shouldSkipCheck: () =>
      isInstalling() || candidateState.kind === "preparing",
  });

  function publishPreparedUpdate(
    downloaded: PreparedUpdate,
    checkedAt?: string,
  ): void {
    candidateState = {
      kind: "downloaded",
      candidate: downloaded,
    };
    const previous = scheduler.getInfo();

    const next = {
      ...previous,
      ...(checkedAt === undefined ? {} : { lastCheckedAt: checkedAt }),
      latestVersion: downloaded.release.version,
      pendingVersion: downloaded.release.version,
      downloadState: "downloaded" as const,
      updateAvailable: true,
      updateDownloaded: true,
    };

    if (
      previous.lastCheckedAt === next.lastCheckedAt &&
      previous.latestVersion === next.latestVersion &&
      previous.pendingVersion === next.pendingVersion &&
      previous.downloadState === next.downloadState &&
      previous.updateAvailable === next.updateAvailable &&
      previous.updateDownloaded === next.updateDownloaded
    ) {
      return;
    }

    scheduler.updateInfo(next);
  }

  function fail(message: string): void {
    checkSequence += 1;
    candidateState = {
      kind: "idle",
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
      };
    }

    let stage: "check" | "download" = "check";

    const checkTimeoutMs = args.checkTimeoutMs ?? DEFAULT_CHECK_TIMEOUT_MS;

    try {
      let timeoutHandle: ReturnType<typeof setTimeout> | null = null;

      const result = await Promise.race([
        args.updater.checkForUpdates(),
        new Promise<never>((_resolve, reject) => {
          timeoutHandle = setTimeout(() => {
            reject(new UpdateCheckTimeoutError(checkTimeoutMs));
          }, checkTimeoutMs);
        }),
      ]).finally(() => {
        if (timeoutHandle !== null) clearTimeout(timeoutHandle);
      });

      if (checkId !== checkSequence || isInstalling()) return;

      if (result === null || feed === null) {
        if (previousDownloaded !== null) {
          publishPreparedUpdate(previousDownloaded, checkedAt);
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
        publishPreparedUpdate(previousDownloaded, checkedAt);

        return;
      }

      candidateState = {
        kind: "selected",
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

      if (error instanceof UpdateCheckTimeoutError) {
        if (!isInstalling()) {
          args.logger.warn(error.message);

          if (previousDownloaded !== null) {
            publishPreparedUpdate(previousDownloaded, checkedAt);
          }
        }

        return;
      }

      const state = currentCandidateState();

      if (
        previousDownloaded !== null &&
        (stage === "check" || state.kind === "selected")
      ) {
        if (!isInstalling()) {
          args.logger.warn(describeUpdateFailure(stage, error, true));
          publishPreparedUpdate(previousDownloaded, checkedAt);
        }

        return;
      }

      if (isInstalling()) return;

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
    args.updater.onUpdateDownloaded(async (event) => {
      const current = currentCandidateState();

      if (current.kind !== "selected" || feed === null || isInstalling())
        return;

      const preparing: AutoUpdateCandidateState = {
        kind: "preparing",
        fallback: current.fallback,
      };

      try {
        const release = parsePrivateReleaseInfo(
          event,
          feed.url,
          args.currentVersion,
          args.appId,
          args.platform,
        );

        if (
          release === null ||
          !isSameCandidateRelease(current.candidate, release) ||
          !event.downloadedFile
        )
          return;

        candidateState = preparing;
        const download = { file: event.downloadedFile, release };
        const artifact = await args.inspectArtifact(download);

        if (currentCandidateState() !== preparing) return;

        publishPreparedUpdate({ ...download, artifact });
        args.logger.info(`Desktop update ready (${release.version})`);
      } catch (error) {
        const state = currentCandidateState();

        if (state !== current && state !== preparing) return;

        const fallback =
          state.kind === "preparing" ? state.fallback : current.fallback;

        if (fallback !== null && !isInstalling()) {
          args.logger.warn(describeUpdateFailure("validation", error, true));
          publishPreparedUpdate(fallback);

          return;
        }

        fail(describeUpdateFailure("validation", error, false));
      }
    });
    args.updater.onError(({ error }) => {
      const current = currentCandidateState();
      const detail = formatSafeDetail(error);

      if (isInstalling()) {
        args.logger.warn(
          `Desktop updater error ignored while installation is active${detail}.`,
        );

        return;
      }

      if (
        (current.kind === "selected" || current.kind === "preparing") &&
        current.fallback !== null
      ) {
        args.logger.warn(
          `Desktop updater error while checking newer update${detail}; keeping previous verified download.`,
        );
        publishPreparedUpdate(current.fallback);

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

  async function getInstallCandidate() {
    const prepared = getDownloadedCandidate();

    try {
      await verifyExpectedFileDigest(prepared.file, prepared.release.files[0]);
    } catch (error) {
      const state = currentCandidateState();

      if (state.kind === "downloaded" && state.candidate === prepared)
        fail(describeUpdateFailure("validation", error, false));
      throw new Error(
        "The downloaded update changed. Check for updates again.",
      );
    }

    if (getDownloadedCandidate() !== prepared)
      throw new Error("Desktop update changed before installation");

    return prepared;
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
    getInstallCandidate,
  };
}
