import {
  downloadSplit,
  isSplitModuleFetchFailure,
  recordSplitDownloadFailure,
  recordSplitImportFailure,
  splitImportAssetName,
  trackCriticalLoad,
  type SplitDownloadFailure,
} from "./split-load";
import { Button } from "@omnyo/shared-ui/button";
import { EmptyStateBlock } from "@omnyo/shared-ui/empty-state";
import {
  Component,
  lazy,
  Suspense,
  useState,
  useSyncExternalStore,
  type ComponentType,
  type ReactNode,
} from "react";

type FailureProps = { retry: () => void; error?: Error };

export function SplitLoadFailure({ retry, error }: FailureProps) {
  const needsReload =
    isSplitModuleFetchFailure(error) ||
    (error instanceof SplitDownloadError &&
      isSplitModuleFetchFailure(error.cause));

  return (
    <div role="alert">
      <EmptyStateBlock
        className="px-4 py-6"
        icon="AlertCircle"
        tone="error"
        title="This part of Omnyo didn’t load"
        description={
          needsReload
            ? "Omnyo may have been updated since this window opened."
            : undefined
        }
        actions={
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={needsReload ? () => window.location.reload() : retry}
          >
            {needsReload ? "Reload Omnyo" : "Try again"}
          </Button>
        }
      />
    </div>
  );
}

interface SplitErrorBoundaryState {
  error: Error | null;
}

class SplitErrorBoundary extends Component<
  { children: ReactNode; fallback: (error: Error) => ReactNode },
  SplitErrorBoundaryState
> {
  override state: SplitErrorBoundaryState = { error: null };

  static getDerivedStateFromError(cause: unknown) {
    return { error: cause instanceof Error ? cause : new Error(String(cause)) };
  }

  override render() {
    return this.state.error
      ? this.props.fallback(this.state.error)
      : this.props.children;
  }
}

const DOWNLOAD_RETRY_DELAYS = [500, 1500];

const RECOVERY_IMPORT_TIMEOUT_MS = 10_000;

class SplitDownloadError extends Error {
  constructor(
    id: string,
    failure: SplitDownloadFailure,
    attempts: number,
    options?: ErrorOptions,
  ) {
    const reason =
      failure.kind === "http"
        ? `HTTP ${failure.status}`
        : failure.kind === "timeout"
          ? "timeout"
          : "network failure";

    super(
      `Could not download the ${id} feature (${reason} after ${attempts} attempts)`,
      options,
    );
    this.name = "SplitDownloadError";
    recordSplitDownloadFailure(this, failure, attempts);
  }
}

class SplitRecoveryImportError extends SplitDownloadError {}

async function downloadBeforeImport(
  id: string,
  priority: RequestPriority,
  allowImportAfterBodyTimeout: boolean,
): Promise<
  | { assetName: string | undefined; preflight: "downloaded" | "unlisted" }
  | { failure: SplitDownloadFailure; attempts: number }
> {
  const assetName = splitImportAssetName(id);
  let traceRequestFailure = false;
  let bypassCache = false;

  for (let attempt = 0; ; attempt += 1) {
    const result = await downloadSplit(
      id,
      priority,
      traceRequestFailure,
      bypassCache,
    );

    if (typeof result === "string") return { assetName, preflight: result };

    if (
      (result.kind === "http" && result.status === 410) ||
      (result.kind === "network" && result.online === false)
    ) {
      throw new SplitDownloadError(id, result, attempt + 1);
    }

    const delay = DOWNLOAD_RETRY_DELAYS[attempt];

    if (delay === undefined) {
      if (
        allowImportAfterBodyTimeout &&
        result.kind === "timeout" &&
        result.downloadPhase === "body" &&
        result.online !== false
      ) {
        return { failure: result, attempts: attempt + 1 };
      }

      throw new SplitDownloadError(id, result, attempt + 1);
    }

    traceRequestFailure =
      attempt === DOWNLOAD_RETRY_DELAYS.length - 1 &&
      result.kind !== "http" &&
      result.downloadPhase === "request";

    bypassCache ||= result.kind === "http" && result.status === 404;
    await new Promise<void>((resolve) => setTimeout(resolve, delay));
  }
}

async function importAfterBodyTimeout<T>(
  load: () => Promise<T>,
  id: string,
  failure: SplitDownloadFailure,
  attempts: number,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error("Recovery module import timed out")),
      RECOVERY_IMPORT_TIMEOUT_MS,
    );
  });

  try {
    return await Promise.race([load(), deadline]);
  } catch (cause) {
    throw new SplitRecoveryImportError(id, failure, attempts, { cause });
  } finally {
    clearTimeout(timer);
  }
}

