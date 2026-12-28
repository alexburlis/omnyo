import { PluginStartupPending } from "@omnyo/plugin-sdk/internal/plugin-resource";
import type { ComposerDraftSnapshot } from "@omnyo/plugin-sdk";
import {
  beginThreadInitialLoad,
  useThreadInitialLoad,
  useThreadInitialLoadPending,
} from "@/components/thread/ThreadInitialLoad";
import {
  usePageBackgroundRefresh,
  usePageRefreshActivity,
} from "@/lib/page-refresh-activity";
import {
  identifyPluginError,
  PLUGIN_READ_DEADLINE_MS,
} from "./plugin-request-error";
import { isFetchFailureMessage } from "./http-error";
import { appSurfaceRequestInit } from "./app-surface";
import { subscribeComposerSubmitted } from "./composer-submissions";
import {
  startTransition,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  matchPath,
  useLocation,
  useNavigate,
  type NavigateOptions,
} from "react-router-dom";
import type {
  ExperimentalThreadBootstrapData,
  experimental_AppContext,
  experimental_AppNavigate,
  PluginComposerApi,
  PluginComposerScope,
  PluginComposerTextEffect,
  ExperimentalComposerSuggestion,
  PluginRealtimeConnectionState,
  PluginRpcContract,
  PluginRpcClient,
  PluginRpcCallOptions,
  experimental_PluginBrowserSdk,
  PluginEnvironmentProvider,
  PluginEnvironmentProvidersState,
  PluginProvidersState,
  PluginSettingsState,
  ExperimentalAppPanel,
  ExperimentalActionHistory,
  ExperimentalFixedTabTargetState,
  ExperimentalPluginFixedTabReference,
  JsonValue,
} from "@omnyo/plugin-sdk";
import { jsonValueSchema } from "@omnyo/domain";
import {
  PluginSlotOwnershipContext,
  usePluginId,
} from "@/components/plugin/plugin-context";
import { usePluginThreadPanelOpenHandler } from "@/components/plugin/plugin-thread-panel-navigation";
import {
  composerScopeIdentity,
  usePluginComposerHost,
  type PluginComposerHost,
} from "@/components/plugin/plugin-composer-host";
import {
  getComposerEditorBridges,
  subscribeComposerEditorBridge,
  subscribeComposerEditorBridges,
  useComposerEditorBridge,
} from "@/lib/composer-editor-registry";
import { createComposerHandleBinding } from "@omnyo/plugin-sdk/internal/composer-handle";
import {
  composerHandleController,
  listedComposerHandles,
  type ComposerSource,
} from "@/lib/plugin-composer-handle";
import { OmnyoHttpError, sdk } from "@/lib/sdk";
import { getPluginBoundSdk } from "@/lib/plugin-bound-sdk";
import { useSystemProviders } from "@/hooks/queries/system-queries";
import { useSystemEnvironmentProviders } from "@/hooks/queries/environment-provider-queries";
import { requestComposerFocus } from "@/lib/composer-focus-requests";
import { setComposerTextEffect } from "@/lib/composer-text-effects";
import {
  parseComposerSuggestion,
  setComposerSuggestion,
} from "@/lib/composer-suggestions";
import { createKeyedListeners } from "@/lib/keyed-listeners";
import { useActionHistory } from "@/components/layout/ActionHistoryProvider";
import { replayStep } from "@/lib/action-history-replay";
import {
  usePromptDraftController,
  type PromptDraftController,
  type PromptDraftScope,
} from "@/hooks/usePromptDraftStorage";
import {
  AUTOMATIONS_PLUGIN_ID,
  getPluginPanelRoutePath,
  getProjectComposeRoutePath,
  getRootComposeRoutePath,
  getThreadRoutePath,
  AUTOMATION_EDIT_ROUTE_PATH,
} from "@/lib/route-paths";
import { getPluginSlotSnapshot } from "@/lib/plugin-slots";
import {
  getStateMachinesPanelPath,
  hasWorkflowsPanel,
  isStateMachinesPanel,
} from "@/lib/workflow-panel-routes";
import { useRouteState } from "@/hooks/useRouteState";
import { useStore } from "jotai";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { getThreadConversationCollapsedAtom } from "@/components/secondary-panel/threadSecondaryPanelAtoms";
import { useVisibleAppContext } from "./visible-app-context";
import { useChatOpenHaptic } from "./visible-chat-haptics";
import { isCompactSidebarClosePaintPending } from "@/components/ui/sidebar-mobile-drawer-visibility";
import { useSetRootComposeProjectId } from "@/lib/root-compose-selection";
import { openThreadInSplit } from "@/lib/split-layout/openThreadInSplit";
import { openPaneContentInSplit } from "@/lib/split-layout/openPaneContentInSplit";
import { preloadThreadComposer } from "@/views/thread-detail/LazyThreadDetailPromptArea";
import { paneContentForPathname } from "@/views/thread-detail/splitThreadNavigation";
import { useServerConnectionState } from "@/hooks/useServerConnectionState";
import { wsManager } from "@/lib/ws";
import { pluginSdkSettingsQueryKey } from "@/hooks/queries/query-keys";
import {
  prefetchThreadOpen,
  resolveThreadOpenProject,
  useThread,
  useThreadPluginBootstrap,
} from "@/hooks/queries/thread-queries";
import { useAppNavigationHost } from "@/lib/app-navigation-host";
import { beginForegroundThreadOpen } from "@/lib/foreground-thread-priority";
import { useOptionalRouteNavigation } from "@/components/ui/app-route-anchor";
import { normalizeExperimentalFileOpenOptions } from "@/lib/live-file-navigation";
import {
  getPluginFixedTabOwnerId,
  useAppFixedTabTarget,
} from "@/lib/app-fixed-tab-navigation";

