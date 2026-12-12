import type { AppInstallKind } from "@omnyo/config/app-install";
import type { AppUpdateMode } from "@omnyo/config/app-update";
import type { SystemVersionResponse } from "@omnyo/server-contract";
import type { ServerRuntimeConfig } from "../../types.js";

export interface AppVersionService {
  getSystemVersion(
    args?: AppVersionGetSystemVersionArgs,
  ): Promise<SystemVersionResponse>;
}

interface AppVersionGetSystemVersionArgs {
  forceRefresh?: boolean;
}

interface CreateAppVersionServiceArgs {
  installKind: AppInstallKind | null;
  sourceCommit: string | null;
  updateMode?: AppUpdateMode | null;
  config: Pick<ServerRuntimeConfig, "appVersion" | "isDevelopment">;
}

export function createAppVersionService(
  args: CreateAppVersionServiceArgs,
): AppVersionService {
  const isPublicRelease =
    args.updateMode === "public" ||
    (args.updateMode !== "private" &&
      args.installKind === "desktop" &&
      !args.config.appVersion.includes("+private"));

  return {
    async getSystemVersion(): Promise<SystemVersionResponse> {
      return {
        currentCommit: args.installKind === "source" ? args.sourceCommit : null,
        installKind: args.installKind,
        currentVersion: args.config.appVersion,
        latestVersion: null,
        source: isPublicRelease ? "public" : "private",
        updateAvailable: false,
        isDevelopment: args.config.isDevelopment,
        upgradeCommand: isPublicRelease
          ? "Update from Settings -> Updates or run omnyo updates app apply"
          : "Use the verified private release installer",
      };
    },
  };
}
