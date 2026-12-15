import type { OmnyoDesktopBrowserCookieSyncStatus as DesktopBrowserCookieSyncStatus } from "@omnyo/desktop-contract";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { Session } from "electron";
import { z } from "zod";
import {
  DESKTOP_BROWSER_COOKIE_SYNC_INTERVAL_MS,
  desktopBrowserCookieSyncSourceSchema,
  type DesktopBrowserCookieSyncSource,
} from "@omnyo/host-daemon-contract";
import {
  isLiveCookie,
  storeCookies,
  type BrowserImportService,
} from "./browser-import.js";
import { bareHost } from "./cookie-database.js";
import {
  type ComparisonVault,
  cookieKey,
  comparison,
  localDecision,
  owner,
  restoreComparisons,
  sealComparisons,
} from "./cookie-protection.js";

export const COOKIE_SYNC_STATE_FILE = "browser-cookie-sync.json";

const ACTIVITY_REFRESH_AFTER_MS = 2 * 60 * 1000;

const cookieKeySchema = z.tuple([z.string(), z.string(), z.string()]);

const legacyState = z
  .object({
    version: z.literal(1),
    source: desktopBrowserCookieSyncSourceSchema.nullable(),
    syncedCookieKeys: z.array(z.string()),
  })
  .strict();

const stateSchema = legacyState.extend({
  version: z.literal(2),
  sealed: z.string().optional(),
});

type DesktopBrowserCookieSyncRun = NonNullable<
  DesktopBrowserCookieSyncStatus["lastRun"]
>;

type CookieSyncState = z.infer<typeof stateSchema>;

export type CookieSyncSession = {
  cookies: Pick<Session["cookies"], "get" | "set" | "flushStore" | "remove">;
};

export interface BrowserCookieSync {
  status(): Promise<DesktopBrowserCookieSyncStatus>;
  configure(
    source: DesktopBrowserCookieSyncSource | null,
  ): Promise<DesktopBrowserCookieSyncStatus>;
  run(): Promise<DesktopBrowserCookieSyncStatus>;
  noteBrowserActivity(): void;
  stop(): void;
}

export interface CreateBrowserCookieSyncArgs {
  browserImport: Pick<BrowserImportService, "readCookies">;
  session: () => CookieSyncSession;
  statePath: string;
  vault?: ComparisonVault;
  now?: () => number;
  log?: (message: string, details?: Record<string, unknown>) => void;
}

function parseCookieKey(key: string) {
  let value: unknown;

  try {
    value = JSON.parse(key);
  } catch {
    return null;
  }

  const parsed = cookieKeySchema.safeParse(value);

  if (!parsed.success) return null;
  const [domain, path, name] = parsed.data;
  const host = bareHost(domain);

  return { host, url: `https://${host}${path}`, name };
}

function isMissingFile(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

async function readState(path: string): Promise<CookieSyncState> {
  const empty: CookieSyncState = {
    version: 2,
    source: null,
    syncedCookieKeys: [],
  };

  let text: string;

  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (isMissingFile(error)) return empty;
    throw error;
  }

  const parsed = z.union([legacyState, stateSchema]).parse(JSON.parse(text));

  return { ...parsed, version: 2 };
}

async function writeState(path: string, state: CookieSyncState) {
  const temporaryPath = `${path}.${randomUUID()}.tmp`;
  await mkdir(dirname(path), { recursive: true });

  try {
    await writeFile(temporaryPath, JSON.stringify(state), {
      mode: 0o600,
      flag: "wx",
    });
    await rename(temporaryPath, path);
  } catch (error) {
    await rm(temporaryPath, { force: true });
    throw error;
  }
}

