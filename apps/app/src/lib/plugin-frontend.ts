import { isPluginRuntimeLive } from "@/lib/plugin-runtime-status";
import { shellRefreshAuth } from "./native-shell/native-shell";
import {
  PluginPortalRetentionContext,
  pluginPortalVisibility,
} from "@omnyo/shared-ui/lib/portal-scope";
import {
  createPluginPortal,
  scopePluginPortalComponents,
} from "./plugin-portal-retention";
import { preload } from "react-dom";
import {
  boundedFrontendRead,
  identifyPluginError,
} from "./plugin-request-error";
import * as nativePresentation from "@omnyo/shared-ui/native-presentation-context";
import * as nativeContextMenu from "@omnyo/shared-ui/native-context-menu";
import * as questionFormHost from "@omnyo/shared-ui/question-form-host";
import * as voiceInputTextarea from "@omnyo/shared-ui/voice-input-textarea";
import * as react from "react";
import reactDomDefault, * as reactDom from "react-dom";
import * as reactDomClient from "react-dom/client";
import * as jsxRuntime from "react/jsx-runtime";
import * as jsxDevRuntime from "react/jsx-dev-runtime";
import * as radixAlertDialog from "@radix-ui/react-alert-dialog";
import * as radixContextMenu from "@radix-ui/react-context-menu";
import * as radixDialog from "@radix-ui/react-dialog";
import * as radixDropdownMenu from "@radix-ui/react-dropdown-menu";
import * as radixHoverCard from "@radix-ui/react-hover-card";
import * as radixMenubar from "@radix-ui/react-menubar";
import * as radixNavigationMenu from "@radix-ui/react-navigation-menu";
import * as radixPopover from "@radix-ui/react-popover";
import * as radixSelect from "@radix-ui/react-select";
import * as radixTooltip from "@radix-ui/react-tooltip";
import * as sonner from "sonner";
import { requestToaster } from "@/components/ui/app-toast-runtime";
import * as vaul from "vaul";
import * as pierreDiffs from "@pierre/diffs";
import * as clsx from "clsx";
import * as tailwindMerge from "tailwind-merge";
import * as classVarianceAuthority from "class-variance-authority";
import * as sharedUiIcon from "@omnyo/shared-ui/icon";
import * as zod from "zod";
import { createDebouncedCallbackScheduler } from "@omnyo/domain";
import { OmnyoHttpError } from "@omnyo/sdk/browser";
import { isCancelledError, type QueryClient } from "@tanstack/react-query";
import { getDefaultStore } from "jotai";
import type {
  InstalledPlugin,
  PluginDeferredSurface,
  ThreadWithIncludesResponse,
} from "@omnyo/server-contract";
import { matchPath } from "react-router-dom";
import {
  pluginListQueryKey,
  threadPluginBootstrapQueryKey,
} from "@/hooks/queries/query-keys";
import { markEnabledPluginListStale } from "@/hooks/cache-owners/plugin-cache-owner";
import {
  fetchInstalledPlugins,
  pluginListQueryOptions,
} from "@/hooks/queries/plugin-settings-queries";
import { createRecordingToast } from "@/lib/notifications/plugin-toast-recording";
import { appQueryClient } from "./app-query-client";
import {
  isForegroundThreadOpenBusy,
  whenForegroundThreadIdle,
} from "./foreground-thread-priority";
import {
  beginPluginFrontendDiscoveryPass,
  clearPluginFrontendDiscoveryOnAuthError,
  finishPluginFrontendDiscoveryPass,
  getPluginFrontendDiscoverySnapshot,
  handlePluginFrontendBootError,
  isPluginFrontendDiscovering,
  markPluginFrontendBootStarted,
  markPluginFrontendsSettled,
  PLUGIN_STARTUP_READ_DEADLINE_MS,
  readPluginStartup,
  setPluginFrontendErrors,
  setPluginFrontendActiveIds,
  setPluginFrontendReconcilePending,
  setServerPluginsStarting,
  settlePluginFrontendDiscoveryPlugin,
} from "./plugin-frontend-boot-state";
import {
  AUTOMATIC_REPLACEMENT_PROVIDER,
  BUNDLED_THREAD_LIST_PLUGIN_ID,
  BUNDLED_THREAD_LIST_PROVIDER,
  normalizeThreadListPreference,
  replacementProviderKey,
} from "./plugin-replacement-preference";
import type {
  PluginContentScriptDisposer,
  PluginContentScriptRegistration,
  PluginSdkApp,
} from "@omnyo/plugin-sdk";
import {
  normalizePluginThreadRowStatus,
  normalizePluginThreadRowSubtitle,
} from "@omnyo/plugin-sdk/internal/composer-customization-validation";
import { resetCrashedPluginSlots } from "@/components/plugin/PluginSlotMount";
import { runWithPluginDomIsolationAsync } from "./foreign-dom-mutation-guard";
import { applyPluginCss, retainPluginCss } from "./plugin-css";
import {
  collectPluginAppRegistrations,
  isPluginAppDefinition,
} from "./plugin-app-definition";
import { setPluginAssetIcons } from "@omnyo/shared-ui/icon-registry";
import { setPluginLogoUrls, type PluginLogoUrls } from "./plugin-logos";
import { createGatedPierreDiffsReact } from "./plugin-pierre-diffs-react";
import {
  getPluginPanelRoutePluginId,
  PROJECTLESS_THREAD_DETAIL_ROUTE_PATH,
  THREAD_DETAIL_ROUTE_PATH,
} from "./route-paths";
import { pluginSdkAppImplementation } from "./plugin-sdk-app-impl";
import {
  beginPluginSlotBatch,
  flushPluginSlotChanges,
  getPluginSlotSnapshot,
  removePluginSlotRegistrations,
  setPluginSlotRegistrations,
  type PluginRegistrationSet,
  type PluginThreadListSlot,
} from "./plugin-slots";
import { readEffectiveUiPreferenceValue } from "./ui-preferences/ui-preferences-sync";
import {
  clearPluginThreadRowStatuses,
  clearPluginThreadRowStatusesByOwner,
  setPluginThreadRowStatus,
} from "./plugin-thread-row-status";
import {
  clearPluginThreadRowSubtitles,
  clearPluginThreadRowSubtitlesByOwner,
  setPluginThreadRowSubtitle,
} from "./plugin-thread-row-subtitle";

type PluginFrontendBundle = NonNullable<InstalledPlugin["app"]["bundle"]>;

export interface PluginFrontendCandidate {
  pluginId: string;
  bundle: PluginFrontendBundle;
}

export interface PluginFrontendStartingEntry {
  pluginId: string;
  starting: true;
}

export type PluginFrontendInventoryEntry =
  | PluginFrontendCandidate
  | PluginFrontendStartingEntry;

function isLoadableCandidate(
  entry: PluginFrontendInventoryEntry,
): entry is PluginFrontendCandidate {
  return "bundle" in entry;
}

type PluginFrontendRecord =
  | {
      pluginId: string;
      status: "loaded";
      module: Record<string, unknown>;
    }
  | {
      pluginId: string;
      status: "failed";
      error: string;
      cause?: Error;
      code?: "timeout";
    }
  | {
      pluginId: string;
      status: "needs-update";
      sdkMajor: number;
      sdkVersion: string;
    };

interface PluginFrontendFailure {
  phase: "load" | "setup" | "mount" | "dispose";
  code?: "timeout";
  message: string;
  scriptId: string | null;
}

interface PluginFrontendActiveGenerationDiagnostic {
  generation: number;
  hash: string;
  contentScriptIds: readonly string[];
}

export type PluginFrontendDiagnostic =
  | {
      pluginId: string;
      status: "active";
      active: PluginFrontendActiveGenerationDiagnostic;
      lastFailure: PluginFrontendFailure | null;
    }
  | {
      pluginId: string;
      status: "failed";
      active: PluginFrontendActiveGenerationDiagnostic | null;
      lastFailure: PluginFrontendFailure;
    }
  | {
      pluginId: string;
      status: "needs-update";
      active: PluginFrontendActiveGenerationDiagnostic | null;
      sdkMajor: number;
      sdkVersion: string;
      lastFailure: null;
    };

interface PluginFrontendLoaderDeps {
  releaseLane?: () => void;
  importModule: (url: string) => Promise<unknown>;
  retryUrl?: () => string | undefined;
  warn: (message: string) => void;
}

function isImportTimeout(error: unknown): boolean {
  return error instanceof Error && Reflect.get(error, "code") === "timeout";
}

