const CONNECT_SESSION_RENEWAL_LEAD_MS = 5 * 60 * 1000;

const CONNECT_SESSION_MIN_RENEWAL_DELAY_MS = 30 * 1000;

export type ConnectSessionAuthenticateResult =
  | { expiresAt: number; ok: true }
  | { detail: string; ok: false };

type ConnectSessionAuthenticate = (
  remoteServerUrl: string,
  isCurrent: () => boolean,
) => Promise<ConnectSessionAuthenticateResult>;

interface CreateConnectSessionRenewalArgs {
  authenticate: ConnectSessionAuthenticate;
  clearTimeoutFn?: (handle: unknown) => void;
  log?: (message: string) => void;
  now?: () => number;
  setTimeoutFn?: (handler: () => void, timeout: number) => unknown;
}

export interface ConnectSessionRenewal {
  renewIfDue(): void;
  renewNow(): Promise<void>;
  start(args: { expiresAt: number; remoteServerUrl: string }): void;
  stop(): void;
}

export function createConnectSessionRenewal(
  args: CreateConnectSessionRenewalArgs,
): ConnectSessionRenewal {
  const leadMs = CONNECT_SESSION_RENEWAL_LEAD_MS;
  const minDelayMs = CONNECT_SESSION_MIN_RENEWAL_DELAY_MS;
  const now = args.now ?? Date.now;

  const setTimeoutFn =
    args.setTimeoutFn ??
    ((handler: () => void, timeout: number) => {
      const handle = setTimeout(handler, timeout);
      handle.unref();

      return handle;
    });

  const clearTimeoutFn =
    args.clearTimeoutFn ??
    ((handle: unknown) => {
      clearTimeout(handle as ReturnType<typeof setTimeout>);
    });

  type RenewalState =
    | { kind: "stopped"; generation: number }
    | {
        kind: "scheduled";
        generation: number;
        expiresAt: number;
        serverUrl: string;
        timer: unknown;
      };

  let renewal: RenewalState = { kind: "stopped", generation: 0 };
  let inFlight: Promise<void> | null = null;

  function retire(): void {
    if (renewal.kind === "scheduled" && renewal.timer !== null) {
      clearTimeoutFn(renewal.timer);
    }

    renewal = { kind: "stopped", generation: renewal.generation + 1 };
  }

  function start(session: {
    expiresAt: number;
    remoteServerUrl: string;
  }): void {
    retire();
    const startedGeneration = renewal.generation;

    const timer = setTimeoutFn(
      () => {
        if (renewal.kind !== "scheduled") {
          return;
        }

        if (renewal.generation !== startedGeneration) {
          return;
        }

        renewal = { ...renewal, timer: null };
        void renewNow();
      },
      Math.max(minDelayMs, session.expiresAt - now() - leadMs),
    );

    renewal = {
      kind: "scheduled",
      generation: startedGeneration,
      expiresAt: session.expiresAt,
      serverUrl: session.remoteServerUrl,
      timer,
    };
  }

  async function runRenewal(
    remoteServerUrl: string,
    startedGeneration: number,
  ): Promise<void> {
    const isCurrent = (): boolean => renewal.generation === startedGeneration;
    const result = await args.authenticate(remoteServerUrl, isCurrent);

    if (!isCurrent()) {
      return;
    }

    if (result.ok) {
      start({ expiresAt: result.expiresAt, remoteServerUrl });

      return;
    }

    args.log?.(
      `could not renew the Omnyo Connect session: ${result.detail} — retrying`,
    );
    start({ expiresAt: now() + leadMs, remoteServerUrl });
  }

  function renewNow(): Promise<void> {
    if (renewal.kind !== "scheduled") {
      return Promise.resolve();
    }

    if (inFlight !== null) {
      return inFlight;
    }

    inFlight = runRenewal(renewal.serverUrl, renewal.generation).finally(() => {
      inFlight = null;
    });

    return inFlight;
  }

  return {
    renewIfDue(): void {
      if (renewal.kind !== "scheduled" || renewal.expiresAt - now() > leadMs) {
        return;
      }

      void renewNow();
    },
    renewNow,
    start,
    stop: retire,
  };
}
