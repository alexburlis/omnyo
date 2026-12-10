import {
  app,
  BrowserWindow,
  ipcMain,
  net,
  session,
  safeStorage,
} from "electron";
import {
  readFileSync,
  existsSync,
  writeFileSync,
  renameSync,
  watch,
} from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { resolve, join, extname } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import {
  installLocalServerSessionCookie,
  readDesktopLocalAuthHeaders,
} from "../../../apps/desktop/src/local-server-auth.js";
import {
  createReadReplicaScopeOwner,
  verifyLocalReadReplicaOwnership,
  verifyRegisteredLocalReadReplica,
} from "../../../apps/desktop/src/read-replica-scope.js";
import { hostFileListRequestSchema } from "../../../packages/server-contract/src/api/files.js";
import { publicApiRoutes } from "../../../packages/server-contract/src/public-api.js";
import { customServerId } from "../../../apps/desktop/src/server-list.js";
import { assertTrustedApplicationIpcSender } from "../../../apps/desktop/src/desktop-ipc-sender.js";
import { createDesktopReadGrant } from "../../../apps/desktop/src/desktop-read-grant.js";
import {
  desktopReadGrantBinding,
  issueDesktopReadGrant,
} from "../../../apps/desktop/src/desktop-read-grant-enrollment.js";
import { readGrantOperationSchema } from "../../../packages/domain/src/native-read-grant.js";
import { OMNYO_DESKTOP_READ_REPLICA_GRANT_CHANNEL } from "../../../packages/desktop-contract/src/index.js";
import {
  threadTabsResponseSchema,
  updateThreadTabsRequestSchema,
} from "../../../packages/server-contract/src/api/thread-tabs.js";
import { DEFAULT_OMNYO_SERVER_URL } from "../../../apps/desktop/src/types.js";
import {
  OMNYO_DESKTOP_GET_READ_REPLICA_SCOPE_CHANNEL,
  OMNYO_DESKTOP_READ_REPLICA_SCOPE_CHANGED_CHANNEL,
} from "../../../packages/desktop-contract/src/index.js";

const [dist, preload, output] = process.argv
  .filter((argument) => !argument.startsWith("--"))
  .slice(2);

if (
  !dist ||
  !preload ||
  !output ||
  !app.commandLine.getSwitchValue("user-data-dir")
)
  throw new Error(
    "Explicit dist, production preload, output and disposable user-data-dir required",
  );

const userData = app.commandLine.getSwitchValue("user-data-dir");

if (!userData.includes("/omnyo-native-first-open-"))
  throw new Error("Disposable native proof profile required");

app.setPath("userData", userData);

app.setPath("sessionData", userData);

const fixtureArgument = process.argv.find((argument) =>
  argument.startsWith("--fixture="),
);

const fixture: {
  origin: string;
  dataDir: string;
  threadPath?: string;
  coverage?: { expectedTitles: number; expectedTargetRank: number } | null;
} | null = fixtureArgument
  ? JSON.parse(readFileSync(fixtureArgument.slice("--fixture=".length), "utf8"))
  : null;

const liveArgument = process.argv.find((argument) =>
  argument.startsWith("--live-binding="),
);

const live: {
  origin: string;
  dataDir: string;
  threadId: string;
  mediaPath?: string;
  mediaRowIds?: string[];
  commonRowId?: string;
  expectedVisibleMediaDigest?: string;
  expectedVisiblePixelDigest?: string;
  expectedPixelWidth?: number;
  expectedPixelHeight?: number;
} | null = liveArgument
  ? JSON.parse(
      readFileSync(liveArgument.slice("--live-binding=".length), "utf8"),
    )
  : null;

if (live && fixture) throw new Error("Choose one source binding");

if (
  live &&
  (!/^http:\/\/127\.0\.0\.1:\d+$/.test(live.origin) ||
    !live.dataDir ||
    !live.threadId)
)
  throw new Error("Invalid private local binding");

let liveTitle = "";

let liveMediaDigest = "";

let liveViewedMediaDigest = live?.expectedVisibleMediaDigest ?? "";

let liveProjectId = "";

let liveReferenceBytes: Buffer | null = null;

const observedMediaResponses = new Map<string, Promise<Buffer | null>>();

let liveReferencePixelDigest = "";

let liveFileScope: { hostId: string; roots: string[] } | null = null;

const installedWeb = process.argv.includes("--live-installed-web");

if (installedWeb && !live)
  throw new Error("Installed web requires a private local binding");

app.on("window-all-closed", () => {});

const origin = fixture?.origin ?? live?.origin ?? DEFAULT_OMNYO_SERVER_URL;

const condition =
  process.argv
    .find((argument) => argument.startsWith("--condition="))
    ?.slice("--condition=".length) ?? null;

if (
  condition &&
  !fixture &&
  !(live && ["plugin-assets-delay", "composer-delay"].includes(condition))
)
  throw new Error(
    "This dependency hold requires an isolated synthetic fixture",
  );

let networkOffline = false;

const gatedSessions = new WeakSet<Electron.Session>();

const gateReceipts: {
  path: string;
  startedAt: number;
  releasedAt: number | null;
  result: string;
}[] = [];

let gateReleaseAt = 0;

let releaseStartupShell: (() => void) | undefined;

let startupShellPath = "";

let startupGateReason: string | null = null;

const startupBarrier = new Promise<void>((resolve) => {
  releaseStartupShell = resolve;
});

const composerFiles = new Set<string>();

if (condition?.startsWith("composer-")) {
  const stats = JSON.parse(
    readFileSync(
      existsSync(resolve(dist, "bundle-stats.json"))
        ? resolve(dist, "bundle-stats.json")
        : resolve(dist, "../bundle-stats.json"),
      "utf8",
    ),
  );

  for (const chunk of stats.chunks)
    if (
      chunk.appModules.some(
        (name: string) =>
          name.endsWith("/FollowUpPromptBox.tsx") ||
          name.endsWith("/ThreadDetailPromptArea.tsx"),
      )
    )
      composerFiles.add("/" + chunk.fileName);

  if (composerFiles.size === 0)
    throw new Error("Actual composer chunks unavailable");
}

const localDataDir = fixture?.dataDir ?? live?.dataDir;

const headers = readDesktopLocalAuthHeaders({
  dataDir: localDataDir,
  serverUrl: origin,
});

if (!Object.keys(headers).length)
  throw new Error("Native local ownership is unavailable");

const identity = {};

const windows = new Set<number>();

const webContents = new Map<number, BrowserWindow>();

const verifierWebContents = new Set<number>();

const owner = createReadReplicaScopeOwner({
  current: () => ({
    credential: identity,
    generation: 1,
    serverOrigin: origin,
  }),
  verify: () => {
    const fetchImpl: typeof fetch = (input, init) =>
      net.fetch(input instanceof URL ? input.href : input, {
        ...init,
        headers,
        bypassCustomProtocolHandlers: true,
        signal: AbortSignal.timeout(5000),
      });

    return live
      ? verifyRegisteredLocalReadReplica({
          dataDir: live.dataDir,
          targetUrl: origin,
          fetchImpl,
        })
      : verifyLocalReadReplicaOwnership({ serverOrigin: origin, fetchImpl });
  },
  changed: () => {
    for (const win of webContents.values())
      if (!win.isDestroyed())
        win.webContents.send(OMNYO_DESKTOP_READ_REPLICA_SCOPE_CHANGED_CHANNEL);
  },
});

const grantStore = createDesktopReadGrant({
  userDataPath: userData,
  encryption: safeStorage,
  canProtect: () => safeStorage.isEncryptionAvailable(),
});

const grantContext = {
  target: live
    ? { kind: "custom" as const, url: origin }
    : { kind: "builtin" as const },
  origin,
  dataDir: localDataDir ?? null,
  credential: null,
  connectUnavailable: false,
};

const grantFetch: typeof fetch = (input, init) =>
  networkOffline
    ? Promise.reject(new TypeError("Offline fixture"))
    : net.fetch(input instanceof URL ? input.href : input, {
        ...init,
        credentials: "include",
        redirect: "error",
        bypassCustomProtocolHandlers: true,
        signal: init?.signal ?? AbortSignal.timeout(5000),
      });

const trust = {
  applicationWindowWebContentsIds: windows,
  getAllowedAppOrigin: () => origin,
};

ipcMain.handle(OMNYO_DESKTOP_GET_READ_REPLICA_SCOPE_CHANNEL, async (event) => {
  const started = performance.now();
  let present = false;
  let bindingMs = 0;
  let storeMs = 0;
  let verificationMs = 0;

  try {
    assertTrustedApplicationIpcSender(event, trust);
    const bindingStarted = performance.now();
    const binding = await desktopReadGrantBinding(grantContext);
    bindingMs = performance.now() - bindingStarted;
    const storeStarted = performance.now();
    const grant = binding ? await grantStore.get(binding) : null;
    storeMs = performance.now() - storeStarted;
    const verificationStarted = performance.now();

    const scope = grant
      ? {
          serverOrigin: grant.serverOrigin,
          serverIdentity: grant.serverIdentity,
        }
      : live
        ? await verifyRegisteredLocalReadReplica({
            dataDir: live.dataDir,
            targetUrl: origin,
            fetchImpl: grantFetch,
          })
        : await owner.get();

    verificationMs = performance.now() - verificationStarted;
    present = scope !== null;
    assertTrustedApplicationIpcSender(event, trust);

    return scope;
  } finally {
    recordNativeCall({
      kind: "scope",
      caller: verifierWebContents.has(event.sender.id)
        ? "qa-verifier"
        : "application",
      startedAtMs: started,
      elapsedMs: performance.now() - started,
      bindingMs,
      storeMs,
      verificationMs,
      present,
    });
  }
});

ipcMain.handle(OMNYO_DESKTOP_READ_REPLICA_GRANT_CHANNEL, async (event, raw) => {
  const started = performance.now();
  const operation = readGrantOperationSchema.parse(raw);
  let bindingMs = 0;
  let storeMs = 0;
  let issuerMs = 0;
  let present = false;

  try {
    assertTrustedApplicationIpcSender(event, trust);
    const bindingStarted = performance.now();
    const binding = await desktopReadGrantBinding(grantContext);
    bindingMs = performance.now() - bindingStarted;

    if (!binding) return null;

    if (operation === "clear") {
      await grantStore.clear();

      return null;
    }

    const storeStarted = performance.now();

    const grant =
      operation === "get"
        ? await grantStore.get(binding)
        : await grantStore.refresh(binding, async () => {
            const issuerStarted = performance.now();

            try {
              return await issueDesktopReadGrant(grantContext, grantFetch);
            } finally {
              issuerMs += performance.now() - issuerStarted;
            }
          });

    storeMs = performance.now() - storeStarted;
    present = grant !== null;

    if (grant)
      report.grant = {
        issued: true,
        projects: grant.projectIds.length,
        threads: grant.threadIds.length,
        expiresAt: grant.expiresAt,
        encryptedAtRest: true,
      };
    assertTrustedApplicationIpcSender(event, trust);

    return grant;
  } finally {
    recordNativeCall({
      kind: "grant",
      caller: verifierWebContents.has(event.sender.id)
        ? "qa-verifier"
        : "application",
      startedAtMs: started,
      operation,
      elapsedMs: performance.now() - started,
      bindingMs,
      storeMs,
      issuerMs,
      present,
    });
  }
});

ipcMain.handle("omnyo-desktop:get-server-choices", () => [
  { id: "builtin", name: "This Mac", active: !live },
  ...(live
    ? [{ id: customServerId(origin), name: new URL(origin).host, active: true }]
    : []),
]);

const mime: Record<string, string> = {
  ".html": "text/html",
  ".js": "application/javascript",
  ".css": "text/css",
  ".woff2": "font/woff2",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".json": "application/json",
};

const report: {
  schema: number;
  nativeTimeOrigin?: number;
  diagnosticOnly?: boolean;
  runtime?: Record<string, string | boolean | undefined>;
  complete?: boolean;
  method: string;
  indexSha256?: string;
  webBuildSource?: string;
  baselineIndexStable?: boolean;
  localOwnershipVerified?: boolean;
  nativeCalls?: Array<Record<string, string | number | boolean>>;
  nativeCallCounts?: Record<string, number>;
  readStatusCounts?: Record<string, number>;
  policyDenials?: Record<string, number>;
  requestTemplateCounts?: Record<string, number>;
  requestPhaseCounts?: Record<string, number>;
  fileListScopeCounts?: Record<string, number>;
  privateSource?: Record<string, string | number>;
  preload?: unknown;
  park?: Record<string, unknown>;
  coverage?: unknown;
  cases: unknown[];
  error?: string;
  failureCode?: string;
  failureDiagnostic?: {
    category: string;
    identifier: string | null;
    messageDigest: string;
  };
  privateStep?: string;
  phase?: string;
  diagnostic?: unknown;
  preloadError?: string;
  condition?: string | null;
  gates?: typeof gateReceipts;
  grant?: unknown;
  offlineControl?: unknown;
  snapshotReadSurface?: string;
  earlyDiagnostic?: unknown;
  snapshotCheckpoints?: unknown[];
  initialSnapshotState?: unknown;
  apiDiagnostics?: Record<string, unknown>;
  heldModule?: unknown;
  backReadLifecycle?: Array<{ kind: string; ms: number }>;
  startupHold?: unknown;
} = {
  schema: 1,
  nativeTimeOrigin: performance.timeOrigin,
  diagnosticOnly:
    process.argv.includes("--live-preflight") ||
    process.argv.includes("--live-early-diagnostic") ||
    process.argv.includes("--live-untimed"),
  runtime: {
    surface: "instrumented-electron",
    electron: process.versions.electron,
    chromium: process.versions.chrome,
    node: process.versions.node,
    installedApplicationUntouched: true,
  },
  method:
    "Instrumented Electron with production preload and native local ownership verifier; candidate static UI overrides only, real local coordinator reads, no conversation text or screenshots retained",
  cases: [],
};

function recordNativeCall(value: Record<string, string | number | boolean>) {
  report.nativeCallCounts ??= {};
  const key = value.kind + ":" + (value.operation ?? "get");
  report.nativeCallCounts[key] = (report.nativeCallCounts[key] ?? 0) + 1;
  report.nativeCalls ??= [];

  if (report.nativeCalls.length < 128)
    report.nativeCalls.push({ ...value, phase: report.phase ?? "unknown" });
}

const nativeFailure = (error: unknown) => {
  const name = error instanceof Error ? error.name : "UnknownError";
  const message = error instanceof Error ? error.message : "";

  const known = [
    "Object has been destroyed",
    "No handler registered",
    "Cannot read properties of undefined",
    "Cannot read properties of null",
  ].find((value) => message.includes(value));

  report.error = name;
  report.failureCode = known ?? "uncaught-native-error";
  report.complete = true;
  writeFileSync(output, JSON.stringify(report, null, 2) + "\n");
  app.exit(1);
};

process.on("uncaughtException", nativeFailure);

process.on("unhandledRejection", nativeFailure);

async function checkpoint(phase: string, diagnostic?: unknown) {
  report.phase = phase;

  if (diagnostic !== undefined) report.diagnostic = diagnostic;
  const temporary = output + "." + randomUUID();
  writeFileSync(temporary, JSON.stringify(report, null, 2) + "\n");
  renameSync(temporary, output);
}

