import type { OmnyoDesktopContextMenuRequest } from "./context-menu.js";
import type { WorkflowImportReference } from "./workflow-import.js";
import type { OmnyoDesktopServerChoice } from "./servers.js";
import type { StatusResponse } from "@omnyo/host-daemon-contract";
import { z } from "zod";
import type {
  OmnyoDesktopBrowserApi,
  OmnyoDesktopBrowserViewBounds,
} from "./browser.js";
import type { OmnyoDesktopWindowFindRequest } from "./find.js";
import type {
  OmnyoDesktopToastOverlayEvent,
  OmnyoDesktopToastOverlayState,
} from "./toast-overlay.js";
import type { AppCommandId } from "@omnyo/domain";

export const omnyoDesktopVersionFeedPlatformSchema = z.enum([
  "macos",
  "linux",
  "windows",
]);

export type OmnyoDesktopVersionFeedPlatform = z.infer<
  typeof omnyoDesktopVersionFeedPlatformSchema
>;

const isoUtcDateTimeSchema = z.iso.datetime();

const omnyoDesktopDownloadStateSchema = z.enum([
  "idle",
  "downloading",
  "downloaded",
  "failed",
]);

export const omnyoDesktopInfoSchema = z.object({
  downloadState: omnyoDesktopDownloadStateSchema.optional(),
  lastCheckedAt: isoUtcDateTimeSchema.nullable(),
  latestVersion: z.string().min(1).nullable(),
  pendingVersion: z.string().min(1).nullable(),
  platform: omnyoDesktopVersionFeedPlatformSchema,
  windowVibrancy: z.boolean().optional(),
  serverDaemonLogsAvailable: z.boolean().optional(),
  updateImpact: z.enum(["desktop-only", "server-restart"]).optional(),
  updateAvailable: z.boolean(),
  updateDownloaded: z.boolean(),
  version: z.string().min(1),
});

export type OmnyoDesktopInfo = z.infer<typeof omnyoDesktopInfoSchema>;