type FetchLike = (
  input: string,
  init?: RequestInit,
) => Promise<Pick<Response, "ok" | "status" | "json">>;

const subscribeToNoComposerSelection = () => () => {};

const getNoComposerSelection = () => null;

export function isAutomationEditRoutePath(pathname: string): boolean {
  return (
    matchPath({ path: AUTOMATION_EDIT_ROUTE_PATH, end: true }, pathname) !==
    null
  );
}

function serializePluginRpcInput(value: unknown): string {
  const ancestors = new Set<object>();

  function assertJson(current: unknown, path: string): void {
    if (
      current === null ||
      typeof current === "string" ||
      typeof current === "boolean"
    ) {
      return;
    }

    if (typeof current === "number") {
      if (!Number.isFinite(current)) {
        throw new Error(`rpc input at ${path} contains a non-finite number`);
      }

      return;
    }

    if (typeof current !== "object") {
      throw new Error(`rpc input at ${path} is not a JSON value`);
    }

    if (ancestors.has(current)) {
      throw new Error(`rpc input at ${path} is cyclic`);
    }

    ancestors.add(current);

    try {
      if (Array.isArray(current)) {
        current.forEach((item, index) => assertJson(item, `${path}[${index}]`));

        return;
      }

      const prototype = Object.getPrototypeOf(current) as object | null;

      if (prototype !== Object.prototype && prototype !== null) {
        throw new Error(`rpc input at ${path} must be a plain JSON object`);
      }

      for (const key of Reflect.ownKeys(current)) {
        if (typeof key === "symbol") {
          throw new Error(`rpc input at ${path} contains a symbol key`);
        }
      }

      for (const [key, child] of Object.entries(current)) {
        assertJson(child, `${path}.${key}`);
      }
    } finally {
      ancestors.delete(current);
    }
  }

  assertJson(value, "$input");

  return JSON.stringify(value);
}

export async function callPluginRpc(
  fetchImpl: FetchLike,
  pluginId: string,
  method: string,
  input?: unknown,
  options?: PluginRpcCallOptions,
): Promise<unknown> {
  return callPluginRpcAttempt(fetchImpl, pluginId, method, input, options, 1);
}

async function callPluginRpcAttempt(
  fetchImpl: FetchLike,
  pluginId: string,
  method: string,
  input: unknown,
  options: PluginRpcCallOptions | undefined,
  attempt: number,
): Promise<unknown> {
  const pageLoad = options?.pageLoad ? options : undefined;
  const controller = pageLoad ? new AbortController() : undefined;

  const timeoutMs =
    pageLoad?.timeoutMs === 10_000 ? 10_000 : PLUGIN_READ_DEADLINE_MS;

  const deadline =
    controller && setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await sendPluginRpc(
      fetchImpl,
      pluginId,
      method,
      input,
      controller?.signal,
    );
  } catch (cause) {
    const status = cause instanceof Error ? Reflect.get(cause, "status") : null;
    const receivedHeaders = typeof status === "number";
    const timedOut = controller?.signal.aborted;

    const retry = timedOut
      ? receivedHeaders
        ? pageLoad?.retryOnBodyTimeout && status >= 200 && status < 300
        : pageLoad?.retryOnHeaderTimeout
      : (pageLoad?.retryOnServiceUnavailable && status === 503) ||
        (pageLoad?.retryOnConnectionError &&
          status === null &&
          cause instanceof TypeError &&
          Reflect.get(cause, "stage") === "transport");

    const stillStarting =
      status === 503 &&
      cause instanceof Error &&
      Reflect.get(cause, "code") === "plugin_starting";

    if (pageLoad && retry && attempt < (stillStarting ? 4 : 2)) {
      return callPluginRpcAttempt(
        fetchImpl,
        pluginId,
        method,
        input,
        pageLoad,
        attempt + 1,
      );
    }

    if (
      stillStarting &&
      pageLoad?.retryOnServiceUnavailable === "resource" &&
      !timedOut
    ) {
      throw new PluginStartupPending(cause.message, { cause });
    }

    if (timedOut) {
      const seconds = timeoutMs / 1000;

      const reason = receivedHeaders
        ? `The response body did not finish within ${seconds} seconds`
        : `The server sent no response within ${seconds} seconds`;

      throw identifyPluginError(
        pluginId,
        method,
        Object.assign(new Error(reason, { cause }), {
          code: "timeout",
          status,
          stage: receivedHeaders ? "response" : "transport",
        }),
        "transport",
      );
    }

    if (
      options &&
      !options.pageLoad &&
      "willRetryOnDisconnect" in options &&
      options.willRetryOnDisconnect &&
      cause instanceof TypeError &&
      Reflect.get(cause, "stage") === "transport" &&
      Reflect.get(cause, "status") === null &&
      Reflect.get(cause, "code") === undefined &&
      isFetchFailureMessage(cause.message)
    )
      throw cause;

    const privateStatus =
      pluginId === AUTOMATIONS_PLUGIN_ID &&
      method === "bot_home_targets" &&
      typeof input === "object" &&
      input !== null &&
      Object.getOwnPropertyDescriptor(input, "statusOnly")?.value === true;

    throw identifyPluginError(
      pluginId,
      method,
      cause,
      "input",
      privateStatus
        ? "private-bot-status"
        : options &&
            !options.pageLoad &&
            "handlesConnectionFailure" in options &&
            options.handlesConnectionFailure
          ? "handled-disconnect"
          : undefined,
    );
  } finally {
    clearTimeout(deadline);
  }
}

