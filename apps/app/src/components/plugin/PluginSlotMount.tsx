import { QueryClientContext, type QueryClient } from "@tanstack/react-query";
import { recordPluginCrash } from "@/lib/plugin-crash-log";
import { Component, useRef, type ErrorInfo, type ReactNode } from "react";
import { identifyPluginError } from "@/lib/plugin-request-error";
import { useThreadInitialLoad } from "@/components/thread/ThreadInitialLoad";
import { LoadError } from "@omnyo/shared-ui/load-error";
import { Badge } from "@omnyo/shared-ui/badge";
import { useRouteAnchorDelegate } from "@/components/ui/app-route-anchor";
import {
  getPluginCssFailure,
  retryPluginCss,
  usePluginCss,
  usePluginCssStatus,
} from "@/lib/plugin-css";
import {
  PluginContext,
  PluginSlotOwnershipContext,
  type PluginSlotOwnershipRegistry,
} from "./plugin-context";

const crashedSlotInstances = new Map<
  string,
  { resetKey: string | undefined; error?: Error; thrown?: Error }
>();

/** What a slot shows when its plugin crashed; a function receives the thrown error. */
type SlotCrashFallback = ReactNode | ((thrown: Error | undefined) => ReactNode);

function isSlotInstanceCrashed(
  instanceKey: string,
  resetKey: string | undefined,
): boolean {
  return (
    crashedSlotInstances.has(instanceKey) &&
    crashedSlotInstances.get(instanceKey)?.resetKey === resetKey
  );
}

const ownedStateReleasesBySlotInstance = new Map<
  string,
  Map<symbol, () => void>
>();

function registerSlotOwnedState(
  instanceKey: string,
  owner: symbol,
  release: () => void,
): void {
  let releases = ownedStateReleasesBySlotInstance.get(instanceKey);

  if (!releases) {
    releases = new Map();
    ownedStateReleasesBySlotInstance.set(instanceKey, releases);
  }

  releases.set(owner, release);
}

function unregisterSlotOwnedState(instanceKey: string, owner: symbol): void {
  const releases = ownedStateReleasesBySlotInstance.get(instanceKey);
  releases?.delete(owner);

  if (releases?.size === 0) {
    ownedStateReleasesBySlotInstance.delete(instanceKey);
  }
}

function releaseSlotInstanceOwnedState(instanceKey: string): void {
  const releases = [
    ...(ownedStateReleasesBySlotInstance.get(instanceKey)?.values() ?? []),
  ];

  ownedStateReleasesBySlotInstance.delete(instanceKey);

  for (const release of releases) release();
}

function pluginSlotInstanceKey(
  pluginId: string,
  slotKind: string,
  slotId: string,
  instanceId?: string,
): string {
  const base = `${pluginId}/${slotKind}/${slotId}`;

  return instanceId === undefined ? base : `${base}/${instanceId}`;
}

export function resetCrashedPluginSlots(pluginId: string): void {
  const prefix = `${pluginId}/`;

  for (const key of [...crashedSlotInstances.keys()]) {
    if (key.startsWith(prefix)) crashedSlotInstances.delete(key);
  }
}

export function resetAllCrashedPluginSlotsForTest(): void {
  crashedSlotInstances.clear();
}

function CrashedPluginChip({ pluginId }: { pluginId: string }) {
  return (
    <Badge variant="outline" className="text-muted-foreground">
      plugin {pluginId} crashed
    </Badge>
  );
}

interface PluginSlotBoundaryProps {
  pluginId: string;
  slotKind: string;
  page: boolean;
  appOverlay?: { slotId: string; bundleHash: string | undefined };
  instanceKey: string;
  children: ReactNode;
  fallback?: SlotCrashFallback;
  resetKey?: string;
  onCrash?: (pluginId: string, thrown: Error) => void;
}

interface PluginSlotBoundaryState {
  crashed: boolean;
  resetKey: string | undefined;
  thrown?: Error | undefined;
}

