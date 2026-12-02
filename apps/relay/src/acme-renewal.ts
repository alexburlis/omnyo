import {
  type CertificateMaterial,
  type StoredCertificate,
  errorMessageOf,
} from "./acme.js";
import type { RelayLogger } from "./contracts.js";

const HOUR_MS = 60 * 60 * 1000;

const DAY_MS = 24 * HOUR_MS;

export const RENEWAL_CHECK_INTERVAL_MS = 12 * HOUR_MS;

export const RENEW_BEFORE_EXPIRY_MS = 30 * DAY_MS;

export function isRenewalDue(notAfter: number, now: number): boolean {
  return notAfter - now < RENEW_BEFORE_EXPIRY_MS;
}

export interface CertificateRenewalOptions {
  current: StoredCertificate;
  renew(): Promise<StoredCertificate>;
  apply(material: CertificateMaterial): void;
  log: RelayLogger;
  now: () => number;
  intervalMs?: number;
}

export interface CertificateRenewal {
  check(): Promise<void>;
  stop(): void;
}

export function startCertificateRenewal(
  options: CertificateRenewalOptions,
): CertificateRenewal {
  const { log, now } = options;

  type RenewalLifecycle =
    | { kind: "idle"; timer: ReturnType<typeof setInterval> }
    | {
        kind: "renewing";
        timer: ReturnType<typeof setInterval>;
        promise: Promise<void>;
      }
    | { kind: "stopped" };

  let current = options.current;

  const timer = setInterval(() => {
    void check();
  }, options.intervalMs ?? RENEWAL_CHECK_INTERVAL_MS);

  timer.unref();
  let lifecycle: RenewalLifecycle = { kind: "idle", timer };

  function currentLifecycle(): RenewalLifecycle {
    return lifecycle;
  }

  async function run(): Promise<void> {
    if (
      currentLifecycle().kind === "stopped" ||
      !isRenewalDue(current.notAfter, now())
    )
      return;
    log.info("acme.renewal_started", {
      notAfter: new Date(current.notAfter).toISOString(),
    });

    try {
      const renewed = await options.renew();

      if (currentLifecycle().kind === "stopped") return;
      options.apply(renewed.material);
      current = renewed;
      log.info("acme.renewed", {
        notAfter: new Date(renewed.notAfter).toISOString(),
      });
    } catch (error) {
      log.error("acme.renewal_failed", {
        message: errorMessageOf(error),
        keptNotAfter: new Date(current.notAfter).toISOString(),
      });
    }
  }

  function check(): Promise<void> {
    if (lifecycle.kind === "renewing") {
      return lifecycle.promise;
    }

    if (lifecycle.kind === "stopped") {
      return Promise.resolve();
    }

    const activeTimer = lifecycle.timer;

    const promise = run().finally(() => {
      if (lifecycle.kind === "renewing") {
        lifecycle = { kind: "idle", timer: lifecycle.timer };
      }
    });

    lifecycle = { kind: "renewing", timer: activeTimer, promise };

    return promise;
  }

  return {
    check,
    stop() {
      if (lifecycle.kind === "stopped") return;
      clearInterval(lifecycle.timer);
      lifecycle = { kind: "stopped" };
    },
  };
}