export async function loadOneBundle(
  { pluginId, bundle }: PluginFrontendCandidate,
  deps: PluginFrontendLoaderDeps,
): Promise<PluginFrontendRecord> {
  if (!bundle.compatible) {
    deps.warn(
      `[plugin:${pluginId}] frontend bundle was built against plugin SDK ${bundle.sdkVersion} (incompatible major) — skipping until the plugin is updated`,
    );

    return {
      pluginId,
      status: "needs-update",
      sdkMajor: bundle.sdkMajor,
      sdkVersion: bundle.sdkVersion,
    };
  }

  const read = (request: Promise<unknown>) =>
    boundedFrontendRead(
      request,
      "Frontend bundle import",
      PLUGIN_STARTUP_READ_DEADLINE_MS,
    );

  try {
    const first = deps.importModule(bundle.jsUrl);
    let mod: unknown;

    try {
      mod = await read(first);
    } catch (error) {
      const timedOut = isImportTimeout(error);

      if (!(error instanceof TypeError) && !timedOut) throw error;

      if (timedOut) deps.releaseLane?.();
      const retryUrl = deps.retryUrl?.();

      if (!retryUrl) throw error;

      deps.warn(
        `[plugin:${pluginId}] frontend import failed; retrying once: ${errorMessage(error)}`,
      );
      const retry = deps.importModule(retryUrl);
      mod = await read(
        Promise.any([first, retry]).catch((failure: AggregateError) => {
          throw failure.errors[1];
        }),
      );
    }

    if (typeof mod !== "object" || mod === null) {
      throw new Error("bundle did not evaluate to a module namespace");
    }

    return {
      pluginId,
      status: "loaded",
      module: mod as Record<string, unknown>,
    };
  } catch (error) {
    const message = errorMessage(error);

    const ErrorType = error instanceof TypeError ? TypeError : Error;

    const cause = new ErrorType(message, {
      cause: error instanceof Error ? error.cause : undefined,
    });

    if (error instanceof Error) {
      const { name, stack } = error;

      if (name !== cause.name) cause.name = name;

      if (stack && stack !== `${name}: ${message}`) cause.stack = stack;
    }

    deps.warn(
      `[plugin:${pluginId}] frontend bundle failed to load: ${message}`,
    );

    return {
      pluginId,
      status: "failed",
      error: message,
      cause,
      ...(isImportTimeout(error) ? { code: "timeout" as const } : {}),
    };
  }
}

interface OmnyoPluginRuntime {
  react: unknown;
  reactDom: unknown;
  pluginPortalRetentionContext?: typeof PluginPortalRetentionContext;
  pluginPortalVisibility?: typeof pluginPortalVisibility;
  reactDomClient: unknown;
  jsxRuntime: unknown;
  jsxDevRuntime: unknown;
  pluginSdkApp: PluginSdkApp;
  radixAlertDialog: unknown;
  radixContextMenu: unknown;
  radixDialog: unknown;
  radixDropdownMenu: unknown;
  radixHoverCard: unknown;
  radixMenubar: unknown;
  radixNavigationMenu: unknown;
  radixPopover: unknown;
  radixSelect: unknown;
  radixTooltip: unknown;
  sonner: unknown;
  vaul: unknown;
  pierreDiffs: unknown;
  pierreDiffsReact: unknown;
  clsx: unknown;
  tailwindMerge: unknown;
  classVarianceAuthority: unknown;
  sharedUiIcon: unknown;
  nativePresentation: typeof nativePresentation;
  nativeContextMenu: typeof nativeContextMenu;
  questionFormHost: typeof questionFormHost;
  voiceInputTextarea: typeof voiceInputTextarea;
  zod: unknown;
}

type RuntimeHost = typeof globalThis & {
  __omnyoPluginRuntime?: OmnyoPluginRuntime;
};

export function installPluginRuntime(): void {
  const host = globalThis as RuntimeHost;

  if (host.__omnyoPluginRuntime !== undefined) return;
  host.__omnyoPluginRuntime = {
    react,
    reactDom: {
      ...reactDom,
      default: { ...reactDomDefault, createPortal: createPluginPortal },
      createPortal: createPluginPortal,
    },
    pluginPortalRetentionContext: PluginPortalRetentionContext,
    pluginPortalVisibility,
    reactDomClient,
    jsxRuntime,
    jsxDevRuntime,
    pluginSdkApp: pluginSdkAppImplementation,
    radixAlertDialog: scopePluginPortalComponents(radixAlertDialog),
    radixContextMenu: scopePluginPortalComponents(radixContextMenu),
    radixDialog: scopePluginPortalComponents(radixDialog),
    radixDropdownMenu: scopePluginPortalComponents(radixDropdownMenu),
    radixHoverCard: scopePluginPortalComponents(radixHoverCard),
    radixMenubar: scopePluginPortalComponents(radixMenubar),
    radixNavigationMenu: scopePluginPortalComponents(radixNavigationMenu),
    radixPopover: scopePluginPortalComponents(radixPopover),
    radixSelect: scopePluginPortalComponents(radixSelect),
    radixTooltip: scopePluginPortalComponents(radixTooltip),
    sonner: { ...sonner, toast: createRecordingToast(sonner.toast) },
    vaul: {
      ...scopePluginPortalComponents(vaul),
      Drawer: scopePluginPortalComponents(vaul.Drawer),
    },
    pierreDiffs,
    pierreDiffsReact: createGatedPierreDiffsReact(),
    clsx,
    tailwindMerge,
    classVarianceAuthority,
    sharedUiIcon,
    nativePresentation,
    nativeContextMenu,
    questionFormHost,
    voiceInputTextarea,
    zod,
  };
}

const PLUGIN_INVENTORY_DEADLINE_MS = 10_000;

type ResumedInventory =
  | "independent"
  | { request: Promise<InstalledPlugin[]>; requestedAuthRefresh: boolean };

function sharedInventoryFetching(): boolean {
  return (
    appQueryClient.getQueryState(pluginListQueryKey(true))?.fetchStatus ===
    "fetching"
  );
}

function isInventoryAuthError(error: unknown): error is OmnyoHttpError {
  return (
    error instanceof OmnyoHttpError &&
    (error.status === 401 || error.status === 403)
  );
}

async function fetchEnabledPluginList(
  queryClient: QueryClient,
  resumed?: ResumedInventory,
) {
  let requestedAuthRefresh = false;

  for (;;) {
    try {
      if (resumed && resumed !== "independent") {
        const { request } = resumed;
        requestedAuthRefresh = resumed.requestedAuthRefresh;
        resumed = undefined;

        return await request;
      }

      const request =
        resumed === "independent"
          ? fetchInstalledPlugins(fetch, undefined, undefined, {
              bypassBootRead: true,
            })
          : queryClient.fetchQuery(pluginListQueryOptions({ enabled: true }));

      if (resumed !== "independent" && isPluginFrontendDiscovering()) {
        const resume = () => {
          if (state.tornDown || bootPromise !== null) return;
          void startPluginFrontends({ request, requestedAuthRefresh });
        };

        return await readPluginStartup(
          request,
          "Plugin inventory",
          PLUGIN_STARTUP_READ_DEADLINE_MS,
          resume,
          (cause) => {
            if (state.tornDown || bootPromise !== null) return true;

            if (!isInventoryAuthError(cause) && !isCancelledError(cause))
              return false;
            resume();

            return true;
          },
        );
      }

      return await boundedFrontendRead(
        request,
        "Plugin inventory",
        PLUGIN_INVENTORY_DEADLINE_MS,
      );
    } catch (error) {
      if (isCancelledError(error)) continue;

      if (
        !requestedAuthRefresh &&
        error instanceof OmnyoHttpError &&
        error.status === 401
      ) {
        requestedAuthRefresh = true;

        if (await shellRefreshAuth()) continue;
      }

      throw error;
    }
  }
}

