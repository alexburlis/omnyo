import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";

export const LOOPBACK_OUTBOX_DATABASE_NAME = "omnyo-send-outbox";

export const LOOPBACK_OUTBOX_DATABASE_VERSION = 1;

export const LOOPBACK_OUTBOX_STORE_NAME = "entries";

export type LoopbackOutboxRecoveryChoice = "switch-builtin" | "keep-remote";

export function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/gu, "");

  return (
    normalized === "localhost" ||
    normalized === "::1" ||
    normalized === "127.0.0.1" ||
    normalized.startsWith("127.")
  );
}

export function loopbackIndexedDbDirectory(args: {
  userDataPath: string;
  builtinServerUrl: string;
}): string | null {
  let parsed: URL;

  try {
    parsed = new URL(args.builtinServerUrl);
  } catch {
    return null;
  }

  const port = parsed.port || (parsed.protocol === "https:" ? "443" : "80");

  return join(
    args.userDataPath,
    "IndexedDB",
    `http_${parsed.hostname}_${port}.indexeddb.leveldb`,
  );
}

export async function recoverPendingLoopbackOutbox(args: {
  builtinServerUrl: string;
  remoteServerUrl: string;
  userDataPath: string;
  pathExists?: (path: string) => boolean;
  countPendingEntries: (builtinOrigin: string) => Promise<number>;
  promptUser: (waitingCount: number) => Promise<LoopbackOutboxRecoveryChoice>;
  switchToBuiltin: () => Promise<void>;
  logInfo?: (message: string) => void;
  isCurrent: () => boolean;
}): Promise<{
  checked: boolean;
  waitingCount: number;
  action: "none" | "switched" | "kept";
}> {
  let targetUrl: URL;
  let builtinUrl: URL;

  try {
    targetUrl = new URL(args.remoteServerUrl);
    builtinUrl = new URL(args.builtinServerUrl);
  } catch {
    return { checked: false, waitingCount: 0, action: "none" };
  }

  if (isLoopbackHostname(targetUrl.hostname)) {
    return { checked: false, waitingCount: 0, action: "none" };
  }

  const dbDir = loopbackIndexedDbDirectory({
    userDataPath: args.userDataPath,
    builtinServerUrl: builtinUrl.origin,
  });

  if (dbDir === null || !(args.pathExists ?? existsSync)(dbDir)) {
    return { checked: false, waitingCount: 0, action: "none" };
  }

  const waitingCount = await args.countPendingEntries(builtinUrl.origin);

  if (!args.isCurrent() || waitingCount <= 0) {
    return {
      checked: true,
      waitingCount: Math.max(0, waitingCount),
      action: "none",
    };
  }

  args.logInfo?.(
    `[desktop] Found ${waitingCount} pending message(s) in loopback IndexedDB while opening ${targetUrl.origin}; awaiting user choice without replaying across identities`,
  );

  const choice = await args.promptUser(waitingCount);

  if (!args.isCurrent()) {
    return { checked: true, waitingCount, action: "none" };
  }

  if (choice === "switch-builtin") {
    await args.switchToBuiltin();

    return { checked: true, waitingCount, action: "switched" };
  }

  return { checked: true, waitingCount, action: "kept" };
}

export async function countElectronLoopbackOutboxEntries(args: {
  builtinOrigin: string;
  createWindow: () => {
    loadURL: (url: string) => Promise<void>;
    webContents: {
      executeJavaScript: (code: string) => Promise<unknown>;
    };
    destroy: () => void;
  };
  protocol: {
    isProtocolHandled: (scheme: string) => boolean;
    handle: (
      scheme: string,
      handler: (request: Request) => Promise<Response> | Response,
    ) => void;
    unhandle: (scheme: string) => void;
  };
  bypassFetch: (request: Request) => Promise<Response>;
}): Promise<number> {
  if (args.protocol.isProtocolHandled("http")) {
    return 0;
  }

  const nonce = randomUUID();
  const probePath = `/__omnyo_outbox_probe_${nonce}`;
  const probeUrl = `${args.builtinOrigin}${probePath}`;

  args.protocol.handle("http", (request) => {
    const requestUrl = new URL(request.url);

    if (
      requestUrl.origin === args.builtinOrigin &&
      requestUrl.pathname === probePath
    ) {
      return new Response("<!doctype html><html><body></body></html>", {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }

    return args.bypassFetch(request);
  });

  const probeWindow = args.createWindow();

  try {
    await probeWindow.loadURL(probeUrl);

    const script = `(() => new Promise((resolve) => {
      if (!indexedDB || typeof indexedDB.databases !== "function") {
        resolve(0);
        return;
      }
      indexedDB.databases().then((dbs) => {
        if (!dbs.some((db) => db.name === ${JSON.stringify(LOOPBACK_OUTBOX_DATABASE_NAME)})) {
          resolve(0);
          return;
        }
        const req = indexedDB.open(${JSON.stringify(LOOPBACK_OUTBOX_DATABASE_NAME)}, ${LOOPBACK_OUTBOX_DATABASE_VERSION});
        req.onupgradeneeded = () => {
          if (req.transaction) req.transaction.abort();
        };
        req.onerror = () => resolve(0);
        req.onblocked = () => resolve(0);
        req.onsuccess = () => {
          try {
            const db = req.result;
            const count = db.transaction(${JSON.stringify(LOOPBACK_OUTBOX_STORE_NAME)}, "readonly").objectStore(${JSON.stringify(LOOPBACK_OUTBOX_STORE_NAME)}).count();
            count.onsuccess = () => { db.close(); resolve(Number(count.result) || 0); };
            count.onerror = () => { db.close(); resolve(0); };
          } catch {
            resolve(0);
          }
        };
      }).catch(() => resolve(0));
    }))()`;

    const result = await probeWindow.webContents.executeJavaScript(script);

    return typeof result === "number" && Number.isFinite(result) ? result : 0;
  } catch {
    return 0;
  } finally {
    probeWindow.destroy();
    args.protocol.unhandle("http");
  }
}