async function sendPluginRpc(
  fetchImpl: FetchLike,
  pluginId: string,
  method: string,
  input: unknown,
  signal?: AbortSignal,
): Promise<unknown> {
  const serializedInput = serializePluginRpcInput(input ?? null);

  const response = await fetchImpl(
    `/api/v1/plugins/${encodeURIComponent(pluginId)}/rpc/${encodeURIComponent(method)}`,
    appSurfaceRequestInit({
      method: "POST",
      headers: { "content-type": "application/json" },
      body: serializedInput,
      signal,
    }),
  ).catch((cause) => {
    const error =
      cause instanceof Error
        ? cause
        : new Error("Plugin request failed", { cause });

    Reflect.set(error, "status", null);
    Reflect.set(error, "stage", "transport");

    throw error;
  });

  const body = (await response.json().catch((cause) => {
    const error = new Error("The server returned an unreadable response", {
      cause,
    });

    Reflect.set(error, "status", response.status);
    Reflect.set(error, "stage", response.ok ? "response" : "http");
    Reflect.set(error, "code", "invalid_json");

    throw error;
  })) as {
    ok?: unknown;
    result?: unknown;
    error?: unknown;
  } | null;

  if (!response.ok || body?.ok !== true) {
    const structured =
      typeof body?.error === "object" && body.error !== null
        ? body.error
        : null;

    const message =
      structured !== null &&
      typeof Reflect.get(structured, "message") === "string"
        ? String(Reflect.get(structured, "message"))
        : typeof body?.error === "string"
          ? body.error
          : response.ok
            ? "The response did not contain a successful RPC result"
            : "The server rejected the request";

    const error = new Error(message);

    Reflect.set(error, "status", response.status);
    Reflect.set(error, "stage", response.ok ? "response" : "http");

    if (structured !== null) {
      const code = Reflect.get(structured, "code");
      const issues = Reflect.get(structured, "issues");

      if (typeof code === "string") Reflect.set(error, "code", code);

      if (Array.isArray(issues)) Reflect.set(error, "issues", issues);
    }

    throw error;
  }

  return body.result;
}

export async function fetchPluginSdkSettings(
  fetchImpl: FetchLike,
  pluginId: string,
): Promise<Record<string, string | number | boolean> | null> {
  const response = await fetchImpl(
    `/api/v1/plugins/${encodeURIComponent(pluginId)}/settings`,
  );

  if (!response.ok) return null;

  const body = (await response.json().catch(() => null)) as {
    ok?: unknown;
    values?: unknown;
  } | null;

  if (
    body?.ok !== true ||
    typeof body.values !== "object" ||
    body.values === null
  ) {
    return null;
  }

  const values: Record<string, string | number | boolean> = {};

  for (const [key, value] of Object.entries(body.values)) {
    if (
      typeof value === "string" ||
      (typeof value === "number" && Number.isFinite(value)) ||
      typeof value === "boolean"
    ) {
      values[key] = value;
    }
  }

  return values;
}

export function useRpc<
  Contract extends PluginRpcContract = PluginRpcContract,
>(): PluginRpcClient<Contract> {
  const pluginId = usePluginId();
  const initialLoad = useThreadInitialLoad();
  const pageRefreshActivity = usePageRefreshActivity();
  const [pendingCalls] = useState(() => new Set<() => void>());
  useEffect(
    () => () => {
      for (const finish of pendingCalls) finish();
      pendingCalls.clear();
    },
    [initialLoad, pageRefreshActivity, pendingCalls, pluginId],
  );

  const client = useMemo(
    () => ({
      call: (
        method: string,
        input?: unknown,
        options?: PluginRpcCallOptions,
      ) => {
        const finishInitialLoad =
          initialLoad === null
            ? beginThreadInitialLoad(input)
            : initialLoad.blocksData
              ? initialLoad.begin()
              : null;

        const finishRefresh =
          (initialLoad === null || !initialLoad.blocksData) &&
          pageRefreshActivity !== null
            ? pageRefreshActivity.begin(`plugin-rpc:${pluginId}:${method}`)
            : null;

        const finish = () => {
          finishInitialLoad?.();
          finishRefresh?.();
        };

        pendingCalls.add(finish);

        return callPluginRpc(fetch, pluginId, method, input, options).finally(
          () => {
            pendingCalls.delete(finish);
            finish();
          },
        );
      },
    }),
    [initialLoad, pageRefreshActivity, pendingCalls, pluginId],
  );

  return client as PluginRpcClient<Contract>;
}

export function useThreadWork(threadId: string | null) {
  return (
    useThread(threadId ?? "", { refetchOnMount: false }).data?.work ?? null
  );
}

export const experimental_useThreadBootstrapData =
  function useThreadBootstrapData(
    threadId: string,
    method: string,
  ): ExperimentalThreadBootstrapData {
    const pluginId = usePluginId();
    const route = useRouteState();

    const bootstrap = useThreadPluginBootstrap(threadId, {
      enabled: false,
    });

    if (bootstrap.isError)
      return {
        status: "error",
        message: "Conversation data could not load.",
        updatedAt: bootstrap.errorUpdatedAt,
      };

    if (!bootstrap.data) return { status: "pending" };

    const entry = bootstrap.data.experimental_pluginData?.find(
      (entry) => entry.pluginId === pluginId && entry.method === method,
    );

    if (!entry) return { status: "unavailable" };

    return entry.outcome.ok
      ? {
          status: "ready",
          result: entry.outcome.result,
          updatedAt: bootstrap.dataUpdatedAt,
          current:
            route.threadId === threadId &&
            bootstrap.dataUpdatedAt >= route.entryStartedAt,
        }
      : {
          status: "error",
          message: entry.outcome.error.message,
          updatedAt: bootstrap.dataUpdatedAt,
        };
  };