export async function fetchFrontendCandidates(
  queryClient: QueryClient = appQueryClient,
  options?: { clearStartingWhenEmpty?: boolean; resumed?: ResumedInventory },
): Promise<PluginFrontendInventoryEntry[]> {
  let plugins;

  try {
    plugins = await fetchEnabledPluginList(queryClient, options?.resumed);
  } catch (error) {
    if (isInventoryAuthError(error)) {
      clearPluginFrontendDiscoveryOnAuthError();
      setPluginLogoUrls(new Map());
      setPluginAssetIcons(new Map());

      return [];
    }

    // INVARIANT: A transient read failure cannot settle a pending startup.
    if (getPluginFrontendDiscoverySnapshot().startingPluginIds.size === 0)
      setServerPluginsStarting(false);

    throw error;
  }

  const hasStartingPlugins = plugins.some(
    (plugin) => plugin.enabled && plugin.status === "starting",
  );

  if (hasStartingPlugins) {
    setServerPluginsStarting(true);
  } else if (options?.clearStartingWhenEmpty ?? true) {
    setServerPluginsStarting(false);
  }

  const candidates: PluginFrontendInventoryEntry[] = [];
  const logoUrls = new Map<string, PluginLogoUrls>();
  const assetIcons = new Map<string, string>();

  for (const plugin of plugins) {
    for (const [name, url] of Object.entries(plugin.icons)) {
      assetIcons.set(`${plugin.id}/${name}`, url);
    }

    logoUrls.set(plugin.id, {
      displayName: plugin.name,
      icon: plugin.icon,
      compactIconUrl: plugin.iconUrl,
      logoUrl: plugin.logoUrl,
      logoDarkUrl: plugin.logoDarkUrl,
      icons: new Map(Object.entries(plugin.icons)),
    });

    if (plugin.enabled && plugin.status === "starting") {
      candidates.push({ pluginId: plugin.id, starting: true });
      continue;
    }

    if (!isPluginRuntimeLive(plugin.status)) continue;

    const bundle = plugin.app.bundle;

    if (bundle === null) continue;
    candidates.push({ pluginId: plugin.id, bundle });
  }

  setPluginLogoUrls(logoUrls);
  setPluginAssetIcons(assetIcons);

  return candidates;
}

export { applyPluginCss } from "./plugin-css";

const PLUGIN_FRONTEND_LOAD_CONCURRENCY = 3;

export interface OrderPluginFrontendCandidatesOptions {
  inFlight?: readonly PluginFrontendCandidate[];
  threadListProviderPreference?: string;
  registeredThreadListSlots?: readonly PluginThreadListSlot[];
}

interface ThreadListScheduleTarget {
  primaryThreadListId: string | null;
  prefixBoundId: string | null;
}

function pinnedPluginIdFromPreference(preference: string): string | null {
  if (preference === AUTOMATIC_REPLACEMENT_PROVIDER) return null;
  const slashIndex = preference.indexOf("/");

  return slashIndex === -1 ? preference : preference.slice(0, slashIndex);
}

export function resolveThreadListScheduleTarget(args: {
  activePool: readonly PluginFrontendCandidate[];
  threadListProviderPreference?: string;
  registeredThreadListSlots?: readonly PluginThreadListSlot[];
}): ThreadListScheduleTarget {
  const preference = normalizeThreadListPreference(
    args.threadListProviderPreference,
  );

  const committedSlots = args.registeredThreadListSlots ?? [];

  if (preference !== AUTOMATIC_REPLACEMENT_PROVIDER) {
    if (
      committedSlots.some((slot) => replacementProviderKey(slot) === preference)
    ) {
      return { primaryThreadListId: null, prefixBoundId: null };
    }

    const pinnedPluginId = pinnedPluginIdFromPreference(preference);

    const hasActivePinned =
      pinnedPluginId !== null &&
      args.activePool.some(
        (candidate) =>
          candidate.bundle.compatible && candidate.pluginId === pinnedPluginId,
      );

    return {
      primaryThreadListId: hasActivePinned ? pinnedPluginId : null,
      prefixBoundId: null,
    };
  }

  const committedNonBundled =
    committedSlots.find(
      (slot) => replacementProviderKey(slot) !== BUNDLED_THREAD_LIST_PROVIDER,
    )?.pluginId ?? null;

  const hintedNonBundled = args.activePool
    .filter(
      (candidate) =>
        candidate.bundle.compatible &&
        candidate.pluginId !== BUNDLED_THREAD_LIST_PLUGIN_ID &&
        candidate.bundle.startupHints?.includes("thread-list") === true,
    )
    .map((candidate) => candidate.pluginId)
    .sort();

  const bestHinted = hintedNonBundled[0] ?? null;

  if (
    bestHinted !== null &&
    (committedNonBundled === null || bestHinted < committedNonBundled)
  ) {
    return {
      primaryThreadListId: bestHinted,
      prefixBoundId: bestHinted,
    };
  }

  if (committedNonBundled !== null) {
    return {
      primaryThreadListId: null,
      prefixBoundId: committedNonBundled,
    };
  }

  const bundledCommitted = committedSlots.some(
    (slot) => replacementProviderKey(slot) === BUNDLED_THREAD_LIST_PROVIDER,
  );

  if (bundledCommitted) {
    return { primaryThreadListId: null, prefixBoundId: null };
  }

  const hasBundledCandidate = args.activePool.some(
    (candidate) =>
      candidate.bundle.compatible &&
      candidate.pluginId === BUNDLED_THREAD_LIST_PLUGIN_ID,
  );

  return {
    primaryThreadListId: hasBundledCandidate
      ? BUNDLED_THREAD_LIST_PLUGIN_ID
      : null,
    prefixBoundId: null,
  };
}

function candidatePriorityTier(
  candidate: PluginFrontendCandidate,
  routePluginId: string | null,
  target: ThreadListScheduleTarget,
  threadBootstrapPluginIds: readonly string[],
): number {
  const { pluginId } = candidate;

  if (pluginId === routePluginId) return 0;

  if (pluginId === target.primaryThreadListId) return 1;

  if (
    target.prefixBoundId !== null &&
    pluginId < target.prefixBoundId &&
    candidate.bundle.compatible
  ) {
    return 2;
  }

  if (threadBootstrapPluginIds.includes(pluginId)) return 3;

  if (
    pluginId !== BUNDLED_THREAD_LIST_PLUGIN_ID &&
    candidate.bundle.startupHints?.includes("sidebar-items") === true
  ) {
    return 4;
  }

  return 5;
}

export function orderPluginFrontendCandidates(
  candidates: readonly PluginFrontendCandidate[],
  routePluginId: string | null,
  threadBootstrapPluginIds: readonly string[] = [],
  options: OrderPluginFrontendCandidatesOptions = {},
): PluginFrontendCandidate[] {
  const activePool = [...candidates, ...(options.inFlight ?? [])];

  const target = resolveThreadListScheduleTarget({
    activePool,
    threadListProviderPreference: options.threadListProviderPreference,
    registeredThreadListSlots: options.registeredThreadListSlots,
  });

  return [...candidates].sort((left, right) => {
    const tierDiff =
      candidatePriorityTier(
        left,
        routePluginId,
        target,
        threadBootstrapPluginIds,
      ) -
      candidatePriorityTier(
        right,
        routePluginId,
        target,
        threadBootstrapPluginIds,
      );

    if (tierDiff !== 0) return tierDiff;

    return left.bundle.jsBytes - right.bundle.jsBytes;
  });
}

async function runWithConcurrencyLimit<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T, releaseLane: () => void) => Promise<void>,
  order: (pending: readonly T[], inFlight: readonly T[]) => readonly T[],
): Promise<void> {
  const pending = [...items];
  const inFlight = new Set<T>();
  let firstError: unknown = undefined;
  let hasError = false;

  const lane = async (): Promise<void> => {
    while (pending.length > 0) {
      const item = order(pending, [...inFlight])[0];

      if (item === undefined) break;
      const index = pending.indexOf(item);

      if (index !== -1) pending.splice(index, 1);
      inFlight.add(item);

      let continuation: Promise<void> | undefined;

      try {
        await worker(item, () => {
          continuation ??= lane();
        });
      } catch (error) {
        if (!hasError) {
          hasError = true;
          firstError = error;
        }
      } finally {
        inFlight.delete(item);
      }

      if (continuation) return continuation;
    }
  };

  const lanes = Array.from(
    { length: Math.max(1, Math.min(limit, items.length)) },
    () => lane(),
  );

  await Promise.all(lanes);

  if (hasError) throw firstError;
}

function appendPluginImportRetry(url: string, retryCount: number): string {
  return `${url}${url.includes("?") ? "&" : "?"}omnyo_retry=${retryCount}`;
}

interface PluginFrontendReconcileState {
  records: Map<string, PluginFrontendRecord>;
  appliedHashes: Map<string, string>;
  failedImportAttempts: Map<string, { hash: string; count: number }>;
  activeGenerations: Map<
    string,
    ActivePluginFrontendGeneration & { cssUrl: string | null }
  >;
  generationByPluginId: Map<string, number>;
  pendingControllers: Map<string, AbortController>;
  pendingStatusOwners: Map<string, symbol>;
  inFlightLoads: Map<
    string,
    { candidate: PluginFrontendCandidate | null; promise: Promise<void> }
  >;
  diagnostics: Map<string, PluginFrontendDiagnostic>;
  inventoryRevision: number;
  allCandidates: PluginFrontendCandidate[];
  activatedDeferredSurfaces: Set<PluginDeferredSurface>;
  tornDown: boolean;
}