export function createBrowserCookieSync(
  args: CreateBrowserCookieSyncArgs,
): BrowserCookieSync {
  const now = args.now ?? Date.now;

  let state: CookieSyncState = {
    version: 2,
    source: null,
    syncedCookieKeys: [],
  };

  let proofs = new Map<string, string>();
  let conflicts = 0;
  let lastCompleteAt: number | undefined;
  let readiness: "unavailable" | "paused" | "ready" = "unavailable";
  let lastRun: DesktopBrowserCookieSyncRun | null = null;
  let inFlight: Promise<DesktopBrowserCookieSyncRun> | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let nextRunAt: number | null = null;
  let stopped = false;

  function unschedule() {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    nextRunAt = null;
  }

  function schedule() {
    unschedule();

    if (stopped || readiness !== "ready" || state.source === null) return;
    nextRunAt = now() + DESKTOP_BROWSER_COOKIE_SYNC_INTERVAL_MS;
    timer = setTimeout(() => {
      timer = null;
      void trigger();
    }, DESKTOP_BROWSER_COOKIE_SYNC_INTERVAL_MS);
    timer.unref?.();
  }

  function snapshot(): DesktopBrowserCookieSyncStatus {
    return {
      source: state.source,
      running: inFlight !== null,
      lastRun,
      nextRunAt,
      ...(readiness === "paused" ? { paused: true } : {}),
      ...(lastCompleteAt !== undefined ? { lastCompleteAt } : {}),
      ...(lastRun?.ok && conflicts > 0 ? { conflicts } : {}),
    };
  }

  async function sync(
    source: DesktopBrowserCookieSyncSource,
  ): Promise<DesktopBrowserCookieSyncRun> {
    const at = now();
    const outcome = await args.browserImport.readCookies(source);

    if (!outcome.ok) return { ok: false, at, reason: outcome.reason };

    const session = args.session();
    const nowSeconds = at / 1000;

    const live = outcome.read.cookies.filter((cookie) =>
      isLiveCookie(cookie, nowSeconds),
    );

    const previous = new Set(state.syncedCookieKeys);
    const liveKeys = new Set(live.map(cookieKey));
    const unreadableHosts = new Set(outcome.read.undecryptableHosts);
    const nextKeys = new Set([...previous, ...liveKeys]);
    const nextProofs = new Map(proofs);
    const protectedKeys = new Set<string>();

    if (nextKeys.size !== previous.size) {
      const checkpoint = { ...state, syncedCookieKeys: [...nextKeys] };

      try {
        await writeState(args.statePath, checkpoint);
      } catch {
        return { ok: false, at, reason: "storageFailed" };
      }

      state = checkpoint;
    }

    let removed = 0;
    let removalFailures = 0;
    let storageFailed = false;
    const seen = new Set<string>();
    const duplicates = new Set<string>();

    for (const item of live) {
      const key = cookieKey(item);

      if (seen.has(key)) duplicates.add(key);
      seen.add(key);
    }

    function protect(key: string) {
      protectedKeys.add(key);
      nextProofs.delete(key);
    }

    const report = await storeCookies(session, live, args.log, async (item) => {
      const key = cookieKey(item);

      if (stopped || duplicates.has(key)) {
        protect(key);

        return false;
      }

      try {
        const candidates = await session.cookies.get({
          name: item.name,
          domain: bareHost(item.domain ?? new URL(item.url).hostname),
        });

        const decision = localDecision(key, previous, proofs, candidates, item);

        if (decision === "protect") protect(key);

        return decision === "allow" && !stopped;
      } catch {
        storageFailed = true;

        return false;
      }
    });

    storageFailed ||= report.flushFailed;

    for (const entry of report.written) {
      const key = cookieKey(entry);

      if (!protectedKeys.has(key) && !report.flushFailed)
        nextProofs.set(key, comparison(entry));
      else nextProofs.delete(key);
    }

    for (const key of previous) {
      if (liveKeys.has(key)) continue;
      const target = parseCookieKey(key);

      if (
        target === null ||
        unreadableHosts.has(target.host) ||
        !proofs.has(key)
      )
        continue;

      try {
        const candidates = await session.cookies.get({
          url: target.url,
          name: target.name,
        });

        if (
          localDecision(key, previous, proofs, candidates, null) !== "allow"
        ) {
          protect(key);
          continue;
        }
      } catch {
        storageFailed = true;
        continue;
      }

      if (stopped) break;

      try {
        await session.cookies.remove(target.url, target.name);
        removed += 1;
        nextKeys.delete(key);
        nextProofs.delete(key);
      } catch {
        removalFailures += 1;
      }
    }

    if (removed > 0) {
      try {
        await session.cookies.flushStore();
      } catch {
        storageFailed = true;
      }
    }

    conflicts = protectedKeys.size;
    proofs = nextProofs;
    state = { version: 2, source, syncedCookieKeys: [...nextKeys] };

    try {
      const sealed = await sealComparisons(args.vault, source, proofs);

      if (sealed) state.sealed = sealed;
      await writeState(args.statePath, state);
    } catch {
      storageFailed = true;
    }

    if (storageFailed) return { ok: false, at, reason: "storageFailed" };

    const skipped =
      outcome.read.undecryptable +
      (outcome.read.cookies.length - live.length) +
      report.expired +
      report.rejected.length +
      removalFailures +
      conflicts;

    args.log?.("Browser cookie sync finished", {
      sourceId: source.sourceId,
      imported: report.written.length,
      removed,
      skipped,
      rejected: report.rejected.length,
      removalFailures,
    });

    return { ok: true, at, imported: report.written.length, removed, skipped };
  }

  function trigger(): Promise<DesktopBrowserCookieSyncRun> | null {
    if (inFlight !== null) return inFlight;
    const source = state.source;

    if (source === null || stopped) return null;

    const current = sync(source)
      .catch((): DesktopBrowserCookieSyncRun => {
        args.log?.("Browser cookie sync could not finish", {
          sourceId: source.sourceId,
        });

        return { ok: false, at: now(), reason: "readFailed" };
      })
      .then((run) => {
        lastRun = run;

        if (run.ok && run.skipped === 0) lastCompleteAt = run.at;

        if (!run.ok)
          args.log?.("Browser cookie sync failed", {
            sourceId: source.sourceId,
            reason: run.reason,
          });

        return run;
      })
      .finally(() => {
        inFlight = null;
        schedule();
      });

    inFlight = current;

    return current;
  }

  async function loadSettings(start: boolean) {
    try {
      state = await readState(args.statePath);
      proofs = await restoreComparisons(args.vault, state.source, state.sealed);
      readiness = !start && state.source !== null ? "paused" : "ready";
    } catch {
      args.log?.("Browser cookie sync settings could not be read");

      return;
    }

    if (start) void trigger();
  }

  const loaded = loadSettings(true);
  let recovery: Promise<void> | null = null;

  async function requireSettings(retry = false) {
    await loaded;

    if (retry && readiness === "unavailable") {
      recovery ??= loadSettings(false).finally(() => {
        recovery = null;
      });
      await recovery;
    }

    if (readiness === "unavailable")
      throw new Error(
        "Could not read login sync settings. Existing settings have been preserved.",
      );
  }

  let pendingChange: Promise<DesktopBrowserCookieSyncStatus> | null = null;

  async function saveSelection(source: DesktopBrowserCookieSyncSource | null) {
    await requireSettings();
    await inFlight;
    unschedule();
    const changed = owner(state.source) !== owner(source);

    const next: CookieSyncState = changed
      ? { version: 2, source, syncedCookieKeys: state.syncedCookieKeys }
      : { ...state, source };

    try {
      await writeState(args.statePath, next);
    } catch {
      schedule();
      throw new Error(
        "Could not save login sync settings. The previous selection is unchanged.",
      );
    }

    state = next;

    if (changed) {
      proofs.clear();
      lastCompleteAt = undefined;
    }

    readiness = "ready";
    lastRun = null;

    if (source !== null) await trigger();

    return snapshot();
  }

  return {
    async status() {
      await requireSettings(true);

      return snapshot();
    },
    configure(source) {
      const save = () => saveSelection(source);
      const previous = pendingChange ?? Promise.resolve();

      const result = previous.then(save, save).finally(() => {
        if (pendingChange === result) pendingChange = null;
      });

      pendingChange = result;

      return result;
    },
    async run() {
      await requireSettings();

      if (pendingChange !== null) {
        const saved = await pendingChange;

        if (saved.source !== null) return saved;
      }

      if (state.source === null)
        throw new Error("Browser cookie sync is off; enable it first");
      readiness = "ready";
      await trigger();

      return snapshot();
    },
    noteBrowserActivity() {
      void loaded.then(() => {
        if (readiness !== "ready" || pendingChange !== null) return;

        if (
          state.source !== null &&
          (lastRun === null || now() - lastRun.at > ACTIVITY_REFRESH_AFTER_MS)
        )
          void trigger();
      });
    },
    stop() {
      stopped = true;
      unschedule();
    },
  };
}