export function defineSplit<P extends object>({
  id,
  load,
  loading: Loading,
  error: ErrorView = SplitLoadFailure,
  allowImportAfterBodyTimeout = false,
  mountWhen,
  keepMounted = false,
  unmounted: Unmounted,
}: {
  id: string;
  load: () => Promise<ComponentType<P>>;
  loading: ComponentType<P>;
  error?: ComponentType<P & FailureProps>;
  allowImportAfterBodyTimeout?: boolean;
  mountWhen?: (props: P) => boolean;
  keepMounted?: boolean;
  unmounted?: ComponentType<P>;
}) {
  let moduleLoad: {
    promise: Promise<{ default: ComponentType<P> }>;
    recoveryError?: SplitRecoveryImportError;
  } | null = null;

  let loaded: ComponentType<P> | null = null;
  let importAttempts = 0;
  const listeners = new Set<() => void>();

  const subscribe = (listener: () => void) => {
    listeners.add(listener);

    return () => {
      listeners.delete(listener);
    };
  };

  const getLoaded = () => loaded;

  const loadModule = (priority: RequestPriority) => {
    if (moduleLoad !== null) return moduleLoad.promise;

    const promise = downloadBeforeImport(
      id,
      priority,
      allowImportAfterBodyTimeout,
    )
      .then(async (download) => {
        importAttempts += 1;

        if ("failure" in download) {
          return importAfterBodyTimeout(
            load,
            id,
            download.failure,
            download.attempts,
          );
        }

        const { assetName, preflight } = download;

        try {
          return await load();
        } catch (cause) {
          recordSplitImportFailure(cause, assetName, importAttempts, preflight);
          throw cause;
        }
      })
      .then((component) => {
        loaded = component;

        for (const listener of listeners) listener();

        return { default: component };
      })
      .catch((cause: unknown) => {
        moduleLoad =
          cause instanceof SplitRecoveryImportError
            ? { promise, recoveryError: cause }
            : null;
        throw cause;
      });

    moduleLoad = { promise };

    return promise;
  };

  const renderModule = () => {
    // INVARIANT: Remounts surface the failure without starting another critical load.
    if (moduleLoad?.recoveryError !== undefined) throw moduleLoad.recoveryError;

    return trackCriticalLoad(loadModule("high"));
  };

  const preload = () =>
    loadModule("auto").then(
      () => undefined,
      () => undefined,
    );

  const seed = (component: ComponentType<P>) => {
    if (loaded !== null) return;
    loaded = component;

    for (const listener of listeners) listener();
  };

  const onIntent = () => {
    void preload();
  };

  function SplitContent(props: P) {
    const [attempt, setAttempt] = useState(() => ({
      number: 0,
      View: loaded ?? lazy(renderModule),
    }));

    const retry = (error: Error) => {
      if (moduleLoad?.recoveryError === error) moduleLoad = null;

      setAttempt((previous) => ({
        number: previous.number + 1,
        View: loaded ?? lazy(renderModule),
      }));
    };

    const resolved = useSyncExternalStore(subscribe, getLoaded, getLoaded);
    const View = resolved ?? attempt.View;

    return (
      <SplitErrorBoundary
        key={attempt.number}
        fallback={(error) => (
          <ErrorView {...props} retry={() => retry(error)} error={error} />
        )}
      >
        <Suspense fallback={<Loading {...props} />}>
          <View {...props} />
        </Suspense>
      </SplitErrorBoundary>
    );
  }

  function SplitComponent(props: P) {
    const wanted = mountWhen?.(props) ?? true;
    const [mountedBefore, setMountedBefore] = useState(wanted);

    if (wanted && !mountedBefore) setMountedBefore(true);

    if (wanted || (keepMounted && mountedBefore)) {
      return <SplitContent {...props} />;
    }

    return Unmounted ? <Unmounted {...props} /> : null;
  }

  return Object.assign(SplitComponent, {
    displayName: `Split(${id})`,
    id,
    preload,
    // INVARIANT: The relayed sample skips speculative downloads. Explicit loads and user intent always work.
    preloadWhenIdle: import.meta.env?.["OMNYO_SKIP_IDLE_PRELOADS"]
      ? () => Promise.resolve()
      : preload,
    seed,
    isLoaded: () => loaded !== null,
    intentProps: {
      onPointerEnter: onIntent,
      onFocus: onIntent,
      onPointerDown: onIntent,
    },
  });
}