export function createPluginFrontendReconcileState(): PluginFrontendReconcileState {
  return {
    records: new Map(),
    appliedHashes: new Map(),
    failedImportAttempts: new Map(),
    activeGenerations: new Map(),
    generationByPluginId: new Map(),
    pendingControllers: new Map(),
    pendingStatusOwners: new Map(),
    inFlightLoads: new Map(),
    diagnostics: new Map(),
    inventoryRevision: 0,
    allCandidates: [],
    activatedDeferredSurfaces: new Set(),
    tornDown: false,
  };
}

export function isCandidateEligibleForActiveSurfaces(
  candidate: PluginFrontendCandidate,
  activatedDeferredSurfaces: ReadonlySet<PluginDeferredSurface>,
  routePluginId: string | null,
  pinnedThreadListPluginId: string | null = null,
): boolean {
  const deferredSurfaces = candidate.bundle.deferredSurfaces;

  if (deferredSurfaces === undefined || deferredSurfaces.length === 0) {
    return true;
  }

  if (
    candidate.pluginId === routePluginId ||
    candidate.pluginId === pinnedThreadListPluginId ||
    candidate.bundle.startupHints?.includes("thread-list") === true
  ) {
    return true;
  }

  return deferredSurfaces.some((surface) =>
    activatedDeferredSurfaces.has(surface),
  );
}

export interface PluginFrontendDiscoveryDeps {
  beginPass: (args: {
    passToken: symbol;
    startingPluginIds: ReadonlySet<string>;
    pendingEagerPluginIds: ReadonlySet<string>;
  }) => void;
  settlePlugin: (passToken: symbol, pluginId: string) => void;
  finishPass: (passToken: symbol) => void;
}

export interface PluginFrontendReconcileDeps {
  fetchCandidates: () => Promise<PluginFrontendInventoryEntry[]>;
  importModule: (url: string) => Promise<unknown>;
  applyCss: (pluginId: string, url: string | null) => void | Promise<void>;
  retainCss: (pluginId: string) => () => void;
  resetCrashedSlots: (pluginId: string) => void;
  setRegistrations: (
    pluginId: string,
    registrations: PluginRegistrationSet,
    bundleHash: string,
  ) => void;
  removeRegistrations: (pluginId: string) => void;
  beginSlotBatch: () => () => void;
  flushVisibleSlots?: () => void;
  preloadStylesheet?: (url: string) => void;
  warn: (message: string) => void;
  routePluginId: () => string | null;
  threadBootstrapPluginIds?: () => readonly string[];
  threadListProviderPreference?: () => string;
  registeredThreadListSlots?: () => readonly PluginThreadListSlot[];
  discovery?: PluginFrontendDiscoveryDeps;
  mountTimeoutMs?: number;
  diagnosticsChanged?: () => void;
}

interface MountedContentScript {
  id: string;
  dispose: PluginContentScriptDisposer | null;
}

interface ActivePluginFrontendGeneration {
  generation: number;
  hash: string;
  controller: AbortController;
  statusOwner: symbol;
  scripts: MountedContentScript[];
  cssRelease: (() => void) | null;
  disposed: boolean;
}

const DEFAULT_CONTENT_SCRIPT_MOUNT_TIMEOUT_MS = 10_000;

class ContentScriptMountError extends Error {
  constructor(
    readonly scriptId: string,
    message: string,
  ) {
    super(message);
    this.name = "ContentScriptMountError";
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function publishDiagnostic(
  state: PluginFrontendReconcileState,
  deps: PluginFrontendReconcileDeps,
  diagnostic: PluginFrontendDiagnostic,
): void {
  state.diagnostics.set(diagnostic.pluginId, diagnostic);
  deps.diagnosticsChanged?.();
}

async function callDisposer(
  pluginId: string,
  scriptId: string,
  disposer: PluginContentScriptDisposer,
  deps: PluginFrontendReconcileDeps,
): Promise<PluginFrontendFailure | null> {
  try {
    await runWithPluginDomIsolationAsync(() => disposer(), pluginId);

    return null;
  } catch (error) {
    const message = errorMessage(error);
    deps.warn(
      `[plugin:${pluginId}] content script "${scriptId}" cleanup failed: ${message}`,
    );

    return { phase: "dispose", message, scriptId };
  }
}

async function disposeGeneration(
  pluginId: string,
  activation: ActivePluginFrontendGeneration,
  deps: PluginFrontendReconcileDeps,
): Promise<PluginFrontendFailure[]> {
  if (activation.disposed) return [];
  activation.disposed = true;
  activation.controller.abort();
  const failures: PluginFrontendFailure[] = [];

  for (const script of [...activation.scripts].reverse()) {
    if (script.dispose === null) continue;

    const failure = await callDisposer(
      pluginId,
      script.id,
      script.dispose,
      deps,
    );

    if (failure !== null) failures.push(failure);
  }

  activation.cssRelease?.();
  activation.cssRelease = null;
  clearPluginThreadRowStatusesByOwner(activation.statusOwner);
  clearPluginThreadRowSubtitlesByOwner(activation.statusOwner);

  return failures;
}

async function deactivateCommittedGeneration(
  pluginId: string,
  state: PluginFrontendReconcileState,
  deps: PluginFrontendReconcileDeps,
  removePublishedUi = true,
): Promise<PluginFrontendFailure[]> {
  const active = state.activeGenerations.get(pluginId);

  if (active === undefined) {
    clearPluginThreadRowStatuses(pluginId);
    clearPluginThreadRowSubtitles(pluginId);

    return [];
  }

  const failures = await disposeGeneration(pluginId, active, deps);
  clearPluginThreadRowStatuses(pluginId);
  clearPluginThreadRowSubtitles(pluginId);
  state.activeGenerations.delete(pluginId);
  state.appliedHashes.delete(pluginId);

  if (removePublishedUi) {
    deps.removeRegistrations(pluginId);
    deps.applyCss(pluginId, null);
  }

  return failures;
}

async function mountWithTimeout(
  pluginId: string,
  registration: PluginContentScriptRegistration,
  generation: number,
  controller: AbortController,
  statusOwner: symbol,
  deps: PluginFrontendReconcileDeps,
  superseded: () => boolean,
): Promise<PluginContentScriptDisposer | null> {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;

  const mountPromise = Promise.resolve().then(() =>
    runWithPluginDomIsolationAsync(
      () => {
        if (superseded()) {
          controller.abort();

          return;
        }

        return registration.mount({
          pluginId,
          generation,
          signal: controller.signal,
          experimental_setThreadRowStatus: (
            threadId: unknown,
            status: unknown,
          ) => {
            if (controller.signal.aborted) return;

            if (typeof threadId !== "string") {
              deps.warn(
                `Omnyo plugin "${pluginId}": contentScript.experimental_setThreadRowStatus: "threadId" must be a non-empty string`,
              );

              return;
            }

            const normalizedThreadId = threadId.trim();

            if (normalizedThreadId.length === 0) {
              deps.warn(
                `Omnyo plugin "${pluginId}": contentScript.experimental_setThreadRowStatus: "threadId" must be a non-empty string`,
              );

              return;
            }

            const normalizedStatus = normalizePluginThreadRowStatus(
              status,
              (reason) => deps.warn(`Omnyo plugin "${pluginId}": ${reason}`),
            );

            if (normalizedStatus === undefined) return;
            setPluginThreadRowStatus(
              normalizedThreadId,
              pluginId,
              normalizedStatus,
              statusOwner,
            );
          },
          experimental_setThreadRowSubtitle: (
            threadId: unknown,
            subtitle: unknown,
          ) => {
            if (controller.signal.aborted) return;

            if (typeof threadId !== "string" || threadId.trim().length === 0) {
              deps.warn(
                `Omnyo plugin "${pluginId}": contentScript.experimental_setThreadRowSubtitle: "threadId" must be a non-empty string`,
              );

              return;
            }

            const normalized = normalizePluginThreadRowSubtitle(
              subtitle,
              (reason) => deps.warn(`Omnyo plugin "${pluginId}": ${reason}`),
            );

            if (normalized !== undefined)
              setPluginThreadRowSubtitle(
                threadId.trim(),
                pluginId,
                normalized,
                statusOwner,
              );
          },
        });
      },
      pluginId,
      controller.signal,
    ),
  );

  const timeoutMs =
    deps.mountTimeoutMs ?? DEFAULT_CONTENT_SCRIPT_MOUNT_TIMEOUT_MS;

  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timeoutId = setTimeout(() => {
      timedOut = true;
      controller.abort();
      reject(
        new ContentScriptMountError(
          registration.id,
          `mount timed out after ${timeoutMs}ms`,
        ),
      );
    }, timeoutMs);
  });

