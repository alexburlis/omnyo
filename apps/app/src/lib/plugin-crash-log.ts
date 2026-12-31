import { pluginIdSchema } from "@omnyo/domain";
import type {
  SystemConfigResponse,
  TeamMeResponse,
} from "@omnyo/server-contract";
import type { QueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { teamMeQueryKey } from "@/hooks/cache-owners/team-cache-owner";
import { systemConfigQueryKey } from "@/hooks/queries/query-keys";
import { withLocalStorage } from "./browser-storage";

const LIMIT = 20;

export const CRASH_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

// SAFETY: Slot IDs, input/reset keys, messages and stacks can all contain user content.
// SAFETY: Validate persisted entries too, before displaying or copying them.
const crashSchema = z.object({
  at: z.number().int().positive(),
  pluginId: pluginIdSchema.max(128),
  area: z.enum([
    "Panel",
    "Sidebar",
    "Settings",
    "Composer",
    "Timeline",
    "App overlay",
    "Other",
  ]),
  kind: z.enum([
    "TypeError",
    "RangeError",
    "ReferenceError",
    "SyntaxError",
    "Error",
  ]),
  errorId: z
    .string()
    .regex(/^[0-9a-f]{32}$/u)
    .optional(),
});

type PluginCrash = z.infer<typeof crashSchema>;

function crashArea(slot: string): PluginCrash["area"] {
  if (slot.startsWith("navPanel")) return "Panel";

  if (
    slot.startsWith("sidebar") ||
    slot === "threadList" ||
    slot === "projectSidebarItems"
  )
    return "Sidebar";

  if (slot.startsWith("composer")) return "Composer";

  if (slot === "settingsSection") return "Settings";

  if (slot === "appOverlay") return "App overlay";

  if (
    slot === "timelineRenderer" ||
    slot === "messageDirective" ||
    slot === "codeFenceRenderer"
  )
    return "Timeline";

  return "Other";
}

function errorKind(error: unknown): PluginCrash["kind"] {
  if (error instanceof TypeError) return "TypeError";

  if (error instanceof RangeError) return "RangeError";

  if (error instanceof ReferenceError) return "ReferenceError";

  if (error instanceof SyntaxError) return "SyntaxError";

  return "Error";
}

export function pluginCrashScope(
  me: TeamMeResponse | undefined,
  hostId: string | null | undefined,
) {
  if (!me?.userId || !hostId) return null;

  return (
    "omnyo.plugin-crashes.v1." +
    JSON.stringify([hostId, me.userId, me.relayUserId, me.role])
  );
}

const listeners = new Set<() => void>();

let revision = 0;

// INVARIANT: If storage is unavailable or full, keep at most one account's history in memory.
let volatile: { scope: string; entries: PluginCrash[] } | undefined;

export function readPluginCrashes(scope: string): PluginCrash[] {
  const cutoff = Date.now() - CRASH_MAX_AGE_MS;

  if (volatile?.scope === scope)
    return volatile.entries.filter((entry) => entry.at > cutoff);
  const raw = withLocalStorage((storage) => storage.getItem(scope), null);

  if (!raw || raw.length > 8192) return [];

  try {
    const parsed: unknown = JSON.parse(raw);

    if (!Array.isArray(parsed)) return [];
    const entries: PluginCrash[] = [];

    for (const candidate of parsed.slice(0, LIMIT)) {
      const row = crashSchema.safeParse(candidate);

      if (row.success && row.data.at > cutoff && row.data.at <= Date.now())
        entries.push(row.data);
    }

    return entries;
  } catch {
    return [];
  }
}

function save(scope: string, entries: PluginCrash[]) {
  const saved = withLocalStorage((storage) => {
    if (entries.length) storage.setItem(scope, JSON.stringify(entries));
    else storage.removeItem(scope);

    return true;
  }, false);

  if (!saved) volatile = { scope, entries };
  else if (volatile?.scope === scope) volatile = undefined;

  revision++;

  for (const listener of listeners) listener();
}

export function confirmedPluginCrashScope(client: QueryClient | undefined) {
  const me = client?.getQueryState<TeamMeResponse>(teamMeQueryKey());

  const config = client?.getQueryState<SystemConfigResponse>(
    systemConfigQueryKey(),
  );

  if (
    me?.status !== "success" ||
    config?.status !== "success" ||
    me.isInvalidated ||
    config.isInvalidated
  )
    return null;

  return pluginCrashScope(me.data, config.data?.primaryHostId);
}

export function subscribePluginCrashScope(
  client: QueryClient,
  notify: () => void,
) {
  const account = teamMeQueryKey();
  const host = systemConfigQueryKey();

  return client.getQueryCache().subscribe(({ query }) => {
    const key = query.queryKey;

    if (key[0] === host[0] || (key[0] === account[0] && key[1] === account[1]))
      notify();
  });
}

export function recordPluginCrash(
  client: QueryClient | undefined,
  pluginId: string,
  slot: string,
  error: unknown,
  errorId?: string,
) {
  try {
    const scope = confirmedPluginCrashScope(client);

    if (!scope) return;

    const entry = crashSchema.safeParse({
      at: Date.now(),
      pluginId,
      area: crashArea(slot),
      kind: errorKind(error),
      errorId,
    });

    if (entry.success)
      save(scope, [
        entry.data,
        ...readPluginCrashes(scope).slice(0, LIMIT - 1),
      ]);
  } catch {
    // SAFETY: Even a hostile thrown value must not interfere with crash recovery.
  }
}

export function clearPluginCrashes(scope: string, pluginId: string) {
  save(
    scope,
    readPluginCrashes(scope).filter((entry) => entry.pluginId !== pluginId),
  );
}

/** Cache the snapshot across ordinary renders and catch writes between render and commit. */
export function pluginCrashHistory(scope: string, pluginId: string) {
  let seen = -1;
  let rows: PluginCrash[] = [];

  function getSnapshot() {
    if (seen !== revision) {
      rows = readPluginCrashes(scope).filter(
        (entry) => entry.pluginId === pluginId,
      );
      seen = revision;
    }

    return rows;
  }

  function subscribe(refresh: () => void) {
    let timeout: number | undefined;

    function scheduleExpiry() {
      window.clearTimeout(timeout);
      const entries = getSnapshot();

      if (!entries.length) return;

      const expires =
        Math.min(...entries.map((entry) => entry.at)) + CRASH_MAX_AGE_MS;

      timeout = window.setTimeout(update, Math.max(0, expires - Date.now()));
    }

    function update() {
      seen = -1;
      scheduleExpiry();
      refresh();
    }

    function onStorage(event: StorageEvent) {
      if (event.key === scope || event.key === null) update();
    }

    listeners.add(update);
    window.addEventListener("storage", onStorage);
    scheduleExpiry();

    return () => {
      window.clearTimeout(timeout);
      listeners.delete(update);
      window.removeEventListener("storage", onStorage);
    };
  }

  return { getSnapshot, subscribe };
}