export function useRealtime(
  channel: string,
  handler: (payload: unknown) => void,
): void {
  const pluginId = usePluginId();
  const handlerRef = useRef(handler);
  useEffect(() => {
    handlerRef.current = handler;
  });
  useEffect(
    () =>
      wsManager.onPluginSignal((signal) => {
        if (signal.pluginId !== pluginId || signal.channel !== channel) return;
        handlerRef.current(signal.payload);
      }),
    [pluginId, channel],
  );
}

export function useRealtimeConnectionState(): PluginRealtimeConnectionState {
  return useServerConnectionState();
}

export function useSettings(): PluginSettingsState {
  const pluginId = usePluginId();

  const query = useQuery({
    queryKey: pluginSdkSettingsQueryKey(pluginId),
    queryFn: () => fetchPluginSdkSettings(fetch, pluginId),
    staleTime: 5 * 60_000,
  });

  useThreadInitialLoadPending(query.isLoading);
  usePageBackgroundRefresh(
    `plugin-settings:${pluginId}`,
    query.isLoading || query.isFetching,
  );

  return {
    values: query.data ?? undefined,
    isLoading: query.isLoading,
  };
}

const EMPTY_PROVIDERS: readonly never[] = [];

export function useProviders(): PluginProvidersState {
  const query = useSystemProviders();
  const providers = query.data;

  return useMemo<PluginProvidersState>(
    () =>
      providers === undefined
        ? {
            status: query.isError ? "error" : "loading",
            providers: EMPTY_PROVIDERS,
          }
        : { status: "ready", providers },
    [providers, query.isError],
  );
}

export function useSdk(): experimental_PluginBrowserSdk {
  const pluginId = usePluginId();
  const queryClient = useQueryClient();

  return getPluginBoundSdk(sdk, pluginId, queryClient);
}

const EMPTY_ENVIRONMENT_PROVIDERS: readonly PluginEnvironmentProvider[] = [];

export function useEnvironmentProviders(): PluginEnvironmentProvidersState {
  const { providers } = useSystemEnvironmentProviders();

  return useMemo<PluginEnvironmentProvidersState>(
    () =>
      providers === undefined
        ? { status: "loading", providers: EMPTY_ENVIRONMENT_PROVIDERS }
        : {
            status: "ready",
            providers: providers.map((provider) => ({
              id: provider.id,
              displayName: provider.displayName,
              description: provider.description,
              icon: provider.icon,
              logoUrl: provider.logoUrl,
              pluginId: provider.pluginId,
              machineProviderId: provider.machineProviderId,
            })),
          },
    [providers],
  );
}

function useExperimentalAppContext(): experimental_AppContext {
  const { projectId, threadId } = useRouteState();

  return useMemo(
    () => ({ projectId: projectId ?? null, threadId: threadId ?? null }),
    [projectId, threadId],
  );
}