class PluginSlotBoundary extends Component<
  PluginSlotBoundaryProps,
  PluginSlotBoundaryState
> {
  static override contextType = QueryClientContext;
  declare context: QueryClient | undefined;

  private readonly ownedStateReleases = new Map<symbol, () => void>();

  private readonly ownershipRegistry: PluginSlotOwnershipRegistry = {
    register: (owner, release) => {
      this.ownedStateReleases.set(owner, release);
      registerSlotOwnedState(this.props.instanceKey, owner, release);
    },
    unregister: (owner) => {
      this.ownedStateReleases.delete(owner);
      unregisterSlotOwnedState(this.props.instanceKey, owner);
    },
  };

  constructor(props: PluginSlotBoundaryProps) {
    super(props);
    this.state = {
      crashed: isSlotInstanceCrashed(props.instanceKey, props.resetKey),
      resetKey: props.resetKey,
      thrown: crashedSlotInstances.get(props.instanceKey)?.thrown,
    };
  }

  static getDerivedStateFromError(
    thrown: Error,
  ): Pick<PluginSlotBoundaryState, "crashed" | "thrown"> {
    return { crashed: true, thrown };
  }

  static getDerivedStateFromProps(
    props: PluginSlotBoundaryProps,
    state: PluginSlotBoundaryState,
  ): PluginSlotBoundaryState | null {
    if (props.resetKey === state.resetKey) {
      return null;
    }

    return {
      crashed: isSlotInstanceCrashed(props.instanceKey, props.resetKey),
      resetKey: props.resetKey,
      thrown: crashedSlotInstances.get(props.instanceKey)?.thrown,
    };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    releaseSlotInstanceOwnedState(this.props.instanceKey);
    this.ownedStateReleases.clear();

    const failure = this.props.page
      ? identifyPluginError(this.props.pluginId, "render", error, "render")
      : undefined;

    crashedSlotInstances.set(this.props.instanceKey, {
      resetKey: this.props.resetKey,
      thrown: error,
      ...(failure && { error: failure }),
    });

    recordPluginCrash(
      this.context,
      this.props.pluginId,
      this.props.slotKind,
      error,
      failure?.errorId,
    );

    if (failure) this.forceUpdate();
    console.warn(
      this.props.resetKey === undefined
        ? `[plugin:${this.props.pluginId}] slot "${this.props.instanceKey}" crashed and is disabled for this session: ${error.message}`
        : `[plugin:${this.props.pluginId}] slot "${this.props.instanceKey}" crashed and is disabled until its input changes: ${error.message}`,
      info.componentStack,
    );

    try {
      this.props.onCrash?.(this.props.pluginId, error);
    } catch (notifyError) {
      console.warn(
        `[plugin:${this.props.pluginId}] slot crash notifier failed`,
        notifyError,
      );
    }
  }

  override componentWillUnmount(): void {
    this.releaseOwnedState();
  }

  private releaseOwnedState(): void {
    const entries = [...this.ownedStateReleases.entries()];
    this.ownedStateReleases.clear();

    for (const [owner, release] of entries) {
      unregisterSlotOwnedState(this.props.instanceKey, owner);
      release();
    }
  }

  override render(): ReactNode {
    if (
      this.state.crashed ||
      isSlotInstanceCrashed(this.props.instanceKey, this.props.resetKey)
    ) {
      const failure = crashedSlotInstances.get(this.props.instanceKey)?.error;

      if (this.props.page && failure) {
        return (
          <LoadError
            className="m-3"
            title="Couldn't display this panel"
            message={failure.message}
            retryLabel="Retry panel"
            onRetry={() => {
              crashedSlotInstances.delete(this.props.instanceKey);
              this.setState({ crashed: false });
            }}
          />
        );
      }

      const { fallback } = this.props;

      if (fallback === undefined) {
        return <CrashedPluginChip pluginId={this.props.pluginId} />;
      }

      return typeof fallback === "function"
        ? fallback(
            this.state.thrown ??
              crashedSlotInstances.get(this.props.instanceKey)?.thrown,
          )
        : fallback;
    }

    return (
      <PluginSlotOwnershipContext.Provider value={this.ownershipRegistry}>
        {this.props.children}
      </PluginSlotOwnershipContext.Provider>
    );
  }
}

