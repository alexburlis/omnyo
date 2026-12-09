import { Component, type ErrorInfo, type ReactNode } from "react";
import { identifyPluginError } from "@/lib/plugin-request-error";
import { useThreadInitialLoad } from "@/components/thread/ThreadInitialLoad";
import { Pill } from "@omnyo/shared-ui/pill";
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
  { resetKey: string | undefined; error?: Error }
>();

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
    <Pill variant="outline" className="text-muted-foreground">
      plugin {pluginId} crashed
    </Pill>
  );
}

interface PluginSlotBoundaryProps {
  pluginId: string;
  page: boolean;
  appOverlay?: { slotId: string; bundleHash: string | undefined };
  instanceKey: string;
  children: ReactNode;
  fallback?: ReactNode;
  resetKey?: string;
  onCrash?: (pluginId: string) => void;
}

interface PluginSlotBoundaryState {
  crashed: boolean;
  resetKey: string | undefined;
}

class PluginSlotBoundary extends Component<
  PluginSlotBoundaryProps,
  PluginSlotBoundaryState
> {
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
    };
  }

  static getDerivedStateFromError(): Pick<PluginSlotBoundaryState, "crashed"> {
    return { crashed: true };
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
      ...(failure && { error: failure }),
    });

    if (failure) this.forceUpdate();
    console.warn(
      this.props.resetKey === undefined
        ? `[plugin:${this.props.pluginId}] slot "${this.props.instanceKey}" crashed and is disabled for this session: ${error.message}`
        : `[plugin:${this.props.pluginId}] slot "${this.props.instanceKey}" crashed and is disabled until its input changes: ${error.message}`,
      info.componentStack,
    );

    try {
      this.props.onCrash?.(this.props.pluginId);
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
          <div role="alert" className="p-4 text-sm">
            <p>{failure.message}</p>
            <button
              type="button"
              onClick={() => {
                crashedSlotInstances.delete(this.props.instanceKey);
                this.setState({ crashed: false });
              }}
            >
              Retry panel
            </button>
          </div>
        );
      }

      return this.props.fallback === undefined ? (
        <CrashedPluginChip pluginId={this.props.pluginId} />
      ) : (
        this.props.fallback
      );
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
  pluginId: string;
  slotKind: string;
  slotId: string;
  appOverlayBundleHash?: string | undefined;
  children: ReactNode;
  crashFallback?: ReactNode;
  crashResetKey?: string;
  instanceId?: string;
  onCrash?: (pluginId: string) => void;
  pendingFallback?: ReactNode;
}

export function PluginSlotMount({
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
  const onRouteAnchorClick = useRouteAnchorDelegate();
  usePluginCss(pluginId);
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
      <div role="alert" className="px-2 py-1 text-xs text-muted-foreground">
        <span>{getPluginCssFailure(pluginId)?.message}</span>
        <button
          type="button"
          className="inline-flex min-h-7 cursor-pointer items-center rounded-md px-2 hover:bg-state-hover hover:text-foreground"
          onClick={() => retryPluginCss(pluginId)}
        >
          Retry {pluginId} styles
        </button>
      </div>
    ) : null;

  if (cssStatus === "failed" && !isPage) return stylesError;

  return (
    <PluginContext.Provider value={pluginId}>
      {stylesError}
      <PluginSlotBoundary
        page={isPage}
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
        <div
          data-omnyo-plugin-root=""
          data-omnyo-plugin={pluginId}
          data-omnyo-plugin-slot-id={slotId}
          className="contents"
          onClick={onRouteAnchorClick}
        >
          {isPage || cssStatus === "ready" || loadBehindShell
            ? children
            : pendingFallback}
        </div>
      </PluginSlotBoundary>
    </PluginContext.Provider>
  );
}