function useExperimentalAppNavigate(): experimental_AppNavigate {
  const pluginId = usePluginId();
  const location = useLocation();
  const openThreadPanelHandler = usePluginThreadPanelOpenHandler();
  const fallbackNavigate = useNavigate();
  const routeNavigation = useOptionalRouteNavigation();

  const navigate = useCallback(
    (path: string, options?: NavigateOptions) => {
      if (routeNavigation !== null) {
        routeNavigation.navigate(path, options);

        return;
      }

      void fallbackNavigate(path, options);
    },
    [fallbackNavigate, routeNavigation],
  );

  const navigateImmediately = useCallback(
    (
      path: string,
      options?: { replace?: boolean; state?: NavigateOptions["state"] },
    ) => {
      if (routeNavigation !== null) {
        routeNavigation.navigateImmediately(path, options);

        return;
      }

      void fallbackNavigate(path, options);
    },
    [fallbackNavigate, routeNavigation],
  );

  const appNavigation = useAppNavigationHost();
  const store = useStore();
  const queryClient = useQueryClient();
  const isCompact = useIsCompactViewport();
  const setRootComposeProjectId = useSetRootComposeProjectId();

  const playChatOpenHaptic = useChatOpenHaptic();
  const foregroundReleaseRef = useRef<(() => void) | null>(null);
  const pendingCompactRouteFrameRef = useRef<number | null>(null);
  const cancelPendingOpen = useRef<(() => void) | undefined>(undefined);

  useEffect(() => () => cancelPendingOpen.current?.(), [location.key]);

  useEffect(
    () => () => {
      if (
        pendingCompactRouteFrameRef.current !== null &&
        typeof window !== "undefined" &&
        typeof window.cancelAnimationFrame === "function"
      ) {
        window.cancelAnimationFrame(pendingCompactRouteFrameRef.current);
      }

      pendingCompactRouteFrameRef.current = null;
      foregroundReleaseRef.current?.();
      foregroundReleaseRef.current = null;
    },
    [],
  );

  const navigateThreadRoute = useCallback(
    (routePath: string) => {
      if (
        pendingCompactRouteFrameRef.current !== null &&
        typeof window !== "undefined" &&
        typeof window.cancelAnimationFrame === "function"
      ) {
        window.cancelAnimationFrame(pendingCompactRouteFrameRef.current);
        pendingCompactRouteFrameRef.current = null;
      }

      foregroundReleaseRef.current?.();
      const release = beginForegroundThreadOpen(routePath);
      foregroundReleaseRef.current = release;

      const releaseAfterPaint = () => {
        if (foregroundReleaseRef.current === release) {
          foregroundReleaseRef.current = null;
        }

        release();
      };

      const scheduleReleaseAfterPaint = () => {
        if (
          typeof window !== "undefined" &&
          typeof window.requestAnimationFrame === "function"
        ) {
          window.requestAnimationFrame(releaseAfterPaint);
        } else {
          setTimeout(releaseAfterPaint, 0);
        }
      };

      if (
        isCompact &&
        isCompactSidebarClosePaintPending() &&
        typeof window !== "undefined" &&
        typeof window.requestAnimationFrame === "function"
      ) {
        pendingCompactRouteFrameRef.current = window.requestAnimationFrame(
          () => {
            pendingCompactRouteFrameRef.current = null;
            startTransition(() => {
              navigateImmediately(routePath);
            });
            scheduleReleaseAfterPaint();
          },
        );

        return;
      }

      navigateImmediately(routePath);
      scheduleReleaseAfterPaint();
    },
    [isCompact, navigateImmediately],
  );

  const toThread = useCallback<experimental_AppNavigate["toThread"]>(
    (threadId, options) => {
      if (
        options &&
        "experimental_userInitiated" in options &&
        options.experimental_userInitiated === true
      ) {
        playChatOpenHaptic(threadId);
      }

      void prefetchThreadOpen(queryClient, threadId);
      preloadThreadComposer(threadId);

      const openIntent = options?.open ?? (options?.split ? "beside" : "here");

      const open = (projectId: string | undefined) => {
        if (projectId === undefined) {
          navigateThreadRoute(`/threads/${encodeURIComponent(threadId)}`);

          return;
        }

        store.set(getThreadConversationCollapsedAtom(threadId), false);
        const route = getThreadRoutePath({ projectId, threadId });

        if (openIntent === "beside") {
          openThreadInSplit({
            store,
            navigate,
            projectId,
            threadId,
            isCompact,
          });

          return;
        }

        navigateThreadRoute(route);
      };

      cancelPendingOpen.current?.();
      cancelPendingOpen.current = resolveThreadOpenProject(
        queryClient,
        threadId,
        open,
      );
    },
    [
      isCompact,
      navigate,
      navigateThreadRoute,
      playChatOpenHaptic,
      queryClient,
      store,
    ],
  );

  const experimental_prefetchThreadOpen = useCallback<
    experimental_AppNavigate["experimental_prefetchThreadOpen"]
  >((threadId) => prefetchThreadOpen(queryClient, threadId), [queryClient]);

  const toProject = useCallback(
    (projectId: string) => {
      void navigate(getProjectComposeRoutePath(projectId));
    },
    [navigate],
  );

  const openPluginPanelOrPath = useCallback(
    (
      route: string,
      options?: { replace?: boolean; open?: "here" | "beside" },
    ) => {
      const intent = options?.open ?? "here";
      const content = paneContentForPathname(route);

      if (content !== null && !isCompact && intent === "beside") {
        openPaneContentInSplit({
          store,
          navigate,
          content,
          route,
          enabled: true,
        });

        return;
      }

      void navigate(route, options?.replace ? { replace: true } : undefined);
    },
    [isCompact, navigate, store],
  );

  const toPluginPanel = useCallback<experimental_AppNavigate["toPluginPanel"]>(
    (path, options) => {
      const panel = { pluginId, path };

      const route =
        isStateMachinesPanel(panel) &&
        hasWorkflowsPanel(getPluginSlotSnapshot().navPanels)
          ? getStateMachinesPanelPath(options?.subPath)
          : getPluginPanelRoutePath({ ...panel, subPath: options?.subPath });

      openPluginPanelOrPath(route, options);
    },
    [openPluginPanelOrPath, pluginId],
  );

  const toCompose = useCallback<experimental_AppNavigate["toCompose"]>(
    (options) => {
      const replacesAutomationEditRoute =
        pluginId === AUTOMATIONS_PLUGIN_ID &&
        isAutomationEditRoutePath(location.pathname);

      if (options?.projectId !== undefined) {
        setRootComposeProjectId(options.projectId);
      }

      const hostId = options?.hostId?.trim() ?? "";
      void navigate(getRootComposeRoutePath(), {
        ...(replacesAutomationEditRoute ? { replace: true } : {}),
        state: {
          focusPrompt: options?.focusPrompt ?? false,
          initialPrompt: options?.initialPrompt ?? "",
          ...(options?.placement !== undefined
            ? { placement: options.placement }
            : {}),
          ...(options?.environmentId !== undefined
            ? { reuseEnvironmentId: options.environmentId }
            : {}),
          ...(hostId.length > 0 ? { newEnvironmentHostId: hostId } : {}),
          ...(replacesAutomationEditRoute
            ? { replaceInitialPrompt: true }
            : {}),
        },
      });
    },
    [location.pathname, navigate, pluginId, setRootComposeProjectId],
  );

  const openThreadPanel = useCallback<
    experimental_AppNavigate["openThreadPanel"]
  >(
    (options) => openThreadPanelHandler?.({ ...options, pluginId }) ?? false,
    [openThreadPanelHandler, pluginId],
  );

  const openUrl = useCallback<experimental_AppNavigate["openUrl"]>(
    (url) => appNavigation.openUrl({ url }),
    [appNavigation],
  );

  const experimental_navigateToPath = useCallback<
    NonNullable<experimental_AppNavigate["experimental_navigateToPath"]>
  >(
    (path, options) => {
      if (!/^\/(?!\/)[^\\\r\n]*$/u.test(path)) return;
      openPluginPanelOrPath(path, options);
    },
    [openPluginPanelOrPath],
  );

  const experimental_openFilePreview = useCallback<
    experimental_AppNavigate["experimental_openFilePreview"]
  >(
    (options) => {
      const normalized = normalizeExperimentalFileOpenOptions(options);

      return normalized !== null && appNavigation.openFilePreview(normalized);
    },
    [appNavigation],
  );

  const experimental_openFileExternally = useCallback<
    experimental_AppNavigate["experimental_openFileExternally"]
  >(
    (options) => {
      const normalized = normalizeExperimentalFileOpenOptions(options);

      return (
        normalized !== null && appNavigation.openFileExternally(normalized)
      );
    },
    [appNavigation],
  );

  const experimental_openTerminal = useCallback<
    experimental_AppNavigate["experimental_openTerminal"]
  >(
    async ({ terminalId }) => {
      const session = await sdk.terminals
        .get({ terminalId })
        .catch((error: unknown) => {
          if (error instanceof OmnyoHttpError && error.status === 404)
            return null;
          throw error;
        });

      return session !== null && appNavigation.openTerminal(session);
    },
    [appNavigation],
  );

  return useMemo<experimental_AppNavigate>(
    () => ({
      toThread,
      experimental_prefetchThreadOpen,
      toProject,
      experimental_openProjectCreator: appNavigation.openProjectCreator,
      toPluginPanel,
      toCompose,
      openThreadPanel,
      experimental_navigateToPath,
      experimental_openFileExternally,
      experimental_openFilePreview,
      experimental_openTerminal,
      openUrl,
    }),
    [
      toThread,
      experimental_prefetchThreadOpen,
      toProject,
      appNavigation.openProjectCreator,
      toPluginPanel,
      toCompose,
      openThreadPanel,
      experimental_navigateToPath,
      experimental_openFileExternally,
      experimental_openFilePreview,
      experimental_openTerminal,
      openUrl,
    ],
  );
}