export function isPluginPageBoundary(boundary: unknown): boolean {
  return boundary instanceof PluginSlotBoundary && boundary.props.page;
}

export function readAppOverlayCrashContext(boundary: unknown) {
  if (!(boundary instanceof PluginSlotBoundary)) return undefined;

  const { pluginId, appOverlay } = boundary.props;

  return appOverlay === undefined ? undefined : { pluginId, ...appOverlay };
}

interface PluginSlotMountProps {
  inline?: boolean;
  pluginId: string;
  slotKind: string;
  slotId: string;
  appOverlayBundleHash?: string | undefined;
  children: ReactNode;
  crashFallback?: SlotCrashFallback;
  crashResetKey?: string;
  instanceId?: string;
  onCrash?: (pluginId: string, thrown: Error) => void;
  pendingFallback?: ReactNode;
}

export function PluginSlotMount({
  inline = false,
  pluginId,
  slotKind,
  slotId,
  appOverlayBundleHash,
  children,
  crashFallback,
  crashResetKey,
  instanceId,
  onCrash,
  pendingFallback = null,
}: PluginSlotMountProps) {
  const Root = inline ? "span" : "div";
  const rootRef = useRef<HTMLDivElement | null>(null);
  const onRouteAnchorClick = useRouteAnchorDelegate();
  usePluginCss(pluginId, {
    deferUntilContent: slotKind === "appOverlay",
    rootRef,
  });
  const cssStatus = usePluginCssStatus(pluginId);
  const initialLoad = useThreadInitialLoad();

  const isPage =
    slotKind === "navPanel" ||
    slotKind === "navPanelFixedTab" ||
    slotKind === "navPanelSidebar";

  const loadBehindShell =
    slotKind === "settingsSection" &&
    initialLoad !== null &&
    !initialLoad.isRevealed();

  const stylesError =
    cssStatus === "failed" && (isPage || crashFallback !== null) ? (
      <LoadError
        className="m-2"
        title="Panel styles unavailable"
        message={
          getPluginCssFailure(pluginId)?.message ??
          "The stylesheet could not be loaded."
        }
        retryLabel={`Retry ${pluginId} styles`}
        onRetry={() => retryPluginCss(pluginId)}
      />
    ) : null;

  if (cssStatus === "failed" && !isPage) {
    if (!inline) return stylesError;

    return typeof crashFallback === "string" ? crashFallback : null;
  }

  return (
    <PluginContext.Provider value={pluginId}>
      {stylesError}
      <PluginSlotBoundary
        page={isPage}
        slotKind={slotKind}
        pluginId={pluginId}
        {...(slotKind === "appOverlay"
          ? { appOverlay: { slotId, bundleHash: appOverlayBundleHash } }
          : {})}
        instanceKey={pluginSlotInstanceKey(
          pluginId,
          slotKind,
          slotId,
          instanceId,
        )}
        fallback={crashFallback}
        {...(crashResetKey === undefined ? {} : { resetKey: crashResetKey })}
        {...(onCrash ? { onCrash } : {})}
      >
        <Root
          ref={inline ? undefined : rootRef}
          data-omnyo-plugin-root=""
          data-omnyo-plugin={pluginId}
          data-omnyo-plugin-slot-id={slotId}
          data-web-interface-refresh-blocked={
            slotKind === "navPanel" ||
            slotKind === "navPanelFixedTab" ||
            slotKind === "settingsSection"
              ? ""
              : undefined
          }
          className="contents"
          onClick={onRouteAnchorClick}
        >
          {isPage || cssStatus === "ready" || loadBehindShell
            ? children
            : pendingFallback}
        </Root>
      </PluginSlotBoundary>
    </PluginContext.Provider>
  );
}