  try {
    const disposer = await Promise.race([mountPromise, timeoutPromise]);

    if (disposer !== undefined && typeof disposer !== "function") {
      throw new ContentScriptMountError(
        registration.id,
        "mount must return a cleanup function, a promise of one, or nothing",
      );
    }

    return disposer ?? null;
  } catch (error) {
    if (error instanceof ContentScriptMountError) throw error;
    throw new ContentScriptMountError(registration.id, errorMessage(error));
  } finally {
    if (timeoutId !== undefined) clearTimeout(timeoutId);

    if (timedOut) {
      void mountPromise
        .then(async (lateDisposer) => {
          if (typeof lateDisposer === "function") {
            await callDisposer(pluginId, registration.id, lateDisposer, deps);
          }
        })
        .catch(() => {});
    }
  }
}

async function activateContentScripts(
  pluginId: string,
  hash: string,
  generation: number,
  registrations: readonly PluginContentScriptRegistration[],
  controller: AbortController,
  statusOwner: symbol,
  cssRelease: (() => void) | null,
  deps: PluginFrontendReconcileDeps,
  superseded: () => boolean,
): Promise<
  | { ok: true; activation: ActivePluginFrontendGeneration }
  | { ok: false; failure: PluginFrontendFailure }
> {
  const activation: ActivePluginFrontendGeneration = {
    generation,
    hash,
    controller,
    statusOwner,
    scripts: [],
    cssRelease,
    disposed: false,
  };

  try {
    for (const registration of registrations) {
      const dispose = await mountWithTimeout(
        pluginId,
        registration,
        generation,
        controller,
        statusOwner,
        deps,
        superseded,
      );

      activation.scripts.push({ id: registration.id, dispose });

      if (controller.signal.aborted) break;
    }

    return { ok: true, activation };
  } catch (error) {
    controller.abort();
    await disposeGeneration(pluginId, activation, deps);

    const scriptId =
      error instanceof ContentScriptMountError ? error.scriptId : null;

    const message = errorMessage(error);
    deps.warn(
      `[plugin:${pluginId}] content script${scriptId === null ? "" : ` "${scriptId}"`} mount failed: ${message}`,
    );

    return {
      ok: false,
      failure: { phase: "mount", message, scriptId },
    };
  }
}

function isCandidateUpToDate(
  candidate: PluginFrontendCandidate,
  state: PluginFrontendReconcileState,
): boolean {
  const previous = state.records.get(candidate.pluginId);

  return (
    previous?.status === "loaded" &&
    candidate.bundle.compatible &&
    state.appliedHashes.get(candidate.pluginId) === candidate.bundle.hash
  );
}

function replacePluginInventory(
  state: PluginFrontendReconcileState,
  candidates: PluginFrontendCandidate[],
): void {
  state.allCandidates = candidates;

  for (const [pluginId, load] of state.inFlightLoads) {
    if (!load.candidate) continue;
    const { hash, compatible } = load.candidate.bundle;

    if (
      !candidates.some(
        (entry) =>
          entry.pluginId === pluginId &&
          entry.bundle.hash === hash &&
          entry.bundle.compatible === compatible,
      )
    ) {
      load.candidate = null;
      state.pendingControllers.get(pluginId)?.abort();
    }
  }
}

export async function reconcilePluginFrontends(
  state: PluginFrontendReconcileState,
  deps: PluginFrontendReconcileDeps,
): Promise<void> {
  if (state.tornDown) return;
  state.inventoryRevision++;
  const revision = state.inventoryRevision;
  let inventory: PluginFrontendInventoryEntry[];

  try {
    inventory = await deps.fetchCandidates();
  } catch (error) {
    if (state.tornDown || revision !== state.inventoryRevision) return;

    throw error;
  }

  if (state.tornDown || revision !== state.inventoryRevision) return;
  const listedIds = new Set(inventory.map((entry) => entry.pluginId));
  const startingPluginIds = new Set<string>();
  const loadableCandidates: PluginFrontendCandidate[] = [];

  for (const entry of inventory) {
    if (isLoadableCandidate(entry)) {
      loadableCandidates.push(entry);
    } else {
      startingPluginIds.add(entry.pluginId);
    }
  }

  replacePluginInventory(state, loadableCandidates);
  const routePluginId = deps.routePluginId();

  const preference = normalizeThreadListPreference(
    deps.threadListProviderPreference?.() ?? AUTOMATIC_REPLACEMENT_PROVIDER,
  );

  const pinnedThreadListPluginId = pinnedPluginIdFromPreference(preference);

  const eligibleCandidates = loadableCandidates.filter((candidate) =>
    isCandidateEligibleForActiveSurfaces(
      candidate,
      state.activatedDeferredSurfaces,
      routePluginId,
      pinnedThreadListPluginId,
    ),
  );

  const pendingEagerPluginIds = new Set(
    eligibleCandidates
      .filter(
        (candidate) =>
          candidate.bundle.compatible && !isCandidateUpToDate(candidate, state),
      )
      .map((candidate) => candidate.pluginId),
  );

  const passToken = Symbol("plugin-frontend-discovery-pass");

  deps.discovery?.beginPass({
    passToken,
    startingPluginIds,
    pendingEagerPluginIds,
  });

  try {
    for (const pluginId of [...state.records.keys()]) {
      if (state.tornDown || state.allCandidates !== loadableCandidates) return;

      if (listedIds.has(pluginId)) continue;
      state.pendingControllers.delete(pluginId);
      await deactivateCommittedGeneration(pluginId, state, deps);
      state.records.delete(pluginId);
      state.appliedHashes.delete(pluginId);
      state.failedImportAttempts.delete(pluginId);
      state.diagnostics.delete(pluginId);
      deps.diagnosticsChanged?.();
    }

    if (state.tornDown || state.allCandidates !== loadableCandidates) return;

    const closeSlotBatch = deps.beginSlotBatch();

    try {
      await reconcileCandidates(eligibleCandidates, state, deps, passToken);
    } finally {
      closeSlotBatch();
    }
  } finally {
    deps.discovery?.finishPass(passToken);
  }
}

export async function reconcileDeferredSurface(
  surface: PluginDeferredSurface,
  reconcileState: PluginFrontendReconcileState,
  deps: PluginFrontendReconcileDeps,
): Promise<void> {
  reconcileState.activatedDeferredSurfaces.add(surface);

  if (reconcileState.tornDown || reconcileState.allCandidates.length === 0) {
    return;
  }

  const routePluginId = deps.routePluginId();

  const preference = normalizeThreadListPreference(
    deps.threadListProviderPreference?.() ?? AUTOMATIC_REPLACEMENT_PROVIDER,
  );

  const pinnedThreadListPluginId = pinnedPluginIdFromPreference(preference);

  const toLoad = reconcileState.allCandidates.filter(
    (candidate) =>
      isCandidateEligibleForActiveSurfaces(
        candidate,
        reconcileState.activatedDeferredSurfaces,
        routePluginId,
        pinnedThreadListPluginId,
      ) && !isCandidateUpToDate(candidate, reconcileState),
  );

  if (toLoad.length === 0) {
    return;
  }

  const closeSlotBatch = deps.beginSlotBatch();

  try {
    await reconcileCandidates(toLoad, reconcileState, deps);
  } finally {
    closeSlotBatch();
  }
}

function shouldPreloadCandidateStylesheet(args: {
  candidate: PluginFrontendCandidate;
  routePluginId: string | null;
  threadListPreference: string;
  registeredThreadListSlots: readonly PluginThreadListSlot[];
  activePool: readonly PluginFrontendCandidate[];
}): boolean {
  const { pluginId, bundle } = args.candidate;

  if (!bundle.compatible || !bundle.cssUrl) return false;

  if (pluginId === args.routePluginId) return true;

  if (
    pluginId !== BUNDLED_THREAD_LIST_PLUGIN_ID &&
    bundle.startupHints?.includes("sidebar-items") === true
  ) {
    return true;
  }

  const target = resolveThreadListScheduleTarget({
    activePool: args.activePool,
    threadListProviderPreference: args.threadListPreference,
    registeredThreadListSlots: args.registeredThreadListSlots,
  });

  return pluginId === target.primaryThreadListId;
}