function useExperimentalAppPanel(): ExperimentalAppPanel {
  const pluginId = usePluginId();
  const appNavigation = useAppNavigationHost();

  const openFixedTab = useCallback<ExperimentalAppPanel["openFixedTab"]>(
    (options) => {
      const targetResult =
        options.target === undefined
          ? null
          : jsonValueSchema.safeParse(options.target);

      if (targetResult !== null && !targetResult.success) return false;

      return appNavigation.openFixedTab({
        surface: options.surface,
        tab: {
          ownerId: getPluginFixedTabOwnerId(pluginId, options.tab.panelId),
          tabId: options.tab.id,
        },
        ...(targetResult?.success === true
          ? { target: targetResult.data }
          : {}),
      });
    },
    [appNavigation, pluginId],
  );

  return useMemo(() => ({ openFixedTab }), [openFixedTab]);
}

function useExperimentalFixedTabTarget<Target extends JsonValue>(
  tab: ExperimentalPluginFixedTabReference<Target>,
): ExperimentalFixedTabTargetState<Target> | null {
  const pluginId = usePluginId();

  const state = useAppFixedTabTarget(
    getPluginFixedTabOwnerId(pluginId, tab.panelId),
    tab.id,
  );

  if (state === null || tab.experimental_target === undefined) return null;

  try {
    if (!tab.experimental_target.validate(state.target)) return null;
  } catch {
    return null;
  }

  return {
    clear: state.clear,
    sequence: state.sequence,
    target: state.target,
  };
}

function useExperimentalActionHistory(): ExperimentalActionHistory {
  const history = useActionHistory();
  useSyncExternalStore(
    history.subscribe,
    history.getVersion,
    history.getVersion,
  );
  const { canUndo, canRedo } = history;

  return useMemo(
    () => ({
      record: (entry) => history.record(entry),
      undo: () => replayStep(history, "undo"),
      redo: () => replayStep(history, "redo"),
      canUndo,
      canRedo,
    }),
    [history, canUndo, canRedo],
  );
}

export {
  useExperimentalActionHistory as experimental_useActionHistory,
  useExperimentalAppContext as experimental_useAppContext,
  useVisibleAppContext as experimental_useVisibleAppContext,
  useExperimentalAppNavigate as experimental_useAppNavigate,
  useExperimentalAppPanel as experimental_useAppPanel,
  useExperimentalFixedTabTarget as experimental_useFixedTabTarget,
};

function createComposerScopeOwnership(scopeKey: string) {
  let active = true;

  return {
    scopeKey,
    activate() {
      active = true;
    },
    invalidate() {
      active = false;
    },
    isActive() {
      return active;
    },
  };
}

let composerVisualOwnerSequence = 0;

type ComposerInputLockListener = () => void;

type ComposerInputLockOwner = string | symbol;

const inputLocksByStorageKey = new Map<
  string,
  Map<ComposerInputLockOwner, string>
>();

const inputLockListeners = createKeyedListeners<string>();

export function getComposerInputLock(storageKey: string | null): boolean {
  if (storageKey === null) return false;

  return (inputLocksByStorageKey.get(storageKey)?.size ?? 0) > 0;
}

function setComposerInputLock(
  storageKey: string | null,
  pluginId: string,
  locked: boolean,
  owner: ComposerInputLockOwner,
): void {
  if (storageKey === null) return;
  const wasLocked = getComposerInputLock(storageKey);
  let owners = inputLocksByStorageKey.get(storageKey);

  if (locked) {
    if (!owners) {
      owners = new Map();
      inputLocksByStorageKey.set(storageKey, owners);
    }

    owners.set(owner, pluginId);
  } else {
    owners?.delete(owner);

    if (owners?.size === 0) inputLocksByStorageKey.delete(storageKey);
  }

  if (getComposerInputLock(storageKey) !== wasLocked) {
    inputLockListeners.notify(storageKey);
  }
}