function bounded<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;

  return Promise.race([
    promise,
    new Promise<T>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error("Bound exceeded")), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

function evaluate(
  win: BrowserWindow,
  source: string,
  timeoutMs = 15000,
): Promise<any> {
  return bounded(win.webContents.executeJavaScript(source), timeoutMs);
}

const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

const routeTemplates: Array<{ method: string; path: string; matches: RegExp }> =
  [];

function collectRouteTemplates(value: unknown) {
  if (!value || typeof value !== "object") return;
  const definition = value as { path?: unknown; method?: unknown };

  if (
    typeof definition.path === "string" &&
    typeof definition.method === "string"
  ) {
    const pattern = definition.path
      .split("/")
      .map((part) =>
        part.startsWith(":") ? (part.includes("{.+}") ? ".+" : "[^/]+") : part,
      )
      .join("/");

    for (const prefix of ["/api/v1", "/api", ""])
      routeTemplates.push({
        method: definition.method.toUpperCase(),
        path: prefix + definition.path,
        matches: new RegExp("^" + prefix + pattern + "/?$"),
      });

    return;
  }

  for (const child of Object.values(value)) collectRouteTemplates(child);
}

collectRouteTemplates(publicApiRoutes);

async function prepare(name: string) {
  const target = session.fromPartition(name, { cache: false });

  if (live) {
    target.webRequest.onBeforeRequest(
      { urls: ["http://*/*", "https://*/*"] },
      (details, callback) => {
        const cancel = new URL(details.url).origin !== origin;

        if (cancel) {
          report.policyDenials ??= {};
          report.policyDenials.external =
            (report.policyDenials.external ?? 0) + 1;
        }

        callback({ cancel });
      },
    );
  }

  await installLocalServerSessionCookie({
    cookies: target.cookies,
    dataDir: localDataDir,
    serverUrl: origin,
  });

  let privateTabs: ReturnType<typeof threadTabsResponseSchema.parse> | null =
    null;

  target.protocol.handle("http", async (request) => {
    const url = new URL(request.url);

    if (url.origin !== origin) return new Response(null, { status: 403 });

    if (
      (live || fixture) &&
      request.method === "GET" &&
      (live ||
        process.argv.includes("--isolated-snapshot-read") ||
        condition === "startup-shell-hold") &&
      url.pathname === "/__qa_private_read_state"
    )
      return new Response(
        '<!doctype html><html><head><title>Read verification</title></head><body data-qa-read-state="1"></body></html>',
        {
          headers: { "content-type": "text/html", "cache-control": "no-store" },
        },
      );

    if (
      gatedSessions.has(target) &&
      (condition === "full-offline" || networkOffline)
    ) {
      gateReceipts.push({
        path: live
          ? "sha256:" + createHash("sha256").update(url.pathname).digest("hex")
          : url.pathname,
        startedAt: Date.now(),
        releasedAt: null,
        result: "offline",
      });

      return Response.error();
    }

    if (
      gatedSessions.has(target) &&
      condition === "api-offline" &&
      url.pathname.startsWith("/api/")
    ) {
      gateReceipts.push({
        path: live
          ? "sha256:" + createHash("sha256").update(url.pathname).digest("hex")
          : url.pathname,
        startedAt: Date.now(),
        releasedAt: null,
        result: "offline",
      });

      return new Response(null, { status: 503 });
    }

    if (
      condition === "startup-shell-hold" &&
      gatedSessions.has(target) &&
      url.pathname === startupShellPath
    ) {
      const receipt = {
        path: url.pathname,
        startedAt: Date.now(),
        releasedAt: null as number | null,
        result: "pending",
      };

      gateReceipts.push(receipt);

      const timer = setTimeout(() => {
        startupGateReason ??= "deadline";
        releaseStartupShell?.();
      }, 60000);

      await startupBarrier;
      clearTimeout(timer);
      receipt.releasedAt = Date.now();
      receipt.result = startupGateReason ?? "released";
    }

    const kind = condition?.replace(/-(?:delay|loss)$/u, "");
    const selectedThread = fixture?.threadPath?.split("/").at(-1);

    const matches =
      kind === "foreground"
        ? !!selectedThread &&
          url.pathname.includes("/threads/" + selectedThread)
        : kind === "plugin-assets"
          ? url.pathname.includes("/plugin-app-assets/")
          : kind === "composer"
            ? composerFiles.has(url.pathname)
            : kind === "sidebar"
              ? url.pathname === "/api/v1/sidebar-bootstrap" ||
                (url.pathname === "/api/v1/boot" &&
                  (!url.searchParams.has("parts") ||
                    url.searchParams
                      .get("parts")
                      ?.split(",")
                      .includes("sidebarBootstrap")))
              : false;

    if (gatedSessions.has(target) && matches) {
      const startedAt = Date.now();

      if (condition?.endsWith("-loss")) {
        gateReceipts.push({
          path: url.pathname,
          startedAt,
          releasedAt: Date.now(),
          result: "503",
        });

        return new Response(null, { status: 503 });
      }

      if (!gateReleaseAt) gateReleaseAt = startedAt + 5000;

      const receipt = {
        path: url.pathname,
        startedAt,
        releasedAt: null as number | null,
        result: "pending",
      };

      gateReceipts.push(receipt);
      await pause(Math.max(0, gateReleaseAt - Date.now()));
      receipt.releasedAt = Date.now();
      receipt.result = "released";
    }

    if (!url.pathname.startsWith("/api/")) {
      if (live && installedWeb) {
        if (request.method !== "GET")
          return new Response(null, { status: 405 });

        return net.fetch(request.url, {
          method: "GET",
          headers,
          bypassCustomProtocolHandlers: true,
          signal: AbortSignal.timeout(30000),
        });
      }

      const relative = extname(url.pathname)
        ? url.pathname.slice(1)
        : "index.html";

      const path = resolve(dist, relative);

      if (!path.startsWith(resolve(dist) + "/"))
        return new Response(null, { status: 403 });

      try {
        return new Response(await readFile(path), {
          headers: {
            "content-type": mime[extname(path)] ?? "application/octet-stream",
          },
        });
      } catch {
        return new Response(null, { status: 404 });
      }
    }

    const selectedTabs =
      live && url.pathname === "/api/v1/threads/" + live.threadId + "/tabs";

    let readRpc =
      request.method === "POST" &&
      [
        "/api/v1/plugins/chat-topics/rpc/tags.list",
        "/api/v1/plugins/chat-topics/rpc/inbox.preferences.get",
      ].includes(url.pathname);

    if (
      live &&
      liveFileScope &&
      request.method === "POST" &&
      url.pathname === "/api/v1/files/list"
    ) {
      const parsed = hostFileListRequestSchema.safeParse(
        await request.clone().json(),
      );

      const scopedPath =
        parsed.success && parsed.data.path.startsWith("/")
          ? resolve(parsed.data.path)
          : null;

      const withinRoot =
        scopedPath !== null &&
        liveFileScope.roots.some(
          (root) => scopedPath === root || scopedPath.startsWith(root + "/"),
        );

      const sameHost =
        parsed.success && parsed.data.hostId === liveFileScope.hostId;

      readRpc = withinRoot && sameHost;
      report.fileListScopeCounts ??= {};

      for (const [key, value] of Object.entries({
        schemaValid: parsed.success,
        withinRoot,
        sameHost,
        hostIdPresent: parsed.success && parsed.data.hostId !== undefined,
        pathAbsolute: parsed.success && parsed.data.path.startsWith("/"),
        iconDiscovery: parsed.success && parsed.data.discovery === "icons",
        requestedRootIsAncestor:
          scopedPath !== null &&
          liveFileScope.roots.some((root) => root.startsWith(scopedPath + "/")),
      }))
        if (value)
          report.fileListScopeCounts[key] =
            (report.fileListScopeCounts[key] ?? 0) + 1;

      if (!readRpc) {
        report.policyDenials ??= {};
        report.policyDenials.fileListScope =
          (report.policyDenials.fileListScope ?? 0) + 1;
      }
    }

    if (live && request.method !== "GET") {
      report.requestTemplateCounts ??= {};

      const template =
        url.pathname.includes("/threads/") && url.pathname.endsWith("/read")
          ? "/api/v1/threads/:id/read"
          : selectedTabs
            ? "/api/v1/threads/:id/tabs"
            : readRpc
              ? url.pathname
              : "other";

      const resolved =
        template === "other"
          ? (routeTemplates.find(
              (route) =>
                route.method === request.method &&
                route.matches.test(url.pathname),
            )?.path ??
            "unclassified:" +
              createHash("sha256").update(url.pathname).digest("hex"))
          : template;

      const key = request.method + " " + resolved;
      report.requestTemplateCounts[key] =
        (report.requestTemplateCounts[key] ?? 0) + 1;
      report.requestPhaseCounts ??= {};
      const phaseKey = (report.phase ?? "unknown") + " " + key;
      report.requestPhaseCounts[phaseKey] =
        (report.requestPhaseCounts[phaseKey] ?? 0) + 1;
    }

    if (selectedTabs && ["GET", "PUT"].includes(request.method)) {
      if (!privateTabs) {
        const response = await net.fetch(origin + url.pathname, {
          headers,
          bypassCustomProtocolHandlers: true,
        });

        if (!response.ok)
          return new Response(null, { status: response.status });
        privateTabs = threadTabsResponseSchema.parse(await response.json());
      }

      if (request.method === "PUT") {
        const body = updateThreadTabsRequestSchema.parse(await request.json());

        if (body.expectedRevision !== privateTabs.revision)
          return Response.json(privateTabs, { status: 409 });
        privateTabs = { revision: privateTabs.revision + 1, tabs: body.tabs };
      }

      return Response.json(privateTabs);
    }

    if (request.method !== "GET" && !readRpc) {
      report.policyDenials ??= {};
      report.policyDenials.mutation = (report.policyDenials.mutation ?? 0) + 1;

      return new Response(null, { status: 405 });
    }

    if (
      !readRpc &&
      /\/(?:files|terminal|exec|secrets)(?:\/|$)/u.test(url.pathname)
    ) {
      report.policyDenials ??= {};
      report.policyDenials.hostIo = (report.policyDenials.hostIo ?? 0) + 1;

      return new Response(null, { status: 403 });
    }

    const response = await net.fetch(request.url, {
      method: request.method,
      headers: readRpc
        ? { ...headers, "content-type": "application/json" }
        : headers,
      ...(readRpc ? { body: await request.arrayBuffer() } : {}),
      bypassCustomProtocolHandlers: true,
      signal: AbortSignal.timeout(30000),
    });

    if (
      live?.mediaPath &&
      response.ok &&
      response.headers.get("content-type")?.startsWith("image/")
    ) {
      const normalize = (value: URL) => {
        value.searchParams.delete("thumbnailWidth");
        value.searchParams.delete("thumbnailMode");
        value.searchParams.sort();

        return value.pathname + value.search;
      };

      if (
        normalize(new URL(request.url)) ===
        normalize(new URL(live.mediaPath, origin))
      ) {
        const clone = response.clone();
        observedMediaResponses.set(
          request.url,
          clone
            .arrayBuffer()
            .then((value) =>
              value.byteLength <= 2_097_152 ? Buffer.from(value) : null,
            )
            .catch(() => null),
        );
      }
    }

    report.readStatusCounts ??= {};
    report.readStatusCounts[response.status] =
      (report.readStatusCounts[response.status] ?? 0) + 1;

    if (
      fixture &&
      report.phase?.startsWith("seed") &&
      (url.pathname.endsWith("/timeline") ||
        url.pathname === "/api/v1/server/runtime")
    ) {
      try {
        const body = await response.clone().json();
        report.apiDiagnostics ??= {};
        report.apiDiagnostics[
          url.pathname.endsWith("/timeline") ? "timeline" : "runtime"
        ] = {
          status: response.status,
          runtimePresent: typeof body.runtimeId === "string",
          rows: body.rows?.length,
        };
      } catch {}
    }

    return response;
  });

  return target;
}

const diagnosticStops = new Map<BrowserWindow, () => void>();

async function windowFor(target: Electron.Session, visible = true) {
  const win = new BrowserWindow({
    show: false,
    width: 1280,
    height: 900,
    webPreferences: {
      preload: resolve(preload),
      session: target,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  win.webContents.on("preload-error", (_event, _path, error) => {
    report.preloadError = error.name;
    void checkpoint(report.phase ?? "preload");
  });

  if (visible) win.once("ready-to-show", () => win.showInactive());
  let diagnosticPending = false;

  const diagnosticTimer = setInterval(async () => {
    if (diagnosticPending || win.isDestroyed()) return;
    diagnosticPending = true;

    try {
      const info = await bounded(
        evaluate(
          win,
          `({ready:document.readyState,visibility:document.visibilityState,native:typeof window.omnyoDesktop?.getReadReplicaScope,sidebarRows:document.querySelectorAll("a[data-sidebar-thread-id]").length,timelineRows:document.querySelectorAll("[data-timeline-row-kind]").length,resources:performance.getEntriesByType("resource").length,serviceWorkerAvailable:"serviceWorker" in navigator,secureContext:isSecureContext,serviceWorkerControlled:!!navigator.serviceWorker?.controller,sync:globalThis.__nativeSyncStatus??null,writer:globalThis.__writerProbe??null,digest:globalThis.__privateDigestProgress??null,snapshot:globalThis.__privateSnapshotProgress??null})`,
        ),
        3000,
      );

      await checkpoint(report.phase ?? "window", info);
    } catch {
    } finally {
      diagnosticPending = false;
    }
  }, 2000);

  win.on("closed", () => clearInterval(diagnosticTimer));
  diagnosticStops.set(win, () => clearInterval(diagnosticTimer));
  win.on("closed", () => diagnosticStops.delete(win));
  const id = win.webContents.id;
  windows.add(id);

  if (!visible) verifierWebContents.add(id);

  webContents.set(id, win);
  win.on("closed", () => {
    windows.delete(id);
    verifierWebContents.delete(id);
    webContents.delete(id);
  });

  await bounded(win.webContents.loadURL("about:blank"), 15000);

  if (process.argv.includes("--diagnostic")) {
    win.webContents.debugger.attach("1.3");
    await win.webContents.debugger.sendCommand("Page.enable");
    await win.webContents.debugger.sendCommand(
      "Page.addScriptToEvaluateOnNewDocument",
      {
        source: `(()=>{const c={idleScheduled:0,idleFired:0,snapshotPuts:0,snapshotPutSuccess:0,snapshotPutError:0,thumbnailResponses:0,thumbnailFailures:0};globalThis.__writerProbe=c;const idle=window.requestIdleCallback;if(idle)window.requestIdleCallback=(fn,options)=>{c.idleScheduled++;return idle.call(window,deadline=>{c.idleFired++;return fn(deadline)},options)};const put=IDBObjectStore.prototype.put;IDBObjectStore.prototype.put=function(...args){const result=put.apply(this,args);if(this.name==='snapshots'){c.snapshotPuts++;result.addEventListener('success',()=>c.snapshotPutSuccess++,{once:true});result.addEventListener('error',()=>c.snapshotPutError++,{once:true});}return result;};const nativeFetch=window.fetch;window.fetch=async(...args)=>{const response=await nativeFetch(...args);const url=String(args[0]?.url??args[0]);if(url.includes('thumbnailWidth')){c.thumbnailResponses++;if(!response.ok)c.thumbnailFailures++;c.thumbnailStatus=response.status;}return response;};})();`,
      },
    );
  }

  return win;
}

const cacheDiagnostic = `(() => {const target=document.querySelector('[data-sidebar-thread-id]')??document.body.firstElementChild;const key=Object.keys(target??{}).find(key=>key.startsWith('__reactFiber'));let fiber=key?target[key]:null;let client=null;for(let i=0;fiber&&i<150;i++,fiber=fiber.return){for(const value of [fiber.memoizedProps?.client,fiber.memoizedProps?.value])if(typeof value?.getQueryCache==='function'){client=value;break;}if(client)break;}if(!client)return {clientFound:false};const all=client.getQueryCache().getAll();const runtime=all.find(q=>q.queryKey[0]==='threadOpenRuntimeIdentity')?.state.data;return {clientFound:true,queryCount:all.length,queries:all.filter(q=>['threadDetailBootstrap','threadTimeline','threadOpenRuntimeIdentity'].includes(q.queryKey[0])).map(q=>({kind:q.queryKey[0],status:q.state.status,fetch:q.state.fetchStatus,active:q.isActive(),dataPresent:!!q.state.data,rows:q.state.data?.rows?.length,runtimePresent:typeof q.state.data?.runtimeId==='string',runtimeMatches:q.state.data?.runtimeId===runtime,archived:q.state.data?.archivedAt!==null,deltaPresent:q.state.data?.delta!==undefined}))};})()`;

const snapshotQuery = `async () => { const expected=${JSON.stringify(fixture?.threadPath?.split("/").at(-1) ?? null)};const native=await window.omnyoDesktop?.getReadReplicaScope?.();if(!native){globalThis.__nativeSyncStatus={scopePresent:false};return null;}if(!(await indexedDB.databases()).some(db=>db.name==='omnyo-thread-open-snapshots')){globalThis.__nativeSyncStatus={scopePresent:true,dbPresent:false};return null;}const db=await new Promise((ok,no)=>{const r=indexedDB.open('omnyo-thread-open-snapshots');r.onsuccess=()=>ok(r.result);r.onerror=()=>no();});if(!db.objectStoreNames.contains('snapshots')){db.close();return null;}const rows=await new Promise((ok,no)=>{const r=db.transaction('snapshots','readonly').objectStore('snapshots').getAll();r.onsuccess=()=>ok(r.result);r.onerror=()=>no();});db.close();const valid=r=>{try{return (!expected || (r.threadId===expected && r.thumbnails?.length>0)) && r.timeline?.rows?.some(m=>m.kind==='conversation'&&m.role==='assistant'&&m.text.trim().length>0) && r.origin===location.origin && JSON.parse(r.scope)[0]===JSON.stringify([native.serverOrigin,native.serverIdentity]);}catch{return false;}};globalThis.__nativeSyncStatus={scopePresent:true,dbPresent:true,records:rows.length,eligible:rows.filter(valid).length,blobs:rows.reduce((n,r)=>n+(r.thumbnails?.length??0),0)};const row=rows.find(r=>valid(r)&&r.thumbnails?.length)??rows.find(valid);if(!row)return null;const a=[...document.querySelectorAll('a[data-sidebar-thread-id]')].find(a=>a.getAttribute('data-sidebar-thread-id')===row.threadId);return {href:a?.getAttribute('href')??('/projects/'+row.projectId+'/threads/'+row.threadId),coverage:row.coverage??null,images:row.thumbnails?.length??0,bytes:(row.thumbnails??[]).reduce((n,t)=>n+(t.blob?.size||0),0),scopeVerified:true,textRows:row.timeline.rows.filter(m=>m.kind==='conversation'&&m.role==='assistant'&&m.text.trim().length>0).length}; }`;

function probe(href: string) {
  const expectedText = fixture
    ? "Performance answer 39. This synthetic completed message is readable."
    : null;

  return `(() => {
    const expected=${JSON.stringify(href)}, expectedText=${JSON.stringify(expectedText)}, privateRead=${JSON.stringify(!!live)}, expectedTitle=${JSON.stringify(live ? liveTitle : "Performance fixture A")}, expectedMediaPath=${JSON.stringify(live?.mediaPath ?? "")}, expectedMediaDigest=${JSON.stringify(liveViewedMediaDigest || liveMediaDigest)}, expectedCommonRow=${JSON.stringify(live?.commonRowId ?? null)}, expectedMediaRows=${JSON.stringify(live?.mediaRowIds ?? [])};
    if(privateRead&&!globalThis.__qaStartup){
      const d=globalThis.__qaStartup={priority:[],messages:[],appEntryResources:[],bootstrapResources:[],routeResources:[],routeEvents:[],frameChanges:[],rootMutationMs:null,evaluationStart:'unobserved'};let assigned;
      Object.defineProperty(window,'__omnyoPrioritizeSavedRead',{configurable:true,get:()=>assigned,set:fn=>{assigned=typeof fn==='function'?function(...args){const item={caller:args[0]==='preload'?'preload':'boot',startMs:performance.now(),settledMs:null,outcome:null,signalBeforeCall:null};d.priority.push(item);const value=fn.apply(this,args);Promise.resolve(value).then(()=>{item.settledMs=performance.now();const signal=d.messages.filter(m=>['painted','missing','closed'].includes(m.kind)&&m.atMs<=item.settledMs).at(-1);item.outcome=signal?.kind??(item.caller==='boot'?'timeout-or-unobserved':'unobserved');item.signalBeforeCall=signal?signal.atMs<item.startMs:null;});return value;}:fn;}});
      addEventListener('message',event=>{if(event.origin===location.origin&&event.data?.type==='omnyo-saved-document'&&['content','painted','missing','closed','sidebar'].includes(event.data.kind)&&d.messages.length<24)d.messages.push({kind:event.data.kind,atMs:performance.now()});});
      const resources=new PerformanceObserver(list=>{for(const e of list.getEntries()){const url=new URL(e.name),path=url.pathname;const kind=path.endsWith('/timeline')?'timeline':path==='/api/v1/team/me'?'team':path==='/api/v1/server/runtime'?'runtime':path==='/api/v1/sidebar-bootstrap'?'sidebar':path==='/api/v1/boot'||path==='/api/v1/system/config'?'system-config':path.startsWith('/api/v1/threads/')&&path.split('/').length===5?'metadata':path.endsWith('/attachments/content')||path.includes('/host-files/')?'image':null;if(kind&&d.routeResources.length<80)d.routeResources.push({kind,startMs:e.startTime,responseStartMs:e.responseStart,responseEndMs:e.responseEnd,transferBytes:e.transferSize});if(!path.endsWith('.js'))continue;const rows=path.includes('/startup-shell-')||path.includes('/app-entry-')?d.appEntryResources:path.includes('/app-')?d.bootstrapResources:null;if(rows&&rows.length<8)rows.push({startMs:e.startTime,responseEndMs:e.responseEnd,initiatorType:e.initiatorType});}});resources.observe({type:'resource',buffered:true});
      addEventListener('omnyo-route-reads-ready',async()=>{const id=expected.split('/').at(-1),paths=['/api/v1/threads/'+id+'?include=environment,host','/api/v1/threads/'+id+'/timeline?deferContent=false&deltaFormat=assistant-text-append-v1&runtimeIdentity=server-v1','/api/v1/server/runtime','/api/v1/sidebar-bootstrap','/api/v1/team/me'];const rows=await Promise.all(paths.map(async path=>{try{const pending=window.__omnyoPeekRouteRead?.(new URL(path,location.origin));if(!pending)return {status:null};const r=await pending;const text=await r.text();return {status:r.status,bytes:text.length,data:JSON.parse(text)};}catch{return {status:'failed'};}}));const [meta,timeline,runtime,sidebar,team]=rows;const principal=sidebar.data?.readPrincipal??team.data;let boot={};try{const r=await window.__omnyoBootV1.promise;const data=JSON.parse(r.text);boot={status:r.status,serverIdentityPresent:typeof data.serverIdentity==='string'&&!!data.serverIdentity,configStatus:data.parts?.systemConfig?.status,ownerConfigured:typeof data.parts?.systemConfig?.body?.generalSettings?.onboardingCompletedAt==='string'};}catch{boot={failed:true};}const list=timeline.data?.rows??[];d.predicates={statuses:rows.map(r=>r.status),responseTextCodeUnits:rows.map(r=>r.bytes??null),metadataIdMatches:meta.data?.id===id,projectMatches:!${JSON.stringify(liveProjectId)}||meta.data?.projectId===${JSON.stringify(liveProjectId)},visible:meta.data?.visibility==='visible',notDeleted:meta.data?.deletedAt===null,notArchived:meta.data?.archivedAt===null,principalPresent:typeof principal?.userId==='string',principalOwner:principal?.role==='owner',principalRoleValid:['owner','admin','member'].includes(principal?.role),hasExecutionHost:principal?.hasExecutionHost===true,onboardingComplete:typeof team.data?.onboardingCompletedAt==='number',runtimePresent:typeof runtime.data?.runtimeId==='string',timelineRuntimeMatches:timeline.data?.runtimeId===runtime.data?.runtimeId,timelineDeltaPresent:timeline.data?.delta!==undefined,timelineRows:list.length,boot};},{once:true});
      for(const type of ['omnyo-app-route','popstate','hashchange','pagehide','visibilitychange','omnyo-saved-read-revoked'])addEventListener(type,()=>{if(d.routeEvents.length<24)d.routeEvents.push({type,atMs:performance.now(),samePath:location.pathname===expected,visibility:document.visibilityState,earlyInstalled:typeof window.__omnyoEarlyLiveImages?.read==='function',earlyFrames:document.querySelectorAll('iframe[data-early-live-read]').length});},true);
      const roots=new MutationObserver(records=>{for(const record of records)for(const [kind,nodes]of [['added',record.addedNodes],['removed',record.removedNodes]])for(const node of nodes){if(node.nodeType!==1)continue;const frames=[...(node.matches?.('iframe[data-early-live-read]')?[node]:[]),...(node.querySelectorAll?.('iframe[data-early-live-read]')??[])];for(const frame of frames)if(d.frameChanges.length<24)d.frameChanges.push({kind,atMs:performance.now(),rows:frame.contentDocument?.querySelectorAll('[data-timeline-row-id]').length??null});}if(d.rootMutationMs===null&&document.querySelector('#root')?.childElementCount)d.rootMutationMs=performance.now();});roots.observe(document,{subtree:true,childList:true});setTimeout(()=>{resources.disconnect();roots.disconnect();},60000);
    }
    globalThis.__startNativeReadProbe=(epoch=0)=>{
      globalThis.__stopNativeReadProbe?.();
      if(privateRead){globalThis.__privateReadNodes={};globalThis.__privateSurfaceNodes={};globalThis.__privateImageFramePromise=null;globalThis.__privateImageAction=null;}
      const proof={commonTextMs:null,shellMs:null,textMs:null,imageMs:null,titleMs:null,sidebarMs:null,sidebarFirstVisibleMs:null,sidebarAlreadyVisible:false,blobImage:false,timeOrigin:performance.timeOrigin,epoch,timeout:false,firstRafMs:null,mutationMs:null,imageMountMs:null,imageReadyMs:null,liveHandoffMs:null,longTasks:[],observerScans:0,observerCpuMs:0,observerCpuThroughTextMs:null,surfaces:{}};
      globalThis.__nativeChatReadProof=proof;
      let raf=0,dirty=true,candidates=[],rootObserved=false,tasks=null;
      const watched=new WeakSet(),observers=[],mediaMatches=new WeakMap();
      const mediaKey=(src)=>{try{const u=new URL(src,location.href);if(u.origin!==location.origin)return null;u.searchParams.delete('thumbnailWidth');u.searchParams.delete('thumbnailMode');u.searchParams.sort();return u.pathname+'?'+u.searchParams.toString();}catch{return null;}};
      const hasExpectedSource=image=>{
        const key=mediaKey(expectedMediaPath);
        return key!==null&&[image.getAttribute('data-enrolled-thumbnail-src'),image.getAttribute('data-markdown-image-original-src'),image.currentSrc,image.getAttribute('src')].some(src=>src&&mediaKey(src)===key);
      };
      const privateImageMatches=image=>{
        if(!image?.complete||image.naturalWidth<=32||image.naturalHeight<=32)return false;
        if(expectedMediaRows.length&&!expectedMediaRows.includes(image.closest('[data-timeline-row-id]')?.getAttribute('data-timeline-row-id')))return false;
        if(hasExpectedSource(image))return true;
        const src=image.currentSrc;
        if(!/^(blob:|data:)/.test(src))return false;
        const cached=mediaMatches.get(image);
        if(cached?.src===src)return cached.matches===true;
        const pending={src,matches:null};
        mediaMatches.set(image,pending);
        fetch(src).then(r=>r.arrayBuffer()).then(bytes=>crypto.subtle.digest('SHA-256',bytes)).then(bytes=>{
          pending.matches=Array.from(new Uint8Array(bytes)).map(v=>v.toString(16).padStart(2,'0')).join('')===expectedMediaDigest;
          dirty=true;
        }).catch(()=>{pending.matches=false;});
        return false;
      };
      globalThis.__privateExpectedImageInRows=rows=>{
        const imgs=rows.flatMap(row=>[...row.querySelectorAll('img')]);
        return imgs.find(hasExpectedSource)??imgs.find(privateImageMatches)??null;
      };
      const clip=(el,rect)=>{const view=el.ownerDocument.defaultView;let r={left:Math.max(0,rect.left),top:Math.max(0,rect.top),right:Math.min(view.innerWidth,rect.right),bottom:Math.min(view.innerHeight,rect.bottom)};for(let p=el.parentElement;p;p=p.parentElement){const s=view.getComputedStyle(p);if(/hidden|clip|auto|scroll/.test(s.overflowX+s.overflowY)){const c=p.getBoundingClientRect();r={left:Math.max(r.left,c.left),right:Math.min(r.right,c.right),top:Math.max(r.top,c.top),bottom:Math.min(r.bottom,c.bottom)};}}return r;};
      const checkVisible=(el,frame)=>{
        if(!el||!el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))return false;
        let r=clip(el,el.getBoundingClientRect());if(r.right<=r.left||r.bottom<=r.top)return false;
        if(frame){if(!frame.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))return false;const f=frame.getBoundingClientRect();const outer=clip(frame,{left:f.left+r.left,top:f.top+r.top,right:f.left+r.right,bottom:f.top+r.bottom});if(outer.right<=outer.left||outer.bottom<=outer.top)return false;const x=(outer.left+outer.right)/2,y=(outer.top+outer.bottom)/2;const top=document.elementFromPoint(x,y);if(top!==frame)return false;r={left:x-f.left,right:x-f.left,top:y-f.top,bottom:y-f.top};}
        const hit=el.ownerDocument.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2);return !!hit&&(el.contains(hit)||hit.contains(el));
      };
      let visibleInScan=null;
      const visible=(el,frame)=>{
        if(!el)return false;
        if(visibleInScan?.has(el))return visibleInScan.get(el);
        const result=checkVisible(el,frame);
        visibleInScan?.set(el,result);
        return result;
      };
      const watch=(doc)=>{if(!doc?.documentElement||watched.has(doc))return;watched.add(doc);const o=new MutationObserver(()=>{dirty=true;});o.observe(doc.documentElement,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['style','class','hidden','src','srcset','data-enrolled-thumbnail-src','data-markdown-image-original-src']});observers.push(o);};
      const lookup=()=>{
        dirty=false;watch(document);const contexts=[];const id=expected.split('/').at(-1);
        const live=document.querySelector('[data-chat-read-thread="'+id+'"]')??document.querySelector('[data-thread-initial-load="'+id+'"]');
        if(live)contexts.push({doc:document,frame:null,root:live,surface:'canonical'});
        for(const frame of document.querySelectorAll('iframe[data-native-saved-reader],iframe[data-early-live-read]')){try{const doc=frame.contentDocument;watch(doc);const early=frame.hasAttribute('data-early-live-read');const root=doc?.querySelector(early?'main':'main[aria-label="Saved conversation"]');if(root&&(!early||frame.dataset.threadId===id))contexts.push({doc,frame,root,surface:early?'early-live-iframe':'saved-iframe'});if(!frame.__qaObserved){frame.__qaObserved=true;frame.addEventListener('load',()=>{dirty=true;},{once:true});}}catch{}}
        candidates=contexts.map(c=>{const row=[...c.root.querySelectorAll('[data-timeline-row-kind="assistant"]')].find(el=>expectedText?el.textContent.includes(expectedText):el.textContent.trim().length>0&&(!privateRead||visible(el,c.frame)))??null;for(const image of c.root.querySelectorAll('img'))if(!image.complete)image.addEventListener('load',()=>{dirty=true;},{once:true});const image=privateRead?([...c.root.querySelectorAll('img')].find(el=>privateImageMatches(el)&&visible(el,c.frame))??[...c.root.querySelectorAll('img')].find(el=>mediaKey(el.getAttribute('data-enrolled-thumbnail-src')||el.getAttribute('data-markdown-image-original-src')||el.currentSrc||el.src)===mediaKey(expectedMediaPath))):row?.querySelector('img')??(c.frame?c.root.querySelector('img'):null);const sidebar=[...c.doc.querySelectorAll('a[data-sidebar-thread-id]')].find(el=>el.getAttribute('href')===expected)??null;const title=[...c.doc.querySelectorAll('h1,[data-testid="thread-header-title"]')].find(el=>el.textContent.trim()===expectedTitle)??sidebar;const anySidebar=[...c.doc.querySelectorAll('a[data-sidebar-thread-id]')].find(el=>(privateRead||/^(Performance fixture A|Heavy render fixture|Coverage decoy [0-9]+)$/.test(el.textContent.trim()))&&visible(el,c.frame))??null;const commonRow=expectedCommonRow?[...c.root.querySelectorAll('[data-timeline-row-id]')].find(el=>el.getAttribute('data-timeline-row-id')===expectedCommonRow):row;return {...c,row,image,sidebar,title,anySidebar,commonRow};});
        const outerSidebar=[...document.querySelectorAll('a[data-sidebar-thread-id]')].find(el=>el.getAttribute('href')===expected)??null;
        if(outerSidebar&&!candidates.some(c=>!c.frame))candidates.push({doc:document,frame:null,root:null,row:null,image:null,sidebar:outerSidebar,title:outerSidebar,surface:'canonical'});
        if(location.pathname===expected&&candidates.some(c=>c.row)&&proof.mutationMs===null)proof.mutationMs=performance.now()-epoch;
        if(location.pathname===expected&&candidates.some(c=>c.image)&&proof.imageMountMs===null)proof.imageMountMs=performance.now()-epoch;
      };
      const captureVisibleImage=(image,at)=>{const capturedSource=image.currentSrc, row=image.closest('[data-timeline-row-id]')?.getAttribute('data-timeline-row-id')??'', width=image.naturalWidth,height=image.naturalHeight;const canvas=image.ownerDocument.createElement('canvas');canvas.width=${JSON.stringify(live?.expectedPixelWidth ?? 720)};canvas.height=${JSON.stringify(live?.expectedPixelHeight ?? 1560)};const ctx=canvas.getContext('2d');ctx.drawImage(image,0,0,canvas.width,canvas.height);const pixelBytes=ctx.getImageData(0,0,canvas.width,canvas.height).data;const sourceBytes=/^(blob:|data:)/.test(capturedSource)?fetch(capturedSource,{signal:AbortSignal.timeout(10000)}).then(r=>r.arrayBuffer()):Promise.resolve(null);const hash=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))).map(v=>v.toString(16).padStart(2,'0')).join('');globalThis.__privateImageFramePromise=(async()=>{const result={verificationOrigin:'captured-visible-frame',privateCapturedSource:capturedSource,confirmedImageFrameMs:at,imageCompleteForVerification:true,imageWidth:width,imageHeight:height,pixelRasterWidth:canvas.width,pixelRasterHeight:canvas.height,imageRowDigest:await hash(new TextEncoder().encode(row)),decodedPixelDigest:await hash(pixelBytes),imageSourceDigest:await hash(new TextEncoder().encode(capturedSource))};const bytes=await sourceBytes;if(bytes){result.sourceByteDigest=await hash(bytes);result.sourceByteCount=bytes.byteLength;const bitmap=await createImageBitmap(new Blob([bytes]));result.encodedImageWidth=bitmap.width;result.encodedImageHeight=bitmap.height;ctx.clearRect(0,0,canvas.width,canvas.height);ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);result.canonicalPixelDigest=await hash(ctx.getImageData(0,0,canvas.width,canvas.height).data);bitmap.close();}return result;})().catch(()=>({verificationOrigin:'captured-visible-frame-failed'}));};
      const pixels=(image)=>{if(privateRead)return privateImageMatches(image);if(!image?.complete||image.naturalWidth!==160||image.naturalHeight!==90)return null;try{const canvas=image.ownerDocument.createElement('canvas');canvas.width=160;canvas.height=90;const ctx=canvas.getContext('2d');ctx.drawImage(image,0,0);const data=[Array.from(ctx.getImageData(10,10,1,1).data),Array.from(ctx.getImageData(150,80,1,1).data)];return [[53,121,166],[42,114,80]].every((rgb,i)=>rgb.every((v,c)=>Math.abs(v-data[i][c])<=6))?data:null;}catch{return null;}};
      lookup();for(const c of candidates)if(c.anySidebar){proof.sidebarFirstVisibleMs=0;if(privateRead)globalThis.__privateReadNodes={...globalThis.__privateReadNodes,sidebarFirst:c.anySidebar};if(!privateRead)proof.sidebarFirstVisibleTitle=c.anySidebar.textContent.trim();proof.sidebarFirstVisibleSurface=c.surface;break;}for(const c of candidates)if(visible(c.title,c.frame)){proof.titleMs=0;proof.titleSurface=c.surface;break;}for(const c of candidates)if(visible(c.sidebar,c.frame)){proof.sidebarMs=0;proof.sidebarAlreadyVisible=true;proof.sidebarSurface=c.surface;break;}
      try{tasks=new PerformanceObserver(list=>{for(const entry of list.getEntries())if(proof.longTasks.length<20)proof.longTasks.push({start:entry.startTime-epoch,duration:entry.duration});});tasks.observe({entryTypes:['longtask']});}catch{}
      const stop=()=>{cancelAnimationFrame(raf);for(const o of observers)o.disconnect();tasks?.disconnect();};globalThis.__stopNativeReadProbe=stop;
      const handoff=()=>{if(!['saved-iframe','early-live-iframe'].includes(proof.textSurface)){proof.liveHandoffMs=proof.textMs;return;}let pending=false;const done=()=>{observer.disconnect();document.removeEventListener('omnyo-chat-read-painted',queue);document.removeEventListener('load',queue,true);clearTimeout(timer);};const check=()=>{pending=false;dirty=true;lookup();const live=candidates.find(c=>c.surface==='canonical'&&c.root?.matches('[data-chat-read-thread][data-chat-read-painted]')&&c.root.getAttribute('data-chat-read-painted')===expected);if(live&&visible(live.row,null)&&visible(live.image,null)&&pixels(live.image)){proof.liveHandoffMs=performance.now()-epoch;proof.handoffImageWidth=live.image.naturalWidth;proof.handoffImageHeight=live.image.naturalHeight;if(!privateRead){proof.handoffPixels=pixels(live.image);proof.handoffRowId=live.row.getAttribute('data-timeline-row-id');}else globalThis.__privateHandoffNodes={text:live.row,image:live.image,title:live.title,sidebarFirst:live.anySidebar};done();}};const queue=()=>{if(!pending){pending=true;requestAnimationFrame(check);}};const observer=new MutationObserver(queue);observer.observe(document.documentElement,{subtree:true,childList:true,attributes:true});document.addEventListener('omnyo-chat-read-painted',queue);document.addEventListener('load',queue,true);const timer=setTimeout(done,45000);globalThis.__stopNativeReadProbe=()=>{stop();done();};queue();};
      function scan(){const scanStarted=performance.now();visibleInScan=new WeakMap();try{
        if(dirty||!rootObserved){lookup();rootObserved=!!document.documentElement;}
        if(proof.firstRafMs===null)proof.firstRafMs=performance.now()-epoch;
        if(proof.shellMs===null){const shell=document.querySelector('iframe[data-native-saved-reader]')??document.querySelector('main')??document.querySelector('[data-thread-initial-load]');if(visible(shell,null))proof.shellMs=performance.now()-epoch;}
        if(location.pathname===expected)for(const c of candidates){
          const surface=proof.surfaces[c.surface]??(proof.surfaces[c.surface]={textMs:null,titleMs:null,sidebarMs:null,commonTextMs:null});const surfaceNodes=privateRead?(globalThis.__privateSurfaceNodes[c.surface]??(globalThis.__privateSurfaceNodes[c.surface]={})):null;
          if(surface.textMs===null&&visible(c.row,c.frame)){surface.textMs=performance.now()-epoch;if(surfaceNodes)surfaceNodes.text=c.row;}
          if(surface.titleMs===null&&visible(c.title,c.frame)){surface.titleMs=performance.now()-epoch;if(surfaceNodes)surfaceNodes.title=c.title;}
          if(surface.sidebarMs===null&&visible(c.anySidebar,c.frame)){surface.sidebarMs=performance.now()-epoch;if(surfaceNodes)surfaceNodes.sidebar=c.anySidebar;}
          if(surface.commonTextMs===null&&c.commonRow?.textContent.trim()&&visible(c.commonRow,c.frame)){surface.commonTextMs=performance.now()-epoch;if(surfaceNodes)surfaceNodes.commonText=c.commonRow;}

          if(proof.commonTextMs===null&&c.commonRow?.textContent.trim()&&visible(c.commonRow,c.frame)){proof.commonTextMs=performance.now()-epoch;proof.commonTextSurface=c.surface;if(privateRead)globalThis.__privateReadNodes={...globalThis.__privateReadNodes,commonText:c.commonRow};}
          if(proof.sidebarFirstVisibleMs===null&&c.anySidebar&&visible(c.anySidebar,c.frame)){proof.sidebarFirstVisibleMs=performance.now()-epoch;if(privateRead)globalThis.__privateReadNodes={...globalThis.__privateReadNodes,sidebarFirst:c.anySidebar};if(!privateRead)proof.sidebarFirstVisibleTitle=c.anySidebar.textContent.trim();proof.sidebarFirstVisibleSurface=c.surface;}
          if(proof.titleMs===null&&visible(c.title,c.frame)){proof.titleMs=performance.now()-epoch;proof.titleSurface=c.surface;if(privateRead)globalThis.__privateReadNodes={...globalThis.__privateReadNodes,title:c.title};}
          if(proof.sidebarMs===null&&visible(c.sidebar,c.frame)){proof.sidebarMs=performance.now()-epoch;proof.sidebarSurface=c.surface;}
          if(proof.textMs===null&&visible(c.row,c.frame)){proof.textMs=performance.now()-epoch;proof.observerCpuThroughTextMs=proof.observerCpuMs+performance.now()-scanStarted;proof.textSurface=c.surface;if(!privateRead)proof.rowId=c.row.getAttribute('data-timeline-row-id');if(privateRead)globalThis.__privateReadNodes={...globalThis.__privateReadNodes,text:c.row};proof.exactTextVerified=expectedText!==null;proof.mountedBodyCount=[...c.root.querySelectorAll('[data-timeline-row-kind]')].filter(el=>el.getBoundingClientRect().height>0).length;const rect=c.row.getBoundingClientRect();proof.targetGeometry={x:rect.x,y:rect.y,width:rect.width,height:rect.height};proof.targetGeometrySpace=c.frame?'iframe':'top';if(c.frame){const f=c.frame.getBoundingClientRect();proof.targetFrameGeometry={x:f.x,y:f.y,width:f.width,height:f.height};}}
          if(proof.imageReadyMs===null&&c.image?.complete&&c.image.naturalWidth>0)proof.imageReadyMs=performance.now()-epoch;
          if(proof.imageMs===null&&visible(c.image,c.frame)){const data=pixels(c.image);if(data){proof.imageWidth=c.image.naturalWidth;proof.imageHeight=c.image.naturalHeight;if(!privateRead)proof.imagePixels=data;else {proof.intendedMediaVerified=true;globalThis.__privateReadNodes={...globalThis.__privateReadNodes,image:c.image};}proof.blobImage=c.image.currentSrc.startsWith('blob:');proof.imageSurface=c.surface;proof.imageMs=performance.now()-epoch;if(privateRead)captureVisibleImage(c.image,proof.imageMs);if(globalThis.__privateImageAction){proof.imageFromLastActionMs=performance.now()-globalThis.__privateImageAction.at;proof.lastImageAction=globalThis.__privateImageAction.kind;proof.imageHadViewportIntersectionBeforeLastAction=globalThis.__privateImageAction.alreadyVisible;}}}
        }
        if(proof.textMs!==null&&proof.imageMs!==null&&proof.titleMs!==null&&(!${JSON.stringify(condition === "startup-shell-hold")}||proof.sidebarFirstVisibleMs!==null)){stop();handoff();return;}
        if(performance.now()-epoch>45000){proof.timeout=true;stop();return;}
        raf=requestAnimationFrame(scan);
      }finally{visibleInScan=null;proof.observerScans++;proof.observerCpuMs+=performance.now()-scanStarted;}}
      raf=requestAnimationFrame(scan);
    };
    globalThis.__startNativeReadProbe();
  })();`;
}

async function collect(win: BrowserWindow, kind: string, expectImage = true) {
  let result: {
    textMs: number | null;
    imageMs: number | null;
    sidebarMs: number | null;
    titleMs: number | null;
    sidebarFirstVisibleMs?: number | null;
    sidebarCensoredMs?: number;
    timeout: boolean;
    timeOrigin: number;
    epoch: number;
  } | null = null;

  for (let n = 0; n < 100; n++) {
    result = await evaluate(win, "globalThis.__nativeChatReadProof || null");

    if (
      result &&
      ((result.textMs !== null &&
        (!expectImage || result.imageMs !== null) &&
        result.titleMs !== null) ||
        result.timeout)
    )
      break;
    await pause(500);
  }

  if (live && result && result.sidebarFirstVisibleMs == null) {
    const sidebarDeadline = Date.now() + 1500;

    do {
      await pause(100);
      result = await evaluate(win, "globalThis.__nativeChatReadProof || null");
    } while (
      Date.now() < sidebarDeadline &&
      result &&
      result.sidebarFirstVisibleMs == null
    );

    if (result && result.sidebarFirstVisibleMs == null)
      result.sidebarCensoredMs = await evaluate(
        win,
        "performance.now()-globalThis.__nativeChatReadProof.epoch",
      );
  }

  report.cases.push({
    kind,
    imageExpected: expectImage,
    ...result,
    webSource: await evaluate(
      win,
      "(()=>{const value=document.querySelector('meta[name=omnyo-web-source]')?.content??null;return value&&/^[a-f0-9]{40,64}$/.test(value)?value:null;})()",
    ),
    ...(live
      ? {
          startupDiagnostics: await evaluate(
            win,
            "({...globalThis.__qaStartup,frames:[...document.querySelectorAll('iframe[data-early-live-read]')].map(f=>({readyState:f.contentDocument?.readyState??null,rows:f.contentDocument?.querySelectorAll('[data-timeline-row-id]').length??0,rect:(()=>{const r=f.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};})()}))})",
          ),
        }
      : {}),
    confirmedPaintAt:
      result &&
      result.textMs !== null &&
      (!expectImage || result.imageMs !== null)
        ? result.timeOrigin +
          result.epoch +
          Math.max(result.textMs, expectImage ? result.imageMs! : 0)
        : null,
  });
  await checkpoint(kind);

  return result;
}

async function recordHandoff(win: BrowserWindow) {
  const row = [...report.cases]
    .reverse()
    .find(
      (value) =>
        typeof value === "object" &&
        value !== null &&
        Reflect.get(value, "imageExpected") !== undefined,
    );

  if (
    typeof row !== "object" ||
    row === null ||
    !["saved-iframe", "early-live-iframe"].includes(
      String(Reflect.get(row, "textSurface")),
    )
  )
    return;
  const deadline = Date.now() + (condition?.includes("offline") ? 500 : 15000);
  let handoff: number | null = null;

  do {
    handoff = await evaluate(
      win,
      "globalThis.__nativeChatReadProof?.liveHandoffMs??null",
    );

    if (handoff !== null) break;
    await pause(200);
  } while (Date.now() < deadline);

  Reflect.set(row, "liveHandoffMs", handoff);
  await checkpoint(report.phase ?? "handoff");
}

async function measure(
  target: Electron.Session,
  href: string,
  kind: string,
  expectImage = true,
) {
  const win = await windowFor(target);

  if (!win.webContents.debugger.isAttached())
    win.webContents.debugger.attach("1.3");
  await win.webContents.debugger.sendCommand("Page.enable");
  await checkpoint(kind);
  await win.webContents.debugger.sendCommand(
    "Page.addScriptToEvaluateOnNewDocument",
    { source: probe(href) },
  );
  await bounded(win.webContents.loadURL(origin + href), 60000);
  await collect(win, kind, live ? false : expectImage);

  if (live) {
    await collectPrivateDigests(win, kind);

    if (
      expectImage &&
      (await evaluate(win, "globalThis.__nativeChatReadProof?.imageMs===null"))
    )
      await jumpToPrivateImage(win, kind);
  }

  if (!live) await recordHandoff(win);

  if (condition) {
    report.cases.push({
      kind: "paint-gate-state",
      checkedAt: Date.now(),
      gates: gateReceipts.map((gate) => ({ ...gate })),
    });

    if (gateReleaseAt > Date.now())
      await pause(gateReleaseAt - Date.now() + 200);
  }

  win.destroy();
}

async function startReadProfile(win: BrowserWindow) {
  const profiling = process.argv.includes("--profile-only");

  if (profiling) {
    if (!win.webContents.debugger.isAttached())
      win.webContents.debugger.attach("1.3");
    await win.webContents.debugger.sendCommand("Profiler.enable");
    await win.webContents.debugger.sendCommand("Profiler.start");
  }

  return profiling;
}

async function finishReadProfile(
  win: BrowserWindow,
  kind: string,
  visible?: { epoch: number; textMs: number | null } | null,
) {
  const { profile } =
    await win.webContents.debugger.sendCommand("Profiler.stop");

  const nodes = new Map<
    number,
    {
      callFrame: {
        functionName: string;
        url: string;
        lineNumber?: number;
        columnNumber?: number;
      };
      children?: number[];
    }
  >(profile.nodes.map((node: { id: number }) => [node.id, node]));

  const parents = new Map<number, number>();

  for (const [id, node] of nodes)
    for (const child of node.children ?? []) parents.set(child, id);
  const counts = new Map<number, { self: number; total: number }>();
  let start = profile.startTime;
  let end = profile.endTime;

  if (visible) {
    const { metrics } = await win.webContents.debugger.sendCommand(
      "Performance.getMetrics",
    );

    const navigationStart = metrics.find(
      (metric: { name: string }) => metric.name === "NavigationStart",
    )?.value;

    if (!Number.isFinite(navigationStart) || visible.textMs === null)
      throw new Error("Missing renderer clock or first visible text");
    start = Math.round(navigationStart * 1_000_000 + visible.epoch * 1_000);
    end = start + Math.round(visible.textMs * 1_000);

    if (start < profile.startTime || end > profile.endTime)
      throw new Error("First-paint window outside CPU profile");
  }

  let timestamp = profile.startTime;
  let samples = 0;

  for (let i = 0; i < (profile.samples?.length ?? 0); i++) {
    const id = profile.samples[i];
    const next = timestamp + (profile.timeDeltas?.[i] ?? 0);

    const duration = Math.max(
      0,
      Math.min(end, next) - Math.max(start, timestamp),
    );

    timestamp = next;

    if (duration === 0) continue;
    samples++;

    if (!counts.has(id)) counts.set(id, { self: 0, total: 0 });
    counts.get(id)!.self += duration;
    let current: number | undefined = id;

    while (current !== undefined) {
      if (!counts.has(current)) counts.set(current, { self: 0, total: 0 });
      counts.get(current)!.total += duration;
      current = parents.get(current);
    }
  }

  const publicScript = (url: string) => {
    const name = url.split("/").at(-1)?.split("?")[0] ?? "";

    return /^[-A-Za-z0-9_.]+\.js$/.test(name) &&
      existsSync(join(dist, "assets", name))
      ? name
      : "";
  };

  const top = [...counts]
    .map(([id, count]) => ({
      function:
        !live ||
        publicScript(nodes.get(id)?.callFrame.url ?? "") ||
        ["(idle)", "(program)", "(garbage collector)", "(root)"].includes(
          nodes.get(id)?.callFrame.functionName ?? "",
        )
          ? (nodes.get(id)?.callFrame.functionName ?? "")
          : "",
      script: live
        ? publicScript(nodes.get(id)?.callFrame.url ?? "")
        : (nodes.get(id)?.callFrame.url ?? "").split("/").at(-1)?.split("?")[0],
      lineNumber: nodes.get(id)?.callFrame.lineNumber,
      columnNumber: nodes.get(id)?.callFrame.columnNumber,
      selfMs: count.self / 1000,
      totalMs: count.total / 1000,
    }))
    .sort((a, b) => b.selfMs - a.selfMs)
    .slice(0, 20);

  report.cases.push({
    kind,
    spanMs: (end - start) / 1000,
    samples,
    top,
  });
}

async function tap(
  win: BrowserWindow,
  href: string,
  kind: string,
  forward = false,
  expectImage = true,
) {
  const profiling = await startReadProfile(win);

  const initialTimeOrigin = await evaluate(win, "performance.timeOrigin");
  await evaluate(win, probe(href));
  const rendererPid = win.webContents.getOSProcessId();

  const cpuBefore = app
    .getAppMetrics()
    .find((metric) => metric.pid === rendererPid)?.cpu.cumulativeCPUUsage;

  await evaluate(
    win,
    `(()=>{globalThis.__startNativeReadProbe(performance.now());const handlerStart=performance.now();${forward ? "history.forward()" : `[...document.querySelectorAll('a[data-sidebar-thread-id]')].find(a=>a.getAttribute('href')===${JSON.stringify(href)}).click()`};globalThis.__nativeChatReadProof.clickHandlerMs=performance.now()-handlerStart;})()`,
  );
  await collect(win, kind, expectImage);

  if (profiling) await finishReadProfile(win, "v8-profile-summary");

  const cpuAfter = app
    .getAppMetrics()
    .find((metric) => metric.pid === rendererPid)?.cpu.cumulativeCPUUsage;

  report.cases.push({
    kind: kind + "-cpu",
    sameDocument:
      (await evaluate(win, "performance.timeOrigin")) === initialTimeOrigin,
    rendererCpuSeconds:
      typeof cpuBefore === "number" && typeof cpuAfter === "number"
        ? cpuAfter - cpuBefore
        : null,
  });
  await recordHandoff(win);
}

async function collectPrivateDigests(win: BrowserWindow, kind: string) {
  report.privateStep = "verify-visible-content";

  const digest = await evaluate(
    win,
    `(async()=>{const progress=globalThis.__privateDigestProgress={stage:'text',hashCount:0,hashBytes:0};const nodes=globalThis.__privateReadNodes??{};const hash=async bytes=>{progress.hashCount++;progress.hashBytes+=bytes.byteLength;return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))).map(v=>v.toString(16).padStart(2,'0')).join('');};const result={surfaceDigests:{}};for(const [surface,items]of Object.entries(globalThis.__privateSurfaceNodes??{})){const hashes={};for(const [kind,node]of Object.entries(items)){hashes[kind+'Digest']=await hash(new TextEncoder().encode(node.textContent??''));if(kind==='text'||kind==='commonText')hashes[kind+'RowDigest']=await hash(new TextEncoder().encode(node.closest('[data-timeline-row-id]')?.getAttribute('data-timeline-row-id')??''));}result.surfaceDigests[surface]=hashes;}if(nodes.text){const text=nodes.text.textContent??'';result.visibleTextLength=text.length;result.visibleTextDigest=await hash(new TextEncoder().encode(text));}if(nodes.title)result.visibleTitleDigest=await hash(new TextEncoder().encode(nodes.title.textContent??''));if(nodes.sidebarFirst){result.visibleSidebarTitleDigest=await hash(new TextEncoder().encode(nodes.sidebarFirst.textContent??''));result.visibleSidebarRowDigest=await hash(new TextEncoder().encode(nodes.sidebarFirst.getAttribute('data-sidebar-thread-id')??''));}const common=nodes.commonText??(${JSON.stringify(!live?.commonRowId)}?nodes.text:null);if(common){result.commonTextDigest=await hash(new TextEncoder().encode(common.textContent??''));result.commonRowDigest=await hash(new TextEncoder().encode(common.closest('[data-timeline-row-id]')?.getAttribute('data-timeline-row-id')??''));result.privateCommonRowId=common.closest('[data-timeline-row-id]')?.getAttribute('data-timeline-row-id')??null;}const frame=globalThis.__privateImageFramePromise?await globalThis.__privateImageFramePromise:null;if(frame?.verificationOrigin==='captured-visible-frame'){Object.assign(result,frame);progress.stage='complete';return result;}let image=nodes.image;if(image){progress.stage='decode';const wantedRows=${JSON.stringify(live?.mediaRowIds ?? [])};const normalize=src=>{try{const u=new URL(src,location.href);u.searchParams.delete('thumbnailWidth');u.searchParams.delete('thumbnailMode');u.searchParams.sort();return u.pathname+'?'+u.searchParams.toString();}catch{return null;}};const wanted=normalize(${JSON.stringify(live?.mediaPath ?? "")});const select=()=>[document,...[...document.querySelectorAll('iframe[data-native-saved-reader],iframe[data-early-live-read]')].map(f=>f.contentDocument).filter(Boolean)].flatMap(d=>[...d.querySelectorAll('[data-timeline-row-id] img')]).find(el=>wantedRows.includes(el.closest('[data-timeline-row-id]').getAttribute('data-timeline-row-id'))&&[el.getAttribute('data-enrolled-thumbnail-src'),el.getAttribute('data-markdown-image-original-src'),el.currentSrc].some(src=>src&&normalize(src)===wanted));const isVisible=el=>{const doc=el.ownerDocument,view=doc.defaultView,rect=el.getBoundingClientRect();if(!view||!rect.width||!rect.height)return false;for(let p=el;p;p=p.parentElement){const style=view.getComputedStyle(p);if(style.visibility==='hidden'||style.display==='none'||Number(style.opacity)===0)return false;}const left=Math.max(0,rect.left),right=Math.min(rect.right,view.innerWidth),top=Math.max(0,rect.top),bottom=Math.min(rect.bottom,view.innerHeight);if(right<=left||bottom<=top)return false;const cx=(left+right)/2,cy=(top+bottom)/2,hit=doc.elementFromPoint(cx,cy);if(hit!==el&&!el.contains(hit))return false;const frame=view.frameElement;if(frame){const outer=frame.getBoundingClientRect(),outerHit=document.elementFromPoint(outer.left+cx,outer.top+cy);if(outerHit!==frame)return false;}return true;};const selectVerified=async()=>{const direct=select();if(direct&&isVisible(direct))return direct;for(const doc of [document,...[...document.querySelectorAll('iframe[data-native-saved-reader],iframe[data-early-live-read]')].map(f=>f.contentDocument).filter(Boolean)])for(const el of doc.querySelectorAll('[data-timeline-row-id] img')){if(!wantedRows.includes(el.closest('[data-timeline-row-id]').getAttribute('data-timeline-row-id'))||!isVisible(el)||!el.currentSrc.startsWith('blob:'))continue;try{const bytes=await (await fetch(el.currentSrc,{signal:AbortSignal.timeout(5000)})).arrayBuffer();if(await hash(bytes)===${JSON.stringify(live?.expectedVisibleMediaDigest ?? "")})return el;}catch{}}return null;};for(let attempt=0;attempt<3;attempt++){image=await selectVerified();if(!image)throw new Error('Exact visible media node unavailable during verification');const src=image.currentSrc;let timer;try{await Promise.race([image.decode(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('Image verification decode timeout')),5000);})]);}catch(error){if(attempt===2)throw error;}finally{clearTimeout(timer);}result.imageDecodeAttempts=attempt+1;if(image.isConnected&&image.currentSrc===src&&image.complete)break;}if(!image.complete)throw new Error('Exact media decode did not settle');globalThis.__privateReadNodes.image=image;const row=image.closest('[data-timeline-row-id]');if(row)result.imageRowDigest=await hash(new TextEncoder().encode(row.getAttribute('data-timeline-row-id')));}result.imageCompleteForVerification=image?.complete??null;if(image?.complete&&image.naturalWidth>0&&image.naturalWidth*image.naturalHeight<=16777216){progress.stage='pixels';const capturedSource=image.currentSrc;const canvas=document.createElement('canvas');canvas.width=${JSON.stringify(live?.expectedPixelWidth ?? null)}||image.naturalWidth;canvas.height=${JSON.stringify(live?.expectedPixelHeight ?? null)}||image.naturalHeight;canvas.getContext('2d').drawImage(image,0,0,canvas.width,canvas.height);result.decodedPixelDigest=await hash(canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data);result.imageSourceDigest=await hash(new TextEncoder().encode(capturedSource));result.imageWidth=image.naturalWidth;result.imageHeight=image.naturalHeight;result.pixelRasterWidth=canvas.width;result.pixelRasterHeight=canvas.height;progress.stage='source';const source=new URL(capturedSource,location.href);const response=['blob:','data:'].includes(source.protocol)?await fetch(capturedSource,{signal:AbortSignal.timeout(10000)}):null;if(response?.ok){const bytes=await response.arrayBuffer();result.sourceByteDigest=await hash(bytes);result.sourceByteCount=bytes.byteLength;const bitmap=await createImageBitmap(new Blob([bytes]));result.encodedImageWidth=bitmap.width;result.encodedImageHeight=bitmap.height;canvas.getContext('2d').clearRect(0,0,canvas.width,canvas.height);canvas.getContext('2d').drawImage(bitmap,0,0,canvas.width,canvas.height);result.canonicalPixelDigest=await hash(canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data);bitmap.close();}}progress.stage='complete';return result;})()`,
    60000,
  );

  if (
    typeof digest.privateCapturedSource === "string" &&
    !digest.sourceByteDigest
  ) {
    report.privateStep = "verify-observed-image-bytes";
    const pending = observedMediaResponses.get(digest.privateCapturedSource);
    const bytes = pending ? await bounded(pending, 10000) : null;

    if (bytes) {
      digest.sourceByteDigest = createHash("sha256")
        .update(bytes)
        .digest("hex");
      digest.sourceByteCount = bytes.length;

      report.privateStep = "verify-observed-image-pixels";

      const verifier = await createPrivateSnapshotVerifier(
        win.webContents.session,
      );

      try {
        const decoded = await evaluate(
          verifier,
          `(async()=>{const data=Uint8Array.from(atob(${JSON.stringify(bytes.toString("base64"))}),c=>c.charCodeAt(0));const bitmap=await createImageBitmap(new Blob([data]));const canvas=document.createElement('canvas');canvas.width=${live?.expectedPixelWidth ?? 720};canvas.height=${live?.expectedPixelHeight ?? 1560};canvas.getContext('2d').drawImage(bitmap,0,0,canvas.width,canvas.height);const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data))).map(v=>v.toString(16).padStart(2,'0')).join('');const result={width:bitmap.width,height:bitmap.height,hash};bitmap.close();return result;})()`,
          60000,
        );

        digest.encodedImageWidth = decoded.width;
        digest.encodedImageHeight = decoded.height;
        digest.canonicalPixelDigest = decoded.hash;
        digest.encodedProofSource = "actual-renderer-response-clone";
      } finally {
        verifier.destroy();
      }
    }
  }

  const {
    privateCommonRowId,
    privateCapturedSource: _capturedSource,
    ...retainedDigest
  } = digest;

  if (typeof retainedDigest.sourceByteDigest === "string")
    liveViewedMediaDigest = retainedDigest.sourceByteDigest;

  if (
    live &&
    (kind === "private-synced-cold" || kind === "private-cold") &&
    !live.commonRowId &&
    typeof privateCommonRowId === "string" &&
    privateCommonRowId.length
  ) {
    live.commonRowId = privateCommonRowId;
    writeFileSync(
      liveArgument!.slice("--live-binding=".length),
      JSON.stringify(live),
      { mode: 0o600 },
    );
  }

  report.cases.push({ kind: kind + "-digests", ...retainedDigest });

  if (
    digest.canonicalPixelDigest &&
    liveReferencePixelDigest &&
    digest.canonicalPixelDigest !== liveReferencePixelDigest
  )
    throw new Error(
      "Displayed image pixels differ from independent source decode",
    );
  await checkpoint(report.phase ?? "private-digests");
}

async function createPrivateSnapshotVerifier(target: Electron.Session) {
  const verifier = await windowFor(target, false);
  diagnosticStops.get(verifier)?.();

  try {
    await bounded(
      verifier.webContents.loadURL(origin + "/__qa_private_read_state"),
      30000,
    );

    if (!(await evaluate(verifier, "document.body.dataset.qaReadState==='1'")))
      throw new Error("Isolated verification document unavailable");
    report.snapshotReadSurface = "same-session-lightweight-document";

    return verifier;
  } catch (error) {
    verifier.destroy();
    throw error;
  }
}

async function readPrivateSnapshot(
  target: Electron.Session,
  win: BrowserWindow,
  requireImage = false,
) {
  if (!process.argv.includes("--isolated-snapshot-read"))
    return waitForPrivateSnapshot(win, requireImage);
  await evaluate(win, "globalThis.__stopNativeReadProbe?.()");
  const verifier = await createPrivateSnapshotVerifier(target);

  try {
    return await waitForPrivateSnapshot(verifier, requireImage);
  } finally {
    verifier.destroy();
  }
}

async function waitForPrivateSnapshot(
  win: BrowserWindow,
  requireImage = false,
  single = false,
) {
  const deadline = Date.now() + 60000;
  let status: Record<string, unknown> = {};

  const expected = {
    threadId: live?.threadId,
    projectId: liveProjectId,
    rows: live?.mediaRowIds ?? [],
    mediaPath: live?.mediaPath,
    mediaDigest: liveViewedMediaDigest,
    requireImage,
  };

  do {
    status = await evaluate(
      win,
      String.raw`(async()=>{
      const expected=${JSON.stringify(expected)};
      const progress=globalThis.__privateSnapshotProgress={stage:'grant'};
      const [scope,grant]=await Promise.all([window.omnyoDesktop.getReadReplicaScope(),window.omnyoDesktop.readReplicaGrant('get')]);
      const status={scopePresent:!!scope,grantPresent:!!grant,serviceWorkerControlled:!!navigator.serviceWorker?.controller,targetPresent:false,imageCount:0,imageBytes:0,textRows:0};
      if(!scope||!grant)return status;
      const hash=async value=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',typeof value==='string'?new TextEncoder().encode(value):value))).map(v=>v.toString(16).padStart(2,'0')).join('');
      const grantScope=JSON.stringify([JSON.stringify([grant.serverOrigin,grant.serverIdentity]),grant.memberId,grant.runtimeId]);
      const key=grant.serverOrigin+'\0'+grantScope+'\0'+expected.threadId;
      status.grantKeyDigest=await hash(key);status.grantScopeDigest=await hash(grantScope);status.grantRuntimeDigest=await hash(grant.runtimeId);
      status.targetAuthorized=grant.threadIds.includes(expected.threadId)&&grant.projectIds.includes(expected.projectId);
      status.grantFresh=Date.now()>=grant.issuedAt&&Date.now()<grant.expiresAt&&grant.expiresAt-grant.issuedAt<=86400000;
      if(!(await indexedDB.databases()).some(d=>d.name==='omnyo-thread-open-snapshots'))return status;
      progress.stage='open';
      const db=await new Promise((ok,no)=>{const r=indexedDB.open('omnyo-thread-open-snapshots');r.onsuccess=()=>ok(r.result);r.onerror=()=>no(new Error('Snapshot database open failed'));});
      if(!db.objectStoreNames.contains('snapshots')){db.close();return status;}
      progress.stage='exact-key';
      const tx=db.transaction('snapshots','readonly'),store=tx.objectStore('snapshots');
      const request=r=>new Promise((ok,no)=>{r.onsuccess=()=>ok(r.result);r.onerror=()=>no(new Error('Snapshot request failed'));});
      const [row,count]=await Promise.all([request(store.get(key)),request(store.count())]);db.close();status.recordCount=count;
      if(!row)return status;
      status.targetPresent=true;status.recordKeyDigest=await hash(row.key);status.recordScopeDigest=await hash(row.scope);status.recordRuntimeDigest=await hash(row.runtimeId);
      const flags={schema:row.schema===3,origin:row.origin===grant.serverOrigin,scope:row.scope===grantScope,thread:row.threadId===expected.threadId,runtime:row.runtimeId===grant.runtimeId,fresh:Number.isSafeInteger(row.savedAt)&&row.savedAt<=Date.now()&&Date.now()-row.savedAt<86400000,bootstrapId:row.bootstrap?.id===expected.threadId,project:row.bootstrap?.projectId===expected.projectId&&grant.projectIds.includes(row.bootstrap?.projectId),archived:row.bootstrap?.archivedAt===null,deleted:row.bootstrap?.deletedAt===null,visible:row.bootstrap?.visibility==='visible',timelineRuntime:row.timeline?.runtimeId===grant.runtimeId,noDelta:row.timeline?.delta===undefined,rows:Array.isArray(row.timeline?.rows)};
      status.readerEligibility=flags;status.readerEligible=status.targetAuthorized&&status.grantFresh&&Object.values(flags).every(Boolean);status.scopeMatches=flags.scope&&scope.serverOrigin===grant.serverOrigin&&scope.serverIdentity===grant.serverIdentity;
      status.imageCount=row.thumbnails?.length??0;status.imageBytes=(row.thumbnails??[]).reduce((n,t)=>n+(t.blob?.size??0),0);status.coverage=row.coverage??'full';
      const countRows=rows=>(rows??[]).reduce((n,r)=>n+(r.kind==='conversation'&&r.role==='assistant'&&r.text?.length>0?1:0)+countRows(r.children),0);status.textRows=countRows(row.timeline?.rows);
      const ids=rows=>(rows??[]).flatMap(r=>[r.id,...ids(r.children)]);status.expectedRowStored=ids([...(row.timeline?.rows??[]),...(row.encounteredRows??[])]).some(id=>expected.rows.includes(id));
      progress.stage='blob';
      if(expected.requireImage){const canonical=src=>{const u=new URL(src,location.origin);u.searchParams.delete('thumbnailWidth');u.searchParams.delete('thumbnailMode');u.searchParams.sort();return u.pathname+'?'+u.searchParams.toString();};for(const image of row.thumbnails??[]){if(canonical(image.src)!==canonical(expected.mediaPath))continue;const capturedAt=image.capturedAt??image.expiresAt-86400000;status.expectedBlobEligible=Number.isFinite(capturedAt)&&capturedAt<=Date.now()&&image.expiresAt<=capturedAt+86400000&&image.expiresAt>Date.now()&&image.blob instanceof Blob&&['image/png','image/jpeg','image/webp','image/avif'].includes(image.blob.type.toLowerCase())&&image.blob.size>0&&image.blob.size<=524288;status.expectedBlobDigest=await hash(await image.blob.arrayBuffer());status.expectedBlobMatches=status.expectedBlobEligible&&status.expectedBlobDigest===expected.mediaDigest;if(status.expectedBlobMatches)break;}}
      progress.stage='complete';return status;
    })()`,
      60000,
    );

    if (
      single ||
      (status.readerEligible &&
        Number(status.textRows) > 0 &&
        (!requireImage ||
          (status.expectedRowStored &&
            status.expectedBlobMatches &&
            status.serviceWorkerControlled)))
    )
      return status;
    await pause(250);
  } while (Date.now() < deadline);

  return status;
}

async function jumpToPrivateImage(win: BrowserWindow, kind: string) {
  const inspect = (source: string) => evaluate(win, source, 60000);

  try {
    const ids = live?.mediaRowIds ?? [];

    const actions = true;
    let earlierActions = 0;

    let count = 0;

    for (; count < 10; count++) {
      report.privateStep = "image-jump-action";

      const action = await inspect(
        `(()=>{if(${count}===0)globalThis.__startNativeReadProbe(performance.now());const ids=${JSON.stringify(ids)};const docs=[document,...[...document.querySelectorAll('iframe[data-native-saved-reader],iframe[data-early-live-read]')].map(f=>f.contentDocument).filter(Boolean)];const rows=docs.flatMap(doc=>[...doc.querySelectorAll('[data-timeline-row-id]')]).filter(el=>ids.includes(el.getAttribute('data-timeline-row-id')));if(rows.length){const target=globalThis.__privateExpectedImageInRows(rows)??rows[0];const rect=target.getBoundingClientRect();globalThis.__privateImageAction={at:performance.now(),kind:'scroll',alreadyVisible:rect.bottom>0&&rect.top<innerHeight};target.scrollIntoView({block:'center'});return 'scroll';}const earlier=docs.flatMap(doc=>[...doc.querySelectorAll('button')]).find(button=>button.textContent.trim()==='Earlier messages'&&button.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}));if(earlier){globalThis.__privateImageAction={at:performance.now(),kind:'earlier',alreadyVisible:false};earlier.click();return 'earlier';}const viewport=docs.map(doc=>doc.querySelector('[data-page-scroll-viewport]')??doc.querySelector('main[aria-label="Saved conversation"]')).find(Boolean);viewport?.scrollTo({top:0,behavior:'instant'});})()`,
      );

      report.privateStep = "image-jump-observe";

      if (action === "earlier") earlierActions += 1;
      await pause(500);

      if (await inspect("globalThis.__nativeChatReadProof?.imageMs!==null"))
        break;
    }

    const proof = await inspect("globalThis.__nativeChatReadProof??null");

    const position = await inspect(
      `(()=>{const ids=${JSON.stringify(ids)};return {matchedRows:[...document.querySelectorAll('[data-timeline-row-id]')].filter(el=>ids.includes(el.getAttribute('data-timeline-row-id'))).length,imageCount:document.querySelectorAll('img[data-markdown-image]').length,viewports:[...document.querySelectorAll('[data-page-scroll-viewport]')].map(el=>({top:el.scrollTop,height:el.clientHeight,total:el.scrollHeight}))};})()`,
    );

    report.cases.push({
      kind: kind + "-image-jump",
      imageExpected: true,
      explicitImageJump: actions,
      startupDiagnostics: await inspect("globalThis.__qaStartup??null"),
      earlierMessageActions: earlierActions,
      imageOnly: true,
      position,
      nominalImageJumpWaitBoundMs: 5000,
      imageJumpCensoredAtMs:
        proof?.imageMs == null
          ? await evaluate(
              win,
              "performance.now()-globalThis.__nativeChatReadProof.epoch",
            )
          : null,
      scrollActions: Math.min(count + 1, 10),
      ...proof,
    });

    await inspect("globalThis.__stopNativeReadProbe?.()");
    await collectPrivateDigests(win, kind + "-image-jump");
    await checkpoint(kind + "-image-jump");
  } catch (error) {
    report.cases.push({
      kind: kind + "-image-observation-failed",
      verificationStep: report.privateStep,
      imageExpected: true,
      imageOnly: true,
      imageMs: null,
      errorDigest: createHash("sha256")
        .update(
          error instanceof Error ? error.message : "image observation failed",
        )
        .digest("hex"),
    });
    await checkpoint(kind + "-image-observation-failed");
  }
}

async function parkBeforeOffline(
  win: BrowserWindow,
  label = "private-offline-ready",
  snapshotVerified = true,
) {
  const nonce = randomUUID();
  const releasePath = output + ".release.json";
  const readyPath = output + ".ready.json";
  diagnosticStops.get(win)?.();
  await win.webContents.debugger.sendCommand("Page.setWebLifecycleState", {
    state: "frozen",
  });
  report.park = {
    readyAt: new Date().toISOString(),
    maxWaitMs: 600000,
    rendererFrozen: true,
  };
  await checkpoint(label);
  writeFileSync(
    readyPath,
    JSON.stringify({
      nonce,
      releasePath,
      readyAt: report.park.readyAt,
      snapshotVerified,
    }) + "\n",
    { mode: 0o600 },
  );

  const reason = await new Promise<string>((done) => {
    const finish = (reason: string) => {
      clearTimeout(timer);
      watcher.close();
      done(reason);
    };

    const watcher = watch(resolve(output, ".."), () => {
      try {
        if (JSON.parse(readFileSync(releasePath, "utf8")).nonce === nonce)
          finish("explicit-release");
      } catch {}
    });

    const timer = setTimeout(() => finish("park-bound-expired"), 600000);
  });

  report.park.releasedAt = new Date().toISOString();
  report.park.releaseReason = reason;
}

async function observePrivateRevisit(
  win: BrowserWindow,
  href: string,
  kind: string,
) {
  await checkpoint(kind + "-install-observer");
  await evaluate(win, probe(href));

  const timeOrigin = await evaluate(win, "performance.timeOrigin");

  await checkpoint(kind + "-ui-action");

  const navigated = await evaluate(
    win,
    `(()=>{const anchor=[...document.querySelectorAll('a[href]')].find(a=>{const u=new URL(a.href,location.href);return u.origin===location.origin&&u.pathname!==location.pathname&&!u.pathname.includes('/threads/')&&['/settings','/projects','/inbox','/extensions'].some(p=>u.pathname===p||u.pathname.startsWith(p+'/'))&&a.checkVisibility({checkOpacity:true,checkVisibilityCSS:true});});if(!anchor)return false;anchor.click();return true;})()`,
  );

  if (!navigated)
    throw new Error("Visible private revisit navigation unavailable");
  await checkpoint(kind + "-route-exit");
  const deadline = Date.now() + 10000;

  while (
    Date.now() < deadline &&
    (await evaluate(win, `location.pathname===${JSON.stringify(href)}`))
  )
    await pause(100);

  if (await evaluate(win, `location.pathname===${JSON.stringify(href)}`))
    throw new Error("Private revisit navigation did not leave target");
  await checkpoint(kind);
  const profiling = await startReadProfile(win);

  if (profiling)
    await win.webContents.debugger.sendCommand("Performance.enable");
  const rendererId = win.webContents.getOSProcessId();

  const cpuSeconds = () =>
    app.getAppMetrics().find((metric) => metric.pid === rendererId)?.cpu
      .cumulativeCPUUsage;

  const initialCpu = profiling ? cpuSeconds() : undefined;
  await evaluate(
    win,
    `(() => {
      const elapsedFrom = performance.now();
      const events = [];
      const save = (kind, detail = {}) => {
        if (events.length < 40) events.push({kind, ms: performance.now() - elapsedFrom, ...detail});
      };
      const scope = window.omnyoDesktop?.onReadReplicaScopeChange?.(revoked =>
        save("native-scope-change", {revoked: revoked === true}));
      const controller = new AbortController();
      const opts = {capture: true, signal: controller.signal};
      for (const name of ["popstate", "omnyo-app-route", "omnyo-saved-read-revoked", "omnyo-chat-read-painted"])
        window.addEventListener(name, () => save(name, {target: location.pathname === ${JSON.stringify(href)}}), opts);
      window.addEventListener("message", event => {
        if (event.origin === location.origin && event.data?.type === "omnyo-saved-document" &&
            ["content", "painted", "closed", "missing", "sidebar"].includes(event.data.kind))
          save("saved-" + event.data.kind);
      }, opts);
      const observer = new MutationObserver(records => {
        for (const record of records) {
          for (const [kind, nodes] of [["added", record.addedNodes], ["removed", record.removedNodes]]) {
            for (const frame of nodes) {
              if (!frame.matches?.("iframe[data-native-saved-reader]")) continue;
              save("frame-" + kind, {hidden: frame.style.visibility === "hidden"});
              if (kind === "added") frame.addEventListener("load", () => {
                const doc = frame.contentDocument;
                save("frame-loaded", {localOrigin: !!doc && new URL(doc.baseURI).origin === location.origin,
                  contextPresent: !!doc?.querySelector("#saved-context"), rows: doc?.querySelectorAll("article").length ?? 0});
              }, opts);
            }
          }
        }
      });
      observer.observe(document.body, {childList: true});
      globalThis.__finishBackReadTrace = () => {
        scope?.(); observer.disconnect(); controller.abort(); return events;
      };
      globalThis.__privateReadNodes = {};
      globalThis.__startNativeReadProbe(elapsedFrom);
      history.back();
    })()`,
  );
  const visible = await collect(win, kind, false);

  if (profiling) {
    const finalCpu = cpuSeconds();

    if (!visible) throw new Error("Missing Back paint measurement");
    await finishReadProfile(win, kind + "-prepaint-v8-profile", visible);
    report.cases.push({
      kind: kind + "-renderer-cpu",
      cpuSeconds:
        typeof initialCpu === "number" && typeof finalCpu === "number"
          ? finalCpu - initialCpu
          : null,
    });
  }

  report.backReadLifecycle = await evaluate(
    win,
    "globalThis.__finishBackReadTrace()",
  );
  await collectPrivateDigests(win, kind);

  if (
    !(profiling && process.argv.includes("--live-untimed")) &&
    (await evaluate(win, "globalThis.__nativeChatReadProof?.imageMs===null"))
  )
    await jumpToPrivateImage(win, kind);
  report.cases.push({
    kind: kind + "-document",
    sameDocument:
      (await evaluate(win, "performance.timeOrigin")) === timeOrigin,
  });
}

async function runPrivateRead() {
  if (!live) return;

  const detailResponse = await net.fetch(
    origin +
      "/api/v1/threads/" +
      encodeURIComponent(live.threadId) +
      "?include=environment,host",
    {
      headers,
      bypassCustomProtocolHandlers: true,
      signal: AbortSignal.timeout(10000),
    },
  );

  report.privateSource = {
    targetDigest: createHash("sha256").update(live.threadId).digest("hex"),
    originDigest: createHash("sha256").update(origin).digest("hex"),
    targetReadStatus: detailResponse.status,
    expectedRowDigest: createHash("sha256")
      .update(live.mediaRowIds?.[0] ?? "")
      .digest("hex"),
  };

  if (!detailResponse.ok) throw new Error("Private target read unavailable");
  const detail = await detailResponse.json();

  if (typeof detail.projectId !== "string" || typeof detail.title !== "string")
    throw new Error("Private target metadata unavailable");
  liveTitle = detail.title;
  const scopeHost = detail.host?.id ?? detail.environment?.hostId;

  if (
    typeof scopeHost === "string" &&
    typeof detail.environment?.path === "string"
  )
    liveFileScope = {
      hostId: scopeHost,
      roots: [resolve(detail.environment.path)],
    };

  if (liveFileScope) {
    const projectResponse = await net.fetch(
      origin + "/api/v1/projects/" + encodeURIComponent(detail.projectId),
      {
        headers,
        bypassCustomProtocolHandlers: true,
        signal: AbortSignal.timeout(10000),
      },
    );

    if (projectResponse.ok) {
      const project = await projectResponse.json();

      for (const source of project.sources ?? [])
        if (
          source.type === "local_path" &&
          source.hostId === liveFileScope.hostId &&
          typeof source.path === "string"
        )
          liveFileScope.roots.push(resolve(source.path));
      liveFileScope.roots = [...new Set(liveFileScope.roots)];
    }
  }

  if (!live.mediaPath?.startsWith("/api/"))
    throw new Error("Private intended media binding unavailable");
  const mediaUrl = new URL(live.mediaPath, origin);

  if (
    !mediaUrl.pathname.startsWith(
      "/api/v1/threads/" + encodeURIComponent(live.threadId) + "/",
    ) &&
    mediaUrl.pathname !==
      "/api/v1/projects/" +
        encodeURIComponent(detail.projectId) +
        "/attachments/content"
  )
    throw new Error("Private intended media is outside the selected chat");

  const mediaResponse = await net.fetch(mediaUrl.href, {
    headers,
    bypassCustomProtocolHandlers: true,
    signal: AbortSignal.timeout(15000),
  });

  report.privateSource.mediaStatus = mediaResponse.status;

  if (!mediaResponse.ok)
    throw new Error("Private intended media read unavailable");
  const mediaBytes = Buffer.from(await mediaResponse.arrayBuffer());
  liveMediaDigest = createHash("sha256").update(mediaBytes).digest("hex");
  report.privateSource.mediaByteCount = mediaBytes.length;
  report.privateSource.mediaEncodedDigest = liveMediaDigest;

  for (const width of [1280, 720]) {
    if (!live.expectedVisibleMediaDigest || liveReferenceBytes) break;
    const variant = new URL(mediaUrl.href);
    variant.searchParams.set("thumbnailWidth", String(width));

    const response = await net.fetch(variant.href, {
      headers,
      bypassCustomProtocolHandlers: true,
      signal: AbortSignal.timeout(15000),
    });

    if (!response.ok) continue;
    const bytes = Buffer.from(await response.arrayBuffer());

    if (
      createHash("sha256").update(bytes).digest("hex") ===
      live.expectedVisibleMediaDigest
    )
      liveReferenceBytes = bytes;
  }

  if (live.expectedVisibleMediaDigest && !liveReferenceBytes)
    throw new Error("Verified original thumbnail variant unavailable");

  if (liveReferenceBytes)
    Object.assign(report.privateSource, {
      referenceEncodedDigest: createHash("sha256")
        .update(liveReferenceBytes)
        .digest("hex"),
      referenceEncodedBytes: liveReferenceBytes.length,
    });

  liveProjectId = detail.projectId;

  const href =
    "/projects/" +
    encodeURIComponent(detail.projectId) +
    "/threads/" +
    encodeURIComponent(live.threadId);

  const target = await prepare("qa-live-read");

  if (condition) gatedSessions.add(target);
  const win = await windowFor(target);

  if (process.argv.includes("--isolated-snapshot-read")) {
    const emptyVerifier = await createPrivateSnapshotVerifier(target);

    try {
      if (liveReferenceBytes) {
        const reference = await evaluate(
          emptyVerifier,
          `(async()=>{const bytes=Uint8Array.from(atob(${JSON.stringify(liveReferenceBytes.toString("base64"))}),c=>c.charCodeAt(0));const bitmap=await createImageBitmap(new Blob([bytes]));const canvas=document.createElement('canvas');canvas.width=${live.expectedPixelWidth ?? 720};canvas.height=${live.expectedPixelHeight ?? 1560};canvas.getContext('2d').drawImage(bitmap,0,0,canvas.width,canvas.height);const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data))).map(v=>v.toString(16).padStart(2,'0')).join('');const result={digest,width:bitmap.width,height:bitmap.height};bitmap.close();return result;})()`,
          60000,
        );

        liveReferencePixelDigest = reference.digest;
        Object.assign(report.privateSource!, {
          referencePixelDigest: reference.digest,
          referenceWidth: reference.width,
          referenceHeight: reference.height,
          referenceDecodeMethod:
            "independent-authenticated-response-createImageBitmap",
        });
      }

      report.initialSnapshotState = await evaluate(
        emptyVerifier,
        "(async()=>{const found=(await indexedDB.databases()).some(d=>d.name==='omnyo-thread-open-snapshots');if(!found)return {databasePresent:false,recordCount:0};const db=await new Promise((ok,no)=>{const r=indexedDB.open('omnyo-thread-open-snapshots');r.onsuccess=()=>ok(r.result);r.onerror=no;});const count=await new Promise((ok,no)=>{const r=db.transaction('snapshots','readonly').objectStore('snapshots').count();r.onsuccess=()=>ok(r.result);r.onerror=no;});db.close();return {databasePresent:true,recordCount:count};})()",
      );
    } finally {
      emptyVerifier.destroy();
    }
  }

  if (process.argv.includes("--live-early-diagnostic")) {
    win.webContents.debugger.attach("1.3");
    await win.webContents.debugger.sendCommand("Page.enable");
    await win.webContents.debugger.sendCommand(
      "Page.addScriptToEvaluateOnNewDocument",
      {
        source: probe(href).replace("globalThis.__startNativeReadProbe();", ""),
      },
    );
    await checkpoint("private-early-diagnostic");
    await bounded(win.webContents.loadURL(origin + href), 60000);
    await pause(12000);
    report.earlyDiagnostic = await evaluate(
      win,
      `({trace:globalThis.__qaStartup??null,earlyInstalled:typeof window.__omnyoEarlyLiveImages?.read==='function',peekInstalled:typeof window.__omnyoPeekRouteRead==='function',frameCount:document.querySelectorAll('iframe[data-early-live-read]').length,canonicalCount:document.querySelectorAll('[data-chat-read-thread]').length,visibility:document.visibilityState,routeMatches:location.pathname===${JSON.stringify(href)}})`,
    );
    win.destroy();

    return;
  }

  if (process.argv.includes("--live-network-only")) {
    await checkpoint("private-network-diagnostic");
    await bounded(win.webContents.loadURL(origin + href), 60000);
    const diagnosticDeadline = Date.now() + 20000;

    while (
      Date.now() < diagnosticDeadline &&
      !Object.keys(report.requestTemplateCounts ?? {}).length
    )
      await pause(250);

    if (Object.keys(report.requestTemplateCounts ?? {}).length)
      await pause(2000);
    win.destroy();

    return;
  }

  if (process.argv.includes("--live-saved-image-offline")) {
    win.webContents.debugger.attach("1.3");
    await win.webContents.debugger.sendCommand("Page.enable");
    await win.webContents.debugger.sendCommand(
      "Page.addScriptToEvaluateOnNewDocument",
      { source: probe(href) },
    );
    await checkpoint("private-history-warmup");
    await bounded(win.webContents.loadURL(origin + href), 60000);
    await collect(win, "private-history-warmup", false);
    await collectPrivateDigests(win, "private-history-warmup");

    if (await evaluate(win, "globalThis.__nativeChatReadProof?.imageMs===null"))
      await jumpToPrivateImage(win, "private-history-warmup");
    let verifier: BrowserWindow | null = null;

    const closeVerifier = () => verifier?.destroy();

    const inspectSnapshot = async (label: string, wait = false) => {
      if (!verifier && process.argv.includes("--isolated-snapshot-read")) {
        await evaluate(win, "globalThis.__stopNativeReadProbe?.()");
        verifier = await createPrivateSnapshotVerifier(target);
      }

      let status: Record<string, unknown>;

      try {
        status = await waitForPrivateSnapshot(verifier ?? win, true, !wait);
      } catch (error) {
        status = {
          inspectionFailed: true,
          errorDigest: createHash("sha256")
            .update(
              error instanceof Error
                ? error.message
                : "snapshot inspection failed",
            )
            .digest("hex"),
        };
      }

      report.snapshotCheckpoints ??= [];
      report.snapshotCheckpoints.push({
        label,
        at: new Date().toISOString(),
        ...status,
      });
      await checkpoint(report.phase ?? "snapshot-inspection");

      return status;
    };

    const saved = await inspectSnapshot("after-viewed-capture", true);
    report.preload = saved;

    if (
      !saved.readerEligible ||
      !saved.scopeMatches ||
      !saved.expectedRowStored ||
      !saved.expectedBlobMatches ||
      !saved.serviceWorkerControlled
    )
      throw new Error(
        "Viewed historical screenshot was not saved with its exact bytes",
      );

    if (process.argv.includes("--park-before-offline"))
      await parkBeforeOffline(win);

    if (process.argv.includes("--final-revisit")) {
      if (process.argv.includes("--park-before-offline"))
        await win.webContents.debugger.sendCommand(
          "Page.setWebLifecycleState",
          { state: "active" },
        );

      await inspectSnapshot("before-back");

      try {
        await observePrivateRevisit(win, href, "private-final-revisit");
      } catch (error) {
        report.cases.push({
          kind: "private-final-revisit-failed",
          imageExpected: true,
          textMs: null,
          titleMs: null,
          imageMs: null,
          errorDigest: createHash("sha256")
            .update(error instanceof Error ? error.message : "revisit failure")
            .digest("hex"),
        });
      }
    }

    if (process.argv.includes("--final-revisit"))
      await inspectSnapshot("after-back");
    await inspectSnapshot("before-offline-document");
    gatedSessions.add(target);
    networkOffline = true;
    target.enableNetworkEmulation({ offline: true });

    if (process.argv.includes("--park-before-offline"))
      await win.webContents.debugger.sendCommand("Page.setWebLifecycleState", {
        state: "active",
      });
    report.offlineControl = await evaluate(
      win,
      "fetch('/api/v1/server/runtime?qa_offline_probe=1',{cache:'no-store'}).then(r=>({requestFailed:!r.ok,status:r.status}),()=>({requestFailed:true,status:null}))",
    );
    win.destroy();

    try {
      await measure(target, href, "private-saved-image-offline", true);
    } finally {
      await inspectSnapshot("after-offline-document");
      closeVerifier();
    }

    report.gates = gateReceipts;

    return;
  }

  if (process.argv.includes("--live-synced-only")) {
    await checkpoint("private-shell-warmup");
    await bounded(win.webContents.loadURL(origin + href), 60000);
    const saved = await readPrivateSnapshot(target, win);
    report.preload = saved;
    win.destroy();

    if (!saved.readerEligible || !saved.scopeMatches || !saved.textRows)
      throw new Error("Private synced image target unavailable");
    await measure(target, href, "private-synced-cold", false);

    return;
  }

  win.webContents.debugger.attach("1.3");
  await win.webContents.debugger.sendCommand("Page.enable");
  await win.webContents.debugger.sendCommand(
    "Page.addScriptToEvaluateOnNewDocument",
    { source: probe(href) },
  );

  if (process.argv.includes("--park-before-cold")) {
    await parkBeforeOffline(win, "private-empty-ready", false);
    await win.webContents.debugger.sendCommand("Page.setWebLifecycleState", {
      state: "active",
    });
  }

  await checkpoint("private-cold-navigation");

  const navigation = await bounded(
    win.webContents.debugger.sendCommand("Page.navigate", {
      url: origin + href,
    }),
    60000,
  );

  if (navigation.errorText) throw new Error("Private cold navigation failed");
  await checkpoint("private-cold-observation");
  await collect(win, "private-cold", false);
  await collectPrivateDigests(win, "private-cold");

  if (
    !process.argv.includes("--skip-initial-history") &&
    (await evaluate(win, "globalThis.__nativeChatReadProof?.imageMs===null"))
  )
    await jumpToPrivateImage(win, "private-cold");

  if (process.argv.includes("--live-preflight")) {
    await checkpoint("private-viewed-capture-preflight");
    report.preload = await readPrivateSnapshot(target, win, true);
    win.destroy();

    return;
  }

  try {
    await observePrivateRevisit(win, href, "private-revisit");
  } catch (error) {
    report.cases.push({
      kind: "private-revisit-operation-failed",
      phase: report.phase,
      errorDigest: createHash("sha256")
        .update(error instanceof Error ? error.message : "Unknown")
        .digest("hex"),
    });
    await bounded(win.webContents.loadURL(origin + href), 60000);
  }

  report.gates = gateReceipts;

  if (process.argv.includes("--live-back-only")) {
    win.destroy();

    return;
  }

  if (!installedWeb && !condition) {
    await checkpoint("private-snapshot-check");
    const saved = await readPrivateSnapshot(target, win);
    report.preload = saved;

    if (saved.readerEligible && saved.scopeMatches && saved.textRows) {
      win.destroy();
      await measure(target, href, "private-synced-cold", true);

      return;
    }
  }

  if (installedWeb) {
    const bytes = await (
      await net.fetch(origin + "/", {
        headers,
        bypassCustomProtocolHandlers: true,
        signal: AbortSignal.timeout(10000),
      })
    ).arrayBuffer();

    report.baselineIndexStable =
      createHash("sha256").update(Buffer.from(bytes)).digest("hex") ===
      report.indexSha256;
  }

  win.destroy();
}

async function measureHeldStartup() {
  if (!fixture?.threadPath)
    throw new Error("Startup hold requires seeded fixture");
  const names = await readdir(join(dist, "assets"));

  const entries = names.filter(
    (name) => name.startsWith("app-") && name.endsWith(".js"),
  );

  const imports = await Promise.all(
    entries.map((name) => readFile(join(dist, "assets", name), "utf8")),
  );

  const direct = [
    ...new Set(
      imports.flatMap((body) =>
        [
          ...body.matchAll(
            /import\s*\(\s*[`'"](.\/startup-shell-[^`'"]+\.js)[`'"]\s*\)/gu,
          ),
        ].map((match) => match[1]!.slice(2)),
      ),
    ),
  ];

  if (direct.length !== 1 || !names.includes(direct[0]!))
    throw new Error("Ambiguous directly imported startup shell");
  const shell = direct;
  startupShellPath = "/assets/" + shell[0];
  report.heldModule = {
    path: startupShellPath,
    sha256: createHash("sha256")
      .update(await readFile(join(dist, "assets", shell[0])))
      .digest("hex"),
    entryReferenceVerified: true,
  };
  const target = await prepare("qa-startup-held-empty");
  gatedSessions.add(target);
  const win = await windowFor(target);
  await bounded(
    win.webContents.loadURL(origin + "/__qa_private_read_state"),
    30000,
  );
  report.initialSnapshotState = await evaluate(
    win,
    "(async()=>({databasePresent:(await indexedDB.databases()).some(d=>d.name==='omnyo-thread-open-snapshots')}))()",
  );

  if (
    (report.initialSnapshotState as { databasePresent: boolean })
      .databasePresent
  )
    throw new Error("Held first-screen profile was not empty");
  win.webContents.debugger.attach("1.3");
  await win.webContents.debugger.sendCommand("Page.enable");
  await win.webContents.debugger.sendCommand(
    "Page.addScriptToEvaluateOnNewDocument",
    { source: probe(fixture.threadPath) },
  );
  await checkpoint("startup-shell-held");
  const loading = win.webContents.loadURL(origin + fixture.threadPath);
  loading.catch(() => {});

  try {
    await collect(win, "startup-shell-held", true);
    const until = Date.now() + 10000;

    while (
      !gateReceipts.some((row) => row.result === "pending") &&
      Date.now() < until
    )
      await pause(100);
    let before = await evaluate(win, "globalThis.__nativeChatReadProof");
    const sidebarDeadline = Date.now() + 15000;

    while (
      before?.sidebarFirstVisibleMs == null &&
      !before?.timeout &&
      Date.now() < sidebarDeadline
    ) {
      await pause(100);
      before = await evaluate(win, "globalThis.__nativeChatReadProof");
    }

    const held = gateReceipts
      .filter((row) => row.result === "pending")
      .map((row) => ({ ...row }));

    const sidebarLink = await evaluate(
      win,
      `(()=>{const docs=[document,...[...document.querySelectorAll('iframe[data-early-live-read],iframe[data-native-saved-reader]')].map(f=>f.contentDocument).filter(Boolean)];const link=docs.flatMap(d=>[...d.querySelectorAll('a[data-sidebar-thread-id]')]).find(a=>{const r=a.getBoundingClientRect();return r.width>0&&r.height>0&&r.bottom>0&&r.top<a.ownerDocument.defaultView.innerHeight&&a.checkVisibility({checkOpacity:true,checkVisibilityCSS:true});});if(!link)return {present:false,focusable:false,navigable:false};link.focus();const url=new URL(link.href,location.href);return {present:true,focusable:link.ownerDocument.activeElement===link,navigable:url.origin===location.origin&&url.pathname.includes('/threads/')};})()`,
    );

    report.startupHold = {
      sidebarLink,
      beforeRelease: before,
      heldRequestsBeforeRelease: held,
      checkedAt: Date.now(),
    };

    const painted =
      before?.textMs != null &&
      before?.imageMs != null &&
      before?.titleMs != null &&
      before?.sidebarFirstVisibleMs != null &&
      sidebarLink.navigable &&
      sidebarLink.focusable;

    startupGateReason =
      painted && held.length
        ? "paint-verified"
        : "required-paint-or-hold-missing";
    releaseStartupShell?.();
    await bounded(loading, 30000);
    await recordHandoff(win);
    const after = await evaluate(win, "globalThis.__nativeChatReadProof");
    report.cases.push({ kind: "startup-shell-handoff", ...after });
    report.gates = gateReceipts;

    if (
      !painted ||
      !held.length ||
      !after?.liveHandoffMs ||
      !after?.handoffPixels
    )
      throw new Error("Held first-screen or canonical handoff failed");
  } finally {
    startupGateReason ??= "cleanup";
    releaseStartupShell?.();
    win.destroy();
  }
}

async function run() {
  await app.whenReady();

  if (live)
    await installLocalServerSessionCookie({
      cookies: session.defaultSession.cookies,
      dataDir: live.dataDir,
      serverUrl: origin,
    });
  await checkpoint("ready");

  try {
    report.webBuildSource = installedWeb
      ? "existing-coordinator-web"
      : "frozen-candidate-dist";

    const indexBytes = installedWeb
      ? Buffer.from(
          await (
            await net.fetch(origin + "/", {
              headers,
              bypassCustomProtocolHandlers: true,
              signal: AbortSignal.timeout(10000),
            })
          ).arrayBuffer(),
        )
      : await readFile(join(dist, "index.html"));

    report.indexSha256 = createHash("sha256").update(indexBytes).digest("hex");
    await checkpoint("ownership");
    const readinessWindow = await windowFor(session.defaultSession);
    const ownershipStarted = performance.now();
    report.localOwnershipVerified =
      (await bounded(owner.get(), 15000)) !== null;
    recordNativeCall({
      kind: "owner-verification",
      caller: "qa-setup",
      elapsedMs: performance.now() - ownershipStarted,
      present: report.localOwnershipVerified,
    });
    readinessWindow.destroy();

    if (!report.localOwnershipVerified)
      throw new Error("Native local ownership verification failed");

    if (!process.argv.includes("--trust-only")) {
      if (live) {
        await runPrivateRead();

        return;
      }

      if (condition === "startup-shell-hold") {
        await measureHeldStartup();

        return;
      }

      if (process.argv.includes("--empty-only")) {
        if (!fixture?.threadPath)
          throw new Error("Empty control requires a fixture route");
        await measure(
          await prepare("qa-unsynced"),
          fixture.threadPath,
          "unsynced-separate-document-first-open",
          true,
        );

        return;
      }

      const synced = await prepare("qa-synced");
      const first = await windowFor(synced);
      const visited = new Set<string>();
      first.webContents.on("did-navigate", (_event, url) =>
        visited.add(new URL(url).pathname),
      );
      first.webContents.on("did-navigate-in-page", (_event, url) =>
        visited.add(new URL(url).pathname),
      );
      await checkpoint("seed-load");
      await bounded(first.webContents.loadURL(origin + "/"), 60000);
      await checkpoint("seed-poll");

      let ready: {
        href: string;
        images: number;
        bytes: number;
        textRows: number;
        scopeVerified: boolean;
        coverage: string | null;
      } | null = null;

      const seedDeadline = Date.now() + 60000;

      for (; Date.now() < seedDeadline && !ready;) {
        if (fixture)
          await evaluate(
            first,
            "[...document.querySelectorAll('button[aria-expanded=false]')].find(e=>e.textContent.includes('Finished'))?.click()",
          );
        ready = await evaluate(first, `(${snapshotQuery})()`);

        if (process.argv.includes("--diagnostic") && !ready)
          await checkpoint("seed-poll", {
            cache: await evaluate(first, cacheDiagnostic),
          });

        if (!ready) await pause(500);
      }

      if (!ready) {
        report.diagnostic = await evaluate(
          first,
          "globalThis.__nativeSyncStatus ?? null",
        );
        await checkpoint("seed-unavailable");
        throw new Error("No production-synced image chat within 60 seconds");
      }

      if (fixture?.coverage) {
        let coverage = await evaluate(
          first,
          `fetch('/api/v1/sidebar-bootstrap').then(r=>r.json()).then(data=>{const rows=[data.personalProject,...data.projects].flatMap(p=>p.threads).filter(t=>t.visibility==='visible'&&t.deletedAt===null&&t.archivedAt===null).sort((a,b)=>b.latestAttentionAt-a.latestAttentionAt);const target=${JSON.stringify(fixture.threadPath?.split("/").at(-1))};const saved=JSON.parse(localStorage.getItem('omnyo.sidebar-bootstrap.2')||'null');const cached=saved?[saved.data.personalProject,...saved.data.projects].flatMap(p=>p.threads):[];return {titleCount:rows.length,uniqueTitleCount:new Set(rows.map(t=>t.title)).size,targetRank:rows.findIndex(t=>t.id===target)+1,targetTitleVerified:rows.find(t=>t.id===target)?.title==='Performance fixture A',cachedTitleCount:cached.length,cachedUniqueTitleCount:new Set(cached.map(t=>t.title)).size,cachedTargetTitleVerified:cached.find(t=>t.id===target)?.title==='Performance fixture A'};})`,
        );

        for (
          let attempt = 0;
          attempt < 20 &&
          coverage.cachedTitleCount !== fixture.coverage.expectedTitles;
          attempt++
        ) {
          await pause(100);
          coverage = {
            ...coverage,
            ...(await evaluate(
              first,
              `(()=>{const target=${JSON.stringify(fixture.threadPath?.split("/").at(-1))};const saved=JSON.parse(localStorage.getItem('omnyo.sidebar-bootstrap.2')||'null');const rows=saved?[saved.data.personalProject,...saved.data.projects].flatMap(p=>p.threads):[];return {cachedTitleCount:rows.length,cachedUniqueTitleCount:new Set(rows.map(t=>t.title)).size,cachedTargetTitleVerified:rows.find(t=>t.id===target)?.title==='Performance fixture A'};})()`,
            )),
          };
        }

        report.coverage = coverage;
        await checkpoint("coverage-verified");

        if (
          coverage.titleCount !== fixture.coverage.expectedTitles ||
          coverage.uniqueTitleCount !== fixture.coverage.expectedTitles ||
          coverage.targetRank !== fixture.coverage.expectedTargetRank ||
          !coverage.targetTitleVerified ||
          coverage.cachedTitleCount !== fixture.coverage.expectedTitles ||
          coverage.cachedUniqueTitleCount !== fixture.coverage.expectedTitles ||
          !coverage.cachedTargetTitleVerified ||
          ready.coverage !== "first-screen" ||
          ready.textRows < 1 ||
          ready.images < 1 ||
          ready.bytes < 1
        )
          throw new Error("Synthetic catalog coverage or target rank mismatch");
      }

      const href = ready.href;
      report.preload = {
        imageCount: ready.images,
        eligibleAssistantRows: ready.textRows,
        scopeVerified: ready.scopeVerified,
        imageBytes: ready.bytes,
        savedCoverage: ready.coverage,
        routeDigest: createHash("sha256").update(href).digest("hex"),
        neverOpened: !visited.has(href),
      };

      if (process.argv.includes("--control")) {
        const control = await evaluate(
          first,
          `new Promise(resolve=>{const node=document.createElement('span');node.textContent='Frame control';node.style.cssText='position:fixed;left:8px;top:8px;z-index:2147483647;pointer-events:none;background:white;color:black';const started=performance.now();document.body.appendChild(node);const intervals=[];let previous=null;let paintOpportunity=null;function frame(now){if(previous!==null)intervals.push(now-previous);previous=now;if(intervals.length===1)paintOpportunity=now-started;if(intervals.length===10){const result={kind:'settled-frame-control',intervalsMs:intervals,domTextPaintOpportunityMs:paintOpportunity,totalControlMs:now-started,measuredNodePresent:node.getBoundingClientRect().width>0};node.remove();resolve(result);}else requestAnimationFrame(frame);}requestAnimationFrame(frame);})`,
        );

        report.cases.push(control);
        await checkpoint("frame-control");
      }

      if (condition) {
        report.condition = condition;
        gatedSessions.add(synced);

        if (condition === "full-offline") {
          networkOffline = true;
          synced.enableNetworkEmulation({ offline: true });
        }

        if (condition === "full-offline" || condition === "api-offline") {
          report.offlineControl = await evaluate(
            first,
            `fetch('/api/v1/server/runtime?qa_offline_probe=1',{cache:'no-store'}).then(response=>({requestFailed:!response.ok,status:response.status,online:navigator.onLine}),()=>({requestFailed:true,status:null,online:navigator.onLine}))`,
          );
          await checkpoint("offline-armed");
        }

        if (condition.startsWith("foreground-")) {
          await tap(
            first,
            href,
            "synced-tap-" + condition,
            false,
            ready.images > 0,
          );
          report.cases.push({
            kind: "paint-gate-state",
            checkedAt: Date.now(),
            gates: gateReceipts.map((gate) => ({ ...gate })),
          });
        } else {
          first.destroy();
          await measure(
            synced,
            href,
            "synced-cold-" + condition,
            ready.images > 0,
          );
        }

        if (gateReleaseAt > Date.now())
          await pause(gateReleaseAt - Date.now() + 200);
        report.gates = gateReceipts;

        return;
      }

      if (process.argv.includes("--cold-only")) {
        first.destroy();
        await measure(
          synced,
          href,
          "synced-separate-document-first-open",
          ready.images > 0,
        );
        await checkpoint("unsynced-new-document");
        await measure(
          await prepare("qa-unsynced"),
          href,
          "unsynced-separate-document-first-open",
          ready.images > 0,
        );

        return;
      }

      await checkpoint("tap");

      if (process.argv.includes("--remaining")) {
        await evaluate(
          first,
          `[...document.querySelectorAll('a[data-sidebar-thread-id]')].find(a=>a.getAttribute('href')===${JSON.stringify(href)}).click()`,
        );
        await pause(1500);
      } else {
        await tap(
          first,
          href,
          "synced-same-document-never-opened-tap",
          false,
          ready.images > 0,
        );
      }

      if (
        process.argv.includes("--profile-only") ||
        process.argv.includes("--tap-only")
      )
        return;

      const secondaryPath: string | null = await evaluate(
        first,
        `[...document.querySelectorAll('a[data-sidebar-thread-id]')].map(a=>a.getAttribute('href')).find(path=>path&&path!==${JSON.stringify(href)})??null`,
      );

      if (!secondaryPath)
        throw new Error("Second fixture route is unavailable");
      await evaluate(
        first,
        `[...document.querySelectorAll('a[data-sidebar-thread-id]')].find(a=>a.getAttribute('href')===${JSON.stringify(secondaryPath)}).click()`,
      );

      for (let n = 0; n < 60; n++) {
        if (
          await evaluate(
            first,
            `location.pathname===${JSON.stringify(secondaryPath)}`,
          )
        )
          break;
        await pause(100);
      }

      await checkpoint("revisit");
      await tap(
        first,
        href,
        "synced-same-document-revisit",
        false,
        ready.images > 0,
      );

      if (process.argv.includes("--navigation-only")) return;
      first.destroy();
      const coldSynced = await prepare("qa-cold-synced");
      const coldSeed = await windowFor(coldSynced);
      await bounded(coldSeed.webContents.loadURL(origin + "/"), 60000);

      let coldReady: {
        href: string;
        images: number;
        bytes: number;
        textRows: number;
        scopeVerified: boolean;
        coverage: string | null;
      } | null = null;

      const coldDeadline = Date.now() + 60000;

      for (; Date.now() < coldDeadline && !coldReady;) {
        if (fixture)
          await evaluate(
            coldSeed,
            "[...document.querySelectorAll('button[aria-expanded=false]')].find(e=>e.textContent.includes('Finished'))?.click()",
          );
        coldReady = await evaluate(coldSeed, `(${snapshotQuery})()`);

        if (!coldReady) await pause(500);
      }

      if (!coldReady)
        throw new Error("Second independent production sync did not finish");
      report.cases.push({
        kind: "cold-sync-receipt",
        imageCount: coldReady.images,
        eligibleAssistantRows: coldReady.textRows,
        scopeVerified: coldReady.scopeVerified,
        imageBytes: coldReady.bytes,
        routeDigest: createHash("sha256").update(coldReady.href).digest("hex"),
        neverOpened:
          new URL(coldSeed.webContents.getURL()).pathname !== coldReady.href,
      });
      coldSeed.destroy();
      await measure(
        coldSynced,
        coldReady.href,
        "synced-separate-document-first-open",
        coldReady.images > 0,
      );
      await checkpoint("unsynced-new-document");
      await measure(
        await prepare("qa-unsynced"),
        href,
        "unsynced-separate-document-first-open",
        ready.images > 0,
      );
    }
  } catch (error) {
    report.error = error instanceof Error ? error.name : "NativeProofError";

    if (error instanceof Error) {
      report.failureDiagnostic = {
        category:
          [
            "is not a function",
            "not defined",
            "Failed to execute",
            "Cannot",
            "Bound exceeded",
          ].find((value) => error.message.includes(value)) ?? "other",
        identifier:
          [
            "__startNativeReadProbe",
            "count",
            "docs",
            "row",
            "earlier",
            "viewport",
            "watch",
            "privateImageMatches",
            "expectedMediaRows",
          ].find((value) => error.message.includes(value)) ?? null,
        messageDigest: createHash("sha256").update(error.message).digest("hex"),
      };
    }

    report.failureCode =
      error instanceof Error && error.message === "Bound exceeded"
        ? "operation-timeout"
        : error instanceof Error && error.message.includes("production-sync")
          ? "sync-timeout"
          : "native-proof-operation-failed";
  } finally {
    for (const win of webContents.values())
      if (!win.isDestroyed()) win.destroy();
    report.complete = true;
    await checkpoint(report.phase ?? "complete");
    app.exit(0);
  }
}

void run().catch(async () => {
  report.error = "UnhandledNativeProofFailure";
  await checkpoint(report.phase ?? "startup");
  app.exit(1);
});