function shouldFlushCandidateSlots(args: {
  pluginId: string;
  routePluginId: string | null;
  collected: ReturnType<typeof collectPluginAppRegistrations>;
  threadListPreference: string;
  registeredThreadListSlots: readonly PluginThreadListSlot[];
  activePool: readonly PluginFrontendCandidate[];
}): boolean {
  if (args.pluginId === args.routePluginId) return true;

  if (
    (args.collected.projectSidebarItems?.length ?? 0) > 0 ||
    (args.collected.sidebarFooterCards?.length ?? 0) > 0 ||
    (args.collected.sidebarEntries?.length ?? 0) > 0
  ) {
    return true;
  }

  const registeredThreadLists = args.collected.threadLists ?? [];

  if (registeredThreadLists.length === 0) return false;

  const preference = normalizeThreadListPreference(args.threadListPreference);

  if (preference !== AUTOMATIC_REPLACEMENT_PROVIDER) {
    return registeredThreadLists.some(
      (slot) =>
        replacementProviderKey({ pluginId: args.pluginId, id: slot.id }) ===
        preference,
    );
  }

  if (
    registeredThreadLists.some(
      (slot) =>
        replacementProviderKey({ pluginId: args.pluginId, id: slot.id }) !==
        BUNDLED_THREAD_LIST_PROVIDER,
    )
  ) {
    return true;
  }

  const hasOtherNonBundledCommitted = args.registeredThreadListSlots.some(
    (slot) => replacementProviderKey(slot) !== BUNDLED_THREAD_LIST_PROVIDER,
  );

  if (hasOtherNonBundledCommitted) return false;

  const target = resolveThreadListScheduleTarget({
    activePool: args.activePool,
    threadListProviderPreference: preference,
    registeredThreadListSlots: args.registeredThreadListSlots,
  });

  return (
    target.primaryThreadListId === args.pluginId ||
    target.primaryThreadListId === null
  );
}

async function reconcileOneCandidate(
  candidate: PluginFrontendCandidate,
  state: PluginFrontendReconcileState,
  deps: PluginFrontendReconcileDeps,
  getActivePool: () => readonly PluginFrontendCandidate[],
  releaseLane: () => void,
): Promise<void> {
  const pluginId = candidate.pluginId;
  const previous = state.records.get(pluginId);

  const superseded = () =>
    state.tornDown ||
    state.inFlightLoads.get(pluginId)?.candidate === null ||
    state.records.get(pluginId) !== previous;

  if (superseded() || isCandidateUpToDate(candidate, state)) {
    return;
  }

  const isPriority =
    pluginId === deps.routePluginId() ||
    pluginId === BUNDLED_THREAD_LIST_PLUGIN_ID ||
    (deps.threadBootstrapPluginIds?.() ?? []).includes(pluginId) ||
    candidate.bundle.startupHints?.includes("sidebar-items") === true;

  if (!isPriority && isForegroundThreadOpenBusy()) {
    await whenForegroundThreadIdle();

    if (superseded() || isCandidateUpToDate(candidate, state)) {
      return;
    }
  }

  deps.resetCrashedSlots(pluginId);
  const previousAttempt = state.failedImportAttempts.get(pluginId);

  let retryCount =
    previous?.status === "failed" &&
    previousAttempt?.hash === candidate.bundle.hash
      ? previousAttempt.count + 1
      : 0;

  const importUrl =
    retryCount === 0
      ? candidate.bundle.jsUrl
      : appendPluginImportRetry(candidate.bundle.jsUrl, retryCount);

  if (
    candidate.bundle.cssUrl &&
    shouldPreloadCandidateStylesheet({
      candidate,
      routePluginId: deps.routePluginId(),
      threadListPreference:
        deps.threadListProviderPreference?.() ?? AUTOMATIC_REPLACEMENT_PROVIDER,
      registeredThreadListSlots: deps.registeredThreadListSlots?.() ?? [],
      activePool: [candidate, ...getActivePool()],
    })
  ) {
    deps.preloadStylesheet?.(candidate.bundle.cssUrl);
  }

  const record = await loadOneBundle(
    {
      ...candidate,
      bundle: { ...candidate.bundle, jsUrl: importUrl },
    },
    {
      releaseLane,
      importModule: deps.importModule,
      retryUrl: () => {
        if (superseded()) return undefined;
        retryCount += 1;

        return appendPluginImportRetry(candidate.bundle.jsUrl, retryCount);
      },
      warn: deps.warn,
    },
  );

  if (!isPriority && isForegroundThreadOpenBusy()) {
    await whenForegroundThreadIdle();
  }

  if (superseded()) return;

  if (record.status === "failed") {
    state.failedImportAttempts.set(pluginId, {
      hash: candidate.bundle.hash,
      count: retryCount,
    });
    await deactivateCommittedGeneration(pluginId, state, deps);

    if (superseded()) return;
    state.records.set(pluginId, record);
    publishDiagnostic(state, deps, {
      pluginId,
      status: "failed",
      active: null,
      lastFailure: {
        phase: "load",
        message: record.error,
        ...(record.code && { code: record.code }),
        scriptId: null,
      },
    });

    return;
  }

  state.failedImportAttempts.delete(pluginId);

  if (record.status === "needs-update") {
    await deactivateCommittedGeneration(pluginId, state, deps);

    if (superseded()) return;
    state.records.set(pluginId, record);
    publishDiagnostic(state, deps, {
      pluginId,
      status: "needs-update",
      active: null,
      sdkMajor: record.sdkMajor,
      sdkVersion: record.sdkVersion,
      lastFailure: null,
    });

    return;
  }

  let collected: ReturnType<typeof collectPluginAppRegistrations>;

  try {
    const definition = record.module.default;

    if (!isPluginAppDefinition(definition)) {
      throw new Error(
        "the bundle's default export is not definePluginApp(...) from @omnyo/plugin-sdk/app",
      );
    }

    collected = collectPluginAppRegistrations(definition, (reason) => {
      deps.warn(
        `[plugin:${pluginId}] composer customization rejected: ${reason}`,
      );
    });
  } catch (error) {
    const message = errorMessage(error);
    deps.warn(`[plugin:${pluginId}] frontend registration failed: ${message}`);
    await deactivateCommittedGeneration(pluginId, state, deps);

    if (superseded()) return;

    const failed: PluginFrontendRecord = {
      pluginId,
      status: "failed",
      error: message,
    };

    state.records.set(pluginId, failed);
    publishDiagnostic(state, deps, {
      pluginId,
      status: "failed",
      active: null,
      lastFailure: { phase: "setup", message, scriptId: null },
    });

    return;
  }

  const generation = (state.generationByPluginId.get(pluginId) ?? 0) + 1;
  state.generationByPluginId.set(pluginId, generation);
  await deps.applyCss(pluginId, candidate.bundle.cssUrl);

  if (superseded()) {
    await deps.applyCss(
      pluginId,
      state.activeGenerations.get(pluginId)?.cssUrl ?? null,
    );

    return;
  }

  const cssRelease =
    collected.contentScripts.length > 0 ? deps.retainCss(pluginId) : null;

  const disposeFailures = await deactivateCommittedGeneration(
    pluginId,
    state,
    deps,
    false,
  );

  const controller = new AbortController();

  const statusOwner = Symbol(
    `${pluginId}:content-script-generation:${generation}`,
  );

  state.pendingControllers.set(pluginId, controller);
  state.pendingStatusOwners.set(pluginId, statusOwner);

  const activationResult = await activateContentScripts(
    pluginId,
    candidate.bundle.hash,
    generation,
    collected.contentScripts,
    controller,
    statusOwner,
    cssRelease,
    deps,
    superseded,
  );

  state.pendingControllers.delete(pluginId);
  state.pendingStatusOwners.delete(pluginId);

  if (superseded() || (activationResult.ok && controller.signal.aborted)) {
    if (activationResult.ok) {
      await disposeGeneration(pluginId, activationResult.activation, deps);
    }

    deps.removeRegistrations(pluginId);
    deps.applyCss(pluginId, null);

    return;
  }

  if (!activationResult.ok) {
    deps.removeRegistrations(pluginId);
    deps.applyCss(pluginId, null);

    const failed: PluginFrontendRecord = {
      pluginId,
      status: "failed",
      error: activationResult.failure.message,
    };

    state.records.set(pluginId, failed);
    publishDiagnostic(state, deps, {
      pluginId,
      status: "failed",
      active: null,
      lastFailure: activationResult.failure,
    });

    return;
  }

  state.activeGenerations.set(pluginId, {
    ...activationResult.activation,
    cssUrl: candidate.bundle.cssUrl,
  });
  deps.setRegistrations(pluginId, collected, activationResult.activation.hash);
  state.records.set(pluginId, record);
  state.appliedHashes.set(pluginId, candidate.bundle.hash);

  if (
    shouldFlushCandidateSlots({
      pluginId,
      routePluginId: deps.routePluginId(),
      collected,
      threadListPreference:
        deps.threadListProviderPreference?.() ?? AUTOMATIC_REPLACEMENT_PROVIDER,
      registeredThreadListSlots: deps.registeredThreadListSlots?.() ?? [],
      activePool: getActivePool(),
    })
  ) {
    deps.flushVisibleSlots?.();
  }

  publishDiagnostic(state, deps, {
    pluginId,
    status: "active",
    active: {
      generation: activationResult.activation.generation,
      hash: activationResult.activation.hash,
      contentScriptIds: activationResult.activation.scripts.map(({ id }) => id),
    },
    lastFailure: disposeFailures[0] ?? null,
  });
}