function subscribeComposerInputLock(
  storageKey: string | null,
  listener: ComposerInputLockListener,
): () => void {
  if (storageKey === null) return () => {};

  return inputLockListeners.subscribe(storageKey, listener);
}

export function useComposerInputLock(storageKey: string | null): boolean {
  const subscribe = useCallback(
    (listener: ComposerInputLockListener) =>
      subscribeComposerInputLock(storageKey, listener),
    [storageKey],
  );

  const getSnapshot = useCallback(
    () => getComposerInputLock(storageKey),
    [storageKey],
  );

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

type ComposerDraftSource = Pick<
  PromptDraftController,
  "getCurrent" | "subscribe"
>;

function useComposerDraftSource(
  composerHost: PluginComposerHost | null,
  routeDraft: PromptDraftController,
): ComposerDraftSource {
  const hostGetCurrent = composerHost?.getCurrent;
  const hostSubscribe = composerHost?.subscribeDraft;

  return useMemo(
    () =>
      hostGetCurrent !== undefined && hostSubscribe !== undefined
        ? { getCurrent: hostGetCurrent, subscribe: hostSubscribe }
        : routeDraft,
    [hostGetCurrent, hostSubscribe, routeDraft],
  );
}

function useComposerHandle(): {
  composer: PluginComposerApi;
  subscribeChanges: (listener: () => void) => () => void;
} {
  const pluginId = usePluginId();
  const slotOwnershipRegistry = useContext(PluginSlotOwnershipContext);
  const composerHost = usePluginComposerHost();
  const tracksDraft = useRef(false);
  const tracksSelection = useRef(false);
  const { projectId, threadId } = useRouteState();

  const routeScope: PromptDraftScope = useMemo(
    () =>
      threadId !== undefined && projectId !== undefined
        ? { kind: "thread", projectId, threadId }
        : { kind: "new-thread" },
    [projectId, threadId],
  );

  const routeDraft = usePromptDraftController(routeScope);
  const draftSource = useComposerDraftSource(composerHost, routeDraft);

  const draftSnapshot = useCallback(
    () => (tracksDraft.current ? draftSource.getCurrent() : null),
    [draftSource],
  );

  useSyncExternalStore(draftSource.subscribe, draftSnapshot, draftSnapshot);

  const selectionSnapshot = useCallback(
    () =>
      tracksSelection.current ? (composerHost?.getSelection?.() ?? null) : null,
    [composerHost],
  );

  useSyncExternalStore(
    composerHost?.subscribeSelection ?? subscribeToNoComposerSelection,
    selectionSnapshot,
    getNoComposerSelection,
  );
  const textEffectKey = composerHost?.textEffectKey ?? routeDraft.storageKey;
  useComposerEditorBridge(textEffectKey);

  const composerScope = composerHost?.scope;

  const scope: PluginComposerScope = useMemo(
    () =>
      composerScope ??
      (threadId !== undefined
        ? { kind: "thread", threadId }
        : { kind: "new-thread", projectId: projectId ?? null }),
    [composerScope, projectId, threadId],
  );

  const scopeOwnershipKey = [
    pluginId,
    composerScopeIdentity(scope),
    textEffectKey,
  ].join("\u0000");

  const scopeOwnership = useMemo(
    () => createComposerScopeOwnership(scopeOwnershipKey),
    [scopeOwnershipKey],
  );

  const { visualStateOwner, visualStateOwnerOrder } = useMemo(
    () => ({
      visualStateOwner: Symbol(`${pluginId}:${scopeOwnershipKey}`),
      visualStateOwnerOrder: composerVisualOwnerSequence++,
    }),
    [pluginId, scopeOwnershipKey],
  );

  const releaseVisualState = useCallback(() => {
    scopeOwnership.invalidate();
    setComposerTextEffect(textEffectKey, pluginId, null, visualStateOwner);
    setComposerInputLock(textEffectKey, pluginId, false, visualStateOwner);
    setComposerSuggestion(
      textEffectKey,
      pluginId,
      null,
      visualStateOwner,
      visualStateOwnerOrder,
    );
  }, [
    pluginId,
    scopeOwnership,
    textEffectKey,
    visualStateOwner,
    visualStateOwnerOrder,
  ]);

  const registerVisualStateOwner = useCallback(() => {
    slotOwnershipRegistry?.register(visualStateOwner, releaseVisualState);
  }, [releaseVisualState, slotOwnershipRegistry, visualStateOwner]);

  const setTextEffect = useCallback(
    (effect: PluginComposerTextEffect | null) => {
      if (!scopeOwnership.isActive()) return;

      if (effect !== null) registerVisualStateOwner();
      setComposerTextEffect(
        textEffectKey,
        pluginId,
        effect,
        visualStateOwner,
        visualStateOwnerOrder,
      );
    },
    [
      pluginId,
      registerVisualStateOwner,
      scopeOwnership,
      textEffectKey,
      visualStateOwner,
      visualStateOwnerOrder,
    ],
  );

  const setInputLock = useCallback(
    (locked: boolean) => {
      if (!scopeOwnership.isActive()) return;

      if (locked) registerVisualStateOwner();
      setComposerInputLock(textEffectKey, pluginId, locked, visualStateOwner);
    },
    [
      pluginId,
      registerVisualStateOwner,
      scopeOwnership,
      textEffectKey,
      visualStateOwner,
    ],
  );

  const setSuggestion = useCallback(
    (suggestion: ExperimentalComposerSuggestion | null) => {
      const parsed =
        suggestion === null ? null : parseComposerSuggestion(suggestion);

      if (!scopeOwnership.isActive()) return;

      if (parsed !== null) registerVisualStateOwner();
      setComposerSuggestion(
        textEffectKey,
        pluginId,
        parsed,
        visualStateOwner,
        visualStateOwnerOrder,
      );
    },
    [
      pluginId,
      registerVisualStateOwner,
      scopeOwnership,
      textEffectKey,
      visualStateOwner,
      visualStateOwnerOrder,
    ],
  );

  useEffect(() => {
    scopeOwnership.activate();

    return () => {
      releaseVisualState();
      slotOwnershipRegistry?.unregister(visualStateOwner);
    };
  }, [
    releaseVisualState,
    scopeOwnership,
    slotOwnershipRegistry,
    visualStateOwner,
  ]);

  const submissionSubscriptions = useRef(new Set<() => void>());
  useEffect(
    () => () => {
      for (const unsubscribe of submissionSubscriptions.current) unsubscribe();
      submissionSubscriptions.current.clear();
    },
    [],
  );

  const onSubmitted = useCallback(
    (listener: (draft?: ComposerDraftSnapshot) => void) => {
      const unsubscribe = subscribeComposerSubmitted(scope, listener);
      submissionSubscriptions.current.add(unsubscribe);

      return () => {
        unsubscribe();
        submissionSubscriptions.current.delete(unsubscribe);
      };
    },
    [scope],
  );

  const source = useMemo<ComposerSource>(
    () =>
      composerHost ?? {
        scope,
        textEffectKey: routeDraft.storageKey,
        getCurrent: routeDraft.getCurrent,
        setDraft: routeDraft.setDraft,
        focus: () => requestComposerFocus(routeDraft.storageKey),
      },
    [
      composerHost,
      routeDraft.getCurrent,
      routeDraft.setDraft,
      routeDraft.storageKey,
      scope,
    ],
  );

  const controller = useMemo(
    () =>
      composerHandleController(pluginId, source, {
        setTextEffect,
        setInputLock,
        setSuggestion,
        onSubmitted,
      }),
    [onSubmitted, pluginId, setInputLock, setSuggestion, setTextEffect, source],
  );

  const [binding, setBinding] = useState(() =>
    createComposerHandleBinding(textEffectKey, controller),
  );

  let currentBinding = binding;

  if (binding.key !== textEffectKey) {
    currentBinding = createComposerHandleBinding(textEffectKey, controller);
    setBinding(currentBinding);
  }

  currentBinding.update(controller);

  const composer = useMemo(
    () =>
      new Proxy(currentBinding.handle, {
        get(target, property, receiver) {
          if (
            property === "text" ||
            property === "draft" ||
            property === "isEmpty" ||
            property === "attachmentCount"
          ) {
            tracksDraft.current = true;
          }

          if (property === "selection") {
            tracksSelection.current = true;
          }

          return Reflect.get(target, property, receiver);
        },
      }),
    [currentBinding],
  );

  const subscribeDraft = draftSource.subscribe;
  const subscribeSelection = composerHost?.subscribeSelection;

  const subscribeChanges = useCallback(
    (listener: () => void) => {
      const unsubscribes = [
        subscribeDraft(listener),
        ...(subscribeSelection === undefined
          ? []
          : [subscribeSelection(listener)]),
        subscribeComposerEditorBridge(textEffectKey, listener),
      ];

      return () => {
        for (const unsubscribe of unsubscribes) unsubscribe();
      };
    },
    [subscribeDraft, subscribeSelection, textEffectKey],
  );

  return { composer, subscribeChanges };
}

export function useComposer(): PluginComposerApi {
  return useComposerHandle().composer;
}

export function useComposerDerivedValue<T>(
  read: (composer: PluginComposerApi) => T,
): { composer: PluginComposerApi; value: T } {
  const { composer, subscribeChanges } = useComposerHandle();
  const getSnapshot = () => read(composer);

  return {
    composer,
    value: useSyncExternalStore(subscribeChanges, getSnapshot, getSnapshot),
  };
}

function createComposerDraftsStore(hosts: readonly PluginComposerHost[]) {
  let snapshot = hosts.map((host) => host.getCurrent());
  let selections = hosts.map((host) => host.getSelection?.() ?? null);

  return {
    subscribe(listener: () => void): () => void {
      const unsubscribes = hosts.flatMap((host) => [
        host.subscribeDraft(listener),
        ...(host.subscribeSelection === undefined
          ? []
          : [host.subscribeSelection(listener)]),
      ]);

      return () => {
        for (const unsubscribe of unsubscribes) unsubscribe();
      };
    },
    getSnapshot() {
      const next = hosts.map((host) => host.getCurrent());
      const nextSelections = hosts.map((host) => host.getSelection?.() ?? null);

      if (
        next.some((draft, index) => draft !== snapshot[index]) ||
        nextSelections.some(
          (selection, index) => selection !== selections[index],
        )
      ) {
        snapshot = next;
        selections = nextSelections;
      }

      return snapshot;
    },
  };
}

export function useComposers(): readonly PluginComposerApi[] {
  const pluginId = usePluginId();

  const bridges = useSyncExternalStore(
    subscribeComposerEditorBridges,
    getComposerEditorBridges,
    getComposerEditorBridges,
  );

  const hosts = useMemo(
    () =>
      bridges
        .filter((bridge) => bridge.pluginCustomizable)
        .map((bridge) => bridge.host),
    [bridges],
  );

  const draftsStore = useMemo(() => createComposerDraftsStore(hosts), [hosts]);
  useSyncExternalStore(
    draftsStore.subscribe,
    draftsStore.getSnapshot,
    draftsStore.getSnapshot,
  );

  return useMemo(
    () => listedComposerHandles(pluginId, hosts),
    [hosts, pluginId],
  );
}
