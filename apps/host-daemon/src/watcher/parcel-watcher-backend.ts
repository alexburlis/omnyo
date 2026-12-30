type ParcelWatcherModule = typeof import("@parcel/watcher");

type ParcelWatcherSubscribe = ParcelWatcherModule["subscribe"];

type ParcelWatcherCallback = Parameters<ParcelWatcherSubscribe>[1];

export type ParcelWatcherEventBatch = Parameters<ParcelWatcherCallback>[1];

type NativeParcelWatcherSubscribeOptions =
  Parameters<ParcelWatcherSubscribe>[2];

export type ParcelWatcherSubscribeOptions = Omit<
  NonNullable<NativeParcelWatcherSubscribeOptions>,
  "backend"
> & {
  backend?:
    | NonNullable<NativeParcelWatcherSubscribeOptions>["backend"]
    | "kqueue";
};

export function toNativeParcelSubscribeOptions(
  opts?: ParcelWatcherSubscribeOptions,
): NativeParcelWatcherSubscribeOptions {
  return opts as NativeParcelWatcherSubscribeOptions;
}

export type ParcelAsyncSubscription = Awaited<
  ReturnType<ParcelWatcherSubscribe>
>;

export type ParcelWatcherError = Parameters<ParcelWatcherCallback>[0];

export interface ParcelWatcherBackend {
  subscribe(
    dir: string,
    callback: (
      error: ParcelWatcherError,
      events: ParcelWatcherEventBatch,
    ) => unknown,
    opts?: ParcelWatcherSubscribeOptions,
    signal?: AbortSignal,
  ): Promise<ParcelAsyncSubscription>;
}

function createInProcessBackend(): ParcelWatcherBackend {
  return {
    async subscribe(dir, callback, opts, signal) {
      if (signal?.aborted) {
        throw new Error("Parcel watcher subscription was cancelled");
      }

      const { default: parcelWatcher } = await import("@parcel/watcher");

      if (signal?.aborted) {
        throw new Error("Parcel watcher subscription was cancelled");
      }

      const pending = parcelWatcher.subscribe(
        dir,
        callback,
        toNativeParcelSubscribeOptions(opts),
      );

      if (!signal) {
        return pending;
      }

      return new Promise<ParcelAsyncSubscription>((resolve, reject) => {
        let cancelled = false;

        const handleAbort = () => {
          if (cancelled) {
            return;
          }

          cancelled = true;
          reject(new Error("Parcel watcher subscription was cancelled"));
        };

        signal.addEventListener("abort", handleAbort, { once: true });

        if (signal.aborted) {
          handleAbort();
        }

        void pending.then(
          (subscription) => {
            signal.removeEventListener("abort", handleAbort);

            if (cancelled) {
              void subscription.unsubscribe().catch(() => {});

              return;
            }

            resolve(subscription);
          },
          (error: unknown) => {
            signal.removeEventListener("abort", handleAbort);

            if (!cancelled) {
              reject(error);
            }
          },
        );
      });
    },
  };
}

let installedBackend: ParcelWatcherBackend | undefined;

let inProcessBackend: ParcelWatcherBackend | undefined;

export function setParcelWatcherBackend(backend: ParcelWatcherBackend): void {
  installedBackend = backend;
}

export function getParcelWatcherBackend(): ParcelWatcherBackend {
  if (installedBackend !== undefined) {
    return installedBackend;
  }

  if (inProcessBackend === undefined) {
    inProcessBackend = createInProcessBackend();
  }

  return inProcessBackend;
}