async function reconcileCandidates(
  candidates: readonly PluginFrontendCandidate[],
  state: PluginFrontendReconcileState,
  deps: PluginFrontendReconcileDeps,
  passToken?: symbol,
): Promise<void> {
  const inventory = state.allCandidates;
  let activePending: readonly PluginFrontendCandidate[] = [];
  let activeInFlight: readonly PluginFrontendCandidate[] = [];

  const getActivePool = (): readonly PluginFrontendCandidate[] => [
    ...activePending,
    ...activeInFlight,
  ];

  const loadOrCoalesce = async (
    candidate: PluginFrontendCandidate,
    releaseLane: () => void,
  ): Promise<void> => {
    const pluginId = candidate.pluginId;

    for (;;) {
      if (inventory !== state.allCandidates || state.tornDown) return;
      const existing = state.inFlightLoads.get(pluginId);

      if (existing === undefined) break;

      if (existing.candidate !== null) {
        await existing.promise;

        return;
      }

      await existing.promise.catch(() => {});
    }

    const work = reconcileOneCandidate(
      candidate,
      state,
      deps,
      getActivePool,
      releaseLane,
    );

    state.inFlightLoads.set(pluginId, {
      candidate,
      promise: work,
    });

    try {
      await work;
    } finally {
      if (state.inFlightLoads.get(pluginId)?.promise === work) {
        state.inFlightLoads.delete(pluginId);
      }
    }
  };

  await runWithConcurrencyLimit(
    candidates,
    PLUGIN_FRONTEND_LOAD_CONCURRENCY,
    async (candidate, releaseLane) => {
      try {
        await loadOrCoalesce(candidate, releaseLane);
      } finally {
        if (passToken !== undefined) {
          deps.discovery?.settlePlugin(passToken, candidate.pluginId);
        }
      }
    },
    (pending, inFlight) => {
      activePending = pending;
      activeInFlight = inFlight;

      return orderPluginFrontendCandidates(
        pending,
        deps.routePluginId(),
        deps.threadBootstrapPluginIds?.() ?? [],
        {
          inFlight,
          threadListProviderPreference: deps.threadListProviderPreference?.(),
          registeredThreadListSlots: deps.registeredThreadListSlots?.(),
        },
      );
    },
  );
}

export async function disposePluginFrontends(
  state: PluginFrontendReconcileState,
  deps: PluginFrontendReconcileDeps,
): Promise<void> {
  state.tornDown = true;
  state.inventoryRevision++;
  const pendingPluginIds = [...state.pendingControllers.keys()];

  for (const [pluginId, controller] of state.pendingControllers) {
    controller.abort();
    const statusOwner = state.pendingStatusOwners.get(pluginId);

    if (statusOwner !== undefined) {
      clearPluginThreadRowStatusesByOwner(statusOwner);
      clearPluginThreadRowSubtitlesByOwner(statusOwner);
    }
  }

  state.pendingControllers.clear();
  state.pendingStatusOwners.clear();

  const pluginIds = new Set([
    ...pendingPluginIds,
    ...state.records.keys(),
    ...state.activeGenerations.keys(),
  ]);

  for (const pluginId of pluginIds) {
    const active = state.activeGenerations.get(pluginId);

    if (active !== undefined) {
      await disposeGeneration(pluginId, active, deps);
    }

    clearPluginThreadRowStatuses(pluginId);
    clearPluginThreadRowSubtitles(pluginId);
    deps.removeRegistrations(pluginId);
    deps.applyCss(pluginId, null);
  }

  state.records.clear();
  state.appliedHashes.clear();
  state.failedImportAttempts.clear();
  state.activeGenerations.clear();
  state.inFlightLoads.clear();
  state.diagnostics.clear();
  state.allCandidates = [];
  deps.diagnosticsChanged?.();
}

export function createPluginFrontendReconcileScheduler(args: {
  run: () => Promise<void>;
  debounceMs?: number;
}): { schedule: () => void } {
  const debounceMs = args.debounceMs ?? 250;
  let inFlight = false;
  let queued = false;

  const execute = async (): Promise<void> => {
    if (inFlight) {
      queued = true;

      return;
    }

    inFlight = true;

    try {
      await args.run();
    } finally {
      inFlight = false;

      if (queued) {
        queued = false;
        void execute();
      }
    }
  };

  const scheduler = createDebouncedCallbackScheduler({
    debounceMs,
    maxWaitMs: debounceMs * 4,
    onFlush: () => void execute(),
  });

  return { schedule: () => scheduler.schedule() };
}

/**
 * The server can finish starting before the browser subscribes to changes.
 * Recheck partial inventories through the realtime scheduler after each pass.
 * Release discovery after the last attempt so the sidebar can offer Retry.
 */
export function createPluginStartupRecovery(schedule: () => void) {
  const delays = [500, 1_000, 2_000, 4_000, 8_000, 15_000];
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function reset() {
    clearTimeout(timer);
    timer = undefined;
    attempt = 0;
  }

  return {
    reset,
    afterPass(starting: boolean) {
      if (!starting) return reset();

      if (timer !== undefined) return;

      const delay = delays[attempt];

      if (delay === undefined) {
        reset();
        setServerPluginsStarting(false);
        console.warn(
          "Plugin startup did not settle after repeated inventory checks.",
        );

        return;
      }

      timer = setTimeout(() => {
        timer = undefined;
        attempt++;
        schedule();
      }, delay);
    },
  };
}

const startupRecovery = createPluginStartupRecovery(
  schedulePluginFrontendReconcile,
);

const state = createPluginFrontendReconcileState();

let bootPromise: Promise<void> | null = null;

const browserCompatibilityErrors = new Map<
  string,
  { version: string; error: ReturnType<typeof identifyPluginError> }
>();

const browserFailureErrors = new WeakMap<
  PluginFrontendFailure,
  ReturnType<typeof identifyPluginError>
>();

let browserDiagnosticsSnapshot: ReadonlyMap<string, PluginFrontendDiagnostic> =
  new Map();

const browserDiagnosticsListeners = new Set<() => void>();

function publishBrowserDiagnostics(): void {
  browserDiagnosticsSnapshot = new Map(state.diagnostics);
  setPluginFrontendActiveIds(
    new Set(
      [...state.diagnostics]
        .filter(([, diagnostic]) => diagnostic.status === "active")
        .map(([id]) => id),
    ),
  );
  setPluginFrontendErrors(
    new Map(
      [...state.diagnostics].flatMap(([id, diagnostic]) => {
        if (diagnostic.status === "needs-update") {
          let cached = browserCompatibilityErrors.get(id);

          if (cached?.version !== diagnostic.sdkVersion) {
            cached = {
              version: diagnostic.sdkVersion,
              error: identifyPluginError(
                id,
                "frontend",
                new Error(
                  `This plugin requires an update: its frontend uses incompatible plugin SDK ${diagnostic.sdkVersion}.`,
                ),
                "frontend",
              ),
            };
            browserCompatibilityErrors.set(id, cached);
          }

          return [[id, cached.error] as const];
        }

        browserCompatibilityErrors.delete(id);

        if (diagnostic.status !== "failed") return [];
        let error = browserFailureErrors.get(diagnostic.lastFailure);

        if (!error) {
          const record = state.records.get(id);
          const cause = record?.status === "failed" ? record.cause : undefined;
          error = identifyPluginError(
            id,
            "frontend",
            Object.assign(cause ?? new Error(diagnostic.lastFailure.message), {
              code: diagnostic.lastFailure.code,
            }),
            "frontend",
          );
          browserFailureErrors.set(diagnostic.lastFailure, error);
        }

        return [[id, error] as const];
      }),
    ),
  );

  for (const listener of browserDiagnosticsListeners) listener();
}