export const omnyoDesktopWindowStateSchema = z
  .object({
    isFullScreen: z.boolean(),
    isFocused: z.boolean(),
    systemAccent: z
      .object({
        accent: z.string().regex(/^#[0-9a-f]{6}$/),
        selection: z.string().regex(/^#[0-9a-f]{6}$/),
      })
      .nullable(),
  })
  .strict();

export type OmnyoDesktopWindowState = z.infer<
  typeof omnyoDesktopWindowStateSchema
>;

export const omnyoDesktopThemeSchema = z.enum(["system", "light", "dark"]);

export type OmnyoDesktopTheme = z.infer<typeof omnyoDesktopThemeSchema>;

export const omnyoDesktopWindowVibrancySchema = z
  .object({
    enabled: z.boolean(),
    backgroundColor: z
      .string()
      .regex(/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/iu)
      .optional(),
  })
  .strict();

export type OmnyoDesktopWindowVibrancy = z.infer<
  typeof omnyoDesktopWindowVibrancySchema
>;

export const desktopPaletteTokens = [
  "background",
  "popover",
  "foreground",
  "muted-foreground",
  "border",
  "state-hover",
  "state-active",
  "ring",
  "destructive-text",
  "primary",
  "primary-foreground",
  "success",
] as const;

export const omnyoDesktopWindowPaletteSchema = z.strictObject({
  scheme: z.enum(["light", "dark"]),
  colors: z.record(
    z.enum(desktopPaletteTokens),
    z.string().regex(/^#[0-9a-f]{8}$/),
  ),
});

export type OmnyoDesktopWindowPalette = z.infer<
  typeof omnyoDesktopWindowPaletteSchema
>;

export const omnyoDesktopClipboardContentSchema = z
  .object({
    text: z.string(),
    html: z.string().optional(),
  })
  .strict();

export type OmnyoDesktopClipboardContent = z.infer<
  typeof omnyoDesktopClipboardContentSchema
>;

export const omnyoDesktopNativeFileRequestSchema = z
  .object({
    count: z.number().int().min(0).max(64),
    paths: z
      .array(
        z
          .object({
            index: z.number().int().min(0).max(63),
            path: z.string().min(1).max(8192),
          })
          .strict(),
      )
      .max(64),
  })
  .strict()
  .refine(
    ({ count, paths }) =>
      paths.every((item) => item.index < count) &&
      new Set(paths.map((item) => item.index)).size === paths.length,
  );

export const omnyoDesktopNativeFileClassificationsSchema = z
  .array(
    z.union([
      z
        .object({
          kind: z.literal("directory"),
          path: z.string().min(1).max(8192),
        })
        .strict(),
      z
        .object({
          kind: z.literal("file"),
          path: z.string().min(1).max(8192).optional(),
        })
        .strict(),
      z.null(),
    ]),
  )
  .max(64);

export type OmnyoDesktopNativeFileClassification = z.infer<
  typeof omnyoDesktopNativeFileClassificationsSchema
>[number];

export const omnyoDesktopZoomCommandSchema = z.enum(["in", "out", "reset"]);

export type OmnyoDesktopZoomCommand = z.infer<
  typeof omnyoDesktopZoomCommandSchema
>;

export const OMNYO_DESKTOP_MIN_ZOOM_PERCENT = 50;

export const OMNYO_DESKTOP_MAX_ZOOM_PERCENT = 300;

export const omnyoDesktopInstallUpdateOptionsSchema = z
  .object({
    force: z.boolean().optional(),
  })
  .strict();

export type OmnyoDesktopInstallUpdateOptions = z.infer<
  typeof omnyoDesktopInstallUpdateOptionsSchema
>;

export type OmnyoDesktopInfoChangeHandler = (info: OmnyoDesktopInfo) => void;

export type OmnyoDesktopInfoUnsubscribe = () => void;

export type OmnyoDesktopWindowStateChangeHandler = (
  state: OmnyoDesktopWindowState,
) => void;

export type OmnyoDesktopZoomChangeHandler = (zoomFactor: number) => void;

export type OmnyoDesktopOpenNewTabHandler = () => void;

export type OmnyoDesktopAppCommandHandler = (command: AppCommandId) => void;

export type OmnyoDesktopCloseWindowRequestHandler = () => boolean;

export type OmnyoDesktopOpenThreadHandler = (threadId: string) => void;

export const omnyoDesktopSkillPackImportLinkSchema = z
  .object({
    kind: z.enum(["import", "source"]),
    slug: z
      .string()
      .min(1)
      .max(160)
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u),
    digest: z.string().regex(/^[a-f0-9]{64}$/u),
  })
  .strict();

export type OmnyoDesktopSkillPackImportLink = z.infer<
  typeof omnyoDesktopSkillPackImportLinkSchema
>;

export type OmnyoDesktopOpenSkillPackImportHandler = (
  link: OmnyoDesktopSkillPackImportLink,
) => void;

export const omnyoDesktopLocalDaemonStatusPortSchema = z
  .number()
  .int()
  .min(1)
  .max(65_535);

import type {
  OmnyoDesktopMenuState,
  OmnyoDesktopVersionSummary,
} from "./menu.js";
import type { OmnyoDesktopOnboardingAccountApi } from "./onboarding-account.js";

export interface OmnyoDesktopApi extends OmnyoDesktopInfo {
  showContextMenu?(
    request: OmnyoDesktopContextMenuRequest,
  ): Promise<string | null>;
  setMenuState?(state: OmnyoDesktopMenuState): void;
  setVersionSummary?(summary: OmnyoDesktopVersionSummary): void;
  /**
   * Desktop 1.0.340 and earlier still open Settings in a separate window from
   * the native menu bar. Remove with `SettingsWindowShell` once those builds
   * are retired.
   */
  windowRole?: "app" | "settings";
  /** Legacy Settings window only: hands an app route back to the main window. */
  openApplicationRoute?(path: string): void;
  browser: OmnyoDesktopBrowserApi;
  readOrcaRole?(
    selectionId?: string,
  ): Promise<{ selectionId: string; text: string } | null>;
  takeWorkflowImport?(): Promise<WorkflowImportReference | null>;
  onWorkflowImport?(listener: () => void): () => void;
  getServerChoices?(): Promise<OmnyoDesktopServerChoice[]>;
  onServerChoicesChange?(
    listener: (choices: OmnyoDesktopServerChoice[]) => void,
  ): () => void;
  selectServer?(id: string): void;
  checkForUpdates(): Promise<OmnyoDesktopInfo>;
  getInfo(): Promise<OmnyoDesktopInfo>;
  focusWindow?(): void;
  getWindowState?(): Promise<OmnyoDesktopWindowState>;
  installUpdate(options?: OmnyoDesktopInstallUpdateOptions): Promise<void>;
  onChange(
    listener: OmnyoDesktopInfoChangeHandler,
  ): OmnyoDesktopInfoUnsubscribe;
  onWindowStateChange?(
    listener: OmnyoDesktopWindowStateChangeHandler,
  ): OmnyoDesktopInfoUnsubscribe;
  onZoomChange?(
    listener: OmnyoDesktopZoomChangeHandler,
  ): OmnyoDesktopInfoUnsubscribe;
  zoom?(command: OmnyoDesktopZoomCommand): void;
  onOpenNewTab?(
    listener: OmnyoDesktopOpenNewTabHandler,
  ): OmnyoDesktopInfoUnsubscribe;
  onAppCommand?(
    listener: OmnyoDesktopAppCommandHandler,
  ): OmnyoDesktopInfoUnsubscribe;
  onShortcutHintInterrupted?(listener: () => void): OmnyoDesktopInfoUnsubscribe;
  onCloseWindowRequest?(
    listener: OmnyoDesktopCloseWindowRequestHandler,
  ): OmnyoDesktopInfoUnsubscribe;
  onOpenThread?(
    listener: OmnyoDesktopOpenThreadHandler,
  ): OmnyoDesktopInfoUnsubscribe;
  onOpenSkillPackImport?(
    listener: OmnyoDesktopOpenSkillPackImportHandler,
  ): OmnyoDesktopInfoUnsubscribe;
  openWindowFind?(request: OmnyoDesktopWindowFindRequest): void;
  onWindowFindBoundsChange?(
    listener: (bounds: OmnyoDesktopBrowserViewBounds | null) => void,
  ): OmnyoDesktopInfoUnsubscribe;
  setWindowFindOccluded?(occluded: boolean): void;
  supportsMeasuredToasts?: boolean;
  setToastOverlay?(state: OmnyoDesktopToastOverlayState | null): void;
  onToastOverlayEvent?(
    listener: (event: OmnyoDesktopToastOverlayEvent) => void,
  ): OmnyoDesktopInfoUnsubscribe;
  openDataDirectory?(): Promise<void>;
  openExternalUrl(url: string): void;
  openServerDaemonLogs?(): Promise<void>;
  reloadWindow?(): void;
  setSplitNavigationEnabled?(
    enabled: boolean,
    directionalCommands?: readonly AppCommandId[],
  ): void;
  setAttention?(active: boolean): void;
  setTheme(theme: OmnyoDesktopTheme): void;
  setWindowPalette?(palette: OmnyoDesktopWindowPalette): void;
  setWindowVibrancy?(options: OmnyoDesktopWindowVibrancy): void;
  writeClipboard?(content: OmnyoDesktopClipboardContent): Promise<void>;
  uploadManagedFile?(
    file: File,
    target: {
      id: string;
      threadId: string;
      hostId: string;
      projectId: string;
      displayName: string;
    },
    onProgress: (message: string) => void,
  ): Promise<{
    type: "localFile";
    path: string;
    name: string;
    sizeBytes: number;
    sourceProjectId: string;
  }>;
  cancelManagedFile?(id: string): Promise<void>;
  hasNativePaths?(files: readonly File[]): boolean;
  resolveNativeFiles?(
    files: readonly File[],
  ): Promise<readonly OmnyoDesktopNativeFileClassification[]>;
  getLocalDaemonStatus?(port: number): Promise<StatusResponse | null>;
  onboardingAccount?: OmnyoDesktopOnboardingAccountApi;
}