const PLUGIN_SLOT_BATCH_MAX_HOLD_MS = 150;

export function getThreadBootstrapFrontendPluginIds(
  queryClient: QueryClient,
  pathname: string,
): readonly string[] {
  const match =
    matchPath(THREAD_DETAIL_ROUTE_PATH, pathname) ??
    matchPath(PROJECTLESS_THREAD_DETAIL_ROUTE_PATH, pathname);

  const threadId = match?.params.threadId;

  if (!threadId) return [];

  const thread = queryClient.getQueryData<ThreadWithIncludesResponse>(
    threadPluginBootstrapQueryKey(threadId),
  );

  if (thread?.id !== threadId) return [];

  return thread.experimental_pluginData?.map((entry) => entry.pluginId) ?? [];
}

/** Resolves plugin module URLs against the app origin so CDN-hosted chunks load bundles same-origin. */
export function resolvePluginModuleUrl(
  url: string,
  pageOrigin?: string,
): string {
  const rawOrigin =
    pageOrigin !== undefined
      ? pageOrigin
      : typeof window !== "undefined"
        ? window.location?.origin
        : undefined;

  if (
    typeof rawOrigin !== "string" ||
    rawOrigin.length === 0 ||
    rawOrigin === "null"
  ) {
    return url;
  }

  try {
    return new URL(url, rawOrigin).href;
  } catch {
    return url;
  }
}

function fetchBrowserCandidates(resumed?: ResumedInventory) {
  return fetchFrontendCandidates(appQueryClient, {
    clearStartingWhenEmpty: false,
    resumed,
  });
}

const browserReconcileDeps: PluginFrontendReconcileDeps = {
  fetchCandidates: fetchBrowserCandidates,
  importModule: (url) => import(/* @vite-ignore */ resolvePluginModuleUrl(url)),
  applyCss: applyPluginCss,
  preloadStylesheet: (url) =>
    preload(url, { as: "style", fetchPriority: "high" }),
  flushVisibleSlots: flushPluginSlotChanges,
  retainCss: retainPluginCss,
  routePluginId: () => getPluginPanelRoutePluginId(window.location.pathname),
  threadBootstrapPluginIds: () =>
    getThreadBootstrapFrontendPluginIds(
      appQueryClient,
      window.location.pathname,
    ),
  threadListProviderPreference: () =>
    readEffectiveUiPreferenceValue(
      "sidebar.threadListProvider",
      appQueryClient,
      getDefaultStore(),
    ),
  registeredThreadListSlots: () => getPluginSlotSnapshot().threadLists,
  discovery: {
    beginPass: beginPluginFrontendDiscoveryPass,
    settlePlugin: settlePluginFrontendDiscoveryPlugin,
    finishPass: finishPluginFrontendDiscoveryPass,
  },
  resetCrashedSlots: resetCrashedPluginSlots,
  setRegistrations: setPluginSlotRegistrations,
  removeRegistrations: removePluginSlotRegistrations,
  beginSlotBatch: () =>
    beginPluginSlotBatch({ maxHoldMs: PLUGIN_SLOT_BATCH_MAX_HOLD_MS }),
  warn: (message) => console.warn(message),
  diagnosticsChanged: publishBrowserDiagnostics,
};

export function getPluginFrontendDiagnostics(): ReadonlyMap<
  string,
  PluginFrontendDiagnostic
> {
  return browserDiagnosticsSnapshot;
}

export function subscribePluginFrontendDiagnostics(
  listener: () => void,
): () => void {
  browserDiagnosticsListeners.add(listener);

  return () => {
    browserDiagnosticsListeners.delete(listener);
  };
}

interface PluginFrontendPageLifecycleDeps {
  restore: () => void;
  teardown: () => void;
}

export function createPluginFrontendPageLifecycle(
  deps: PluginFrontendPageLifecycleDeps,
): {
  onPageHide: (event: { persisted: boolean }) => void;
  onPageShow: (event: { persisted: boolean }) => void;
} {
  return {
    onPageHide(event) {
      if (event.persisted) return;
      deps.teardown();
    },
    onPageShow(event) {
      if (!event.persisted) return;
      deps.restore();
    },
  };
}

let pageLifecycleListenersInstalled = false;

function installPluginFrontendPageLifecycle(): void {
  if (pageLifecycleListenersInstalled) return;
  pageLifecycleListenersInstalled = true;

  const lifecycle = createPluginFrontendPageLifecycle({
    restore: () => schedulePluginFrontendReconcile(),
    teardown: () => {
      setPluginFrontendReconcilePending(true);
      startupRecovery.reset();
      void disposePluginFrontends(state, browserReconcileDeps);
    },
  });

  window.addEventListener("pagehide", (event) => lifecycle.onPageHide(event));
  window.addEventListener("pageshow", (event) => lifecycle.onPageShow(event));
}

async function reconcileBrowserFrontends(
  resumed?: ResumedInventory,
): Promise<void> {
  try {
    const deps = resumed
      ? {
          ...browserReconcileDeps,
          fetchCandidates: () => fetchBrowserCandidates(resumed),
        }
      : browserReconcileDeps;

    await reconcilePluginFrontends(state, deps);
    publishBrowserDiagnostics();
  } finally {
    startupRecovery.afterPass(
      !state.tornDown &&
        getPluginFrontendDiscoverySnapshot().startingPluginIds.size > 0,
    );
  }
}

export function bootPluginFrontends(): Promise<void> {
  const bypassStalledQuery =
    bootPromise === null &&
    state.inventoryRevision > 0 &&
    sharedInventoryFetching();

  return startPluginFrontends(bypassStalledQuery ? "independent" : undefined);
}

function startPluginFrontends(resumed?: ResumedInventory): Promise<void> {
  if (
    typeof window !== "undefined" &&
    window.location.pathname.startsWith("/settings")
  ) {
    state.activatedDeferredSurfaces.add("settings");
  }

  bootPromise ??= (async () => {
    markPluginFrontendBootStarted();
    installPluginRuntime();
    installPluginFrontendPageLifecycle();
    requestToaster();
    await reconcileBrowserFrontends(resumed);
  })()
    .catch((error: unknown) => {
      bootPromise = null;
      handlePluginFrontendBootError(error);
    })
    .finally(markPluginFrontendsSettled);

  return bootPromise;
}

export function activatePluginDeferredSurface(
  surface: PluginDeferredSurface,
): void {
  const added = !state.activatedDeferredSurfaces.has(surface);
  state.activatedDeferredSurfaces.add(surface);

  if (!added || bootPromise === null) return;

  void bootPromise
    .then(() => reconcileDeferredSurface(surface, state, browserReconcileDeps))
    .catch((error: unknown) => {
      console.warn(
        `plugin deferred surface load failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
}

async function runLiveReconcile(): Promise<void> {
  setPluginFrontendReconcilePending(true);

  try {
    await bootPromise;
    const resumed = sharedInventoryFetching() ? "independent" : undefined;

    if (!resumed)
      await markEnabledPluginListStale({ queryClient: appQueryClient });

    if (state.tornDown) {
      state.tornDown = false;
      bootPromise = null;
      await startPluginFrontends(resumed);

      return;
    }

    await reconcileBrowserFrontends(resumed);
  } catch (error) {
    setPluginFrontendErrors(
      new Map([
        ["*", identifyPluginError("plugins", "frontend", error, "frontend")],
      ]),
    );
    console.warn(
      `plugin frontend reconcile failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    setPluginFrontendReconcilePending(false);
  }
}

let retryPromise: Promise<void> | null = null;

export function retryPluginFrontends(): Promise<void> {
  retryPromise ??= (async () => {
    if (bootPromise === null) return bootPluginFrontends();

    await bootPromise;

    if (bootPromise === null) await bootPluginFrontends();
    else await runLiveReconcile();
  })().finally(() => {
    retryPromise = null;
  });

  return retryPromise;
}

let liveScheduler: { schedule: () => void } | null = null;

export function invalidatePluginFrontendInventory(): void {
  state.inventoryRevision++;
  replacePluginInventory(state, []);
}

export function schedulePluginFrontendReconcile(): void {
  if (bootPromise === null) return;
  liveScheduler ??= createPluginFrontendReconcileScheduler({
    run: runLiveReconcile,
  });
  liveScheduler.schedule();
}
