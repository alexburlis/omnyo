import {
  app,
  BrowserWindow,
  ipcMain,
  net,
  session,
  safeStorage,
} from "electron";
import { readFileSync, existsSync, writeFileSync, renameSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve, join, extname } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import {
  installLocalServerSessionCookie,
  readDesktopLocalAuthHeaders,
} from "../../../apps/desktop/src/local-server-auth.js";
import {
  createReadReplicaScopeOwner,
  verifyLocalReadReplicaOwnership,
} from "../../../apps/desktop/src/read-replica-scope.js";
import { assertTrustedApplicationIpcSender } from "../../../apps/desktop/src/desktop-ipc-sender.js";
import { createDesktopReadGrant } from "../../../apps/desktop/src/desktop-read-grant.js";
import {
  desktopReadGrantBinding,
  issueDesktopReadGrant,
} from "../../../apps/desktop/src/desktop-read-grant-enrollment.js";
import { readGrantOperationSchema } from "../../../packages/domain/src/native-read-grant.js";
import { OMNYO_DESKTOP_READ_REPLICA_GRANT_CHANNEL } from "../../../packages/desktop-contract/src/index.js";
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

app.on("window-all-closed", () => {});

const origin = fixture?.origin ?? DEFAULT_OMNYO_SERVER_URL;

const condition =
  process.argv
    .find((argument) => argument.startsWith("--condition="))
    ?.slice("--condition=".length) ?? null;

if (condition && !fixture)
  throw new Error("Dependency holds require an isolated synthetic fixture");

let networkOffline = false;

const gatedSessions = new WeakSet<Electron.Session>();

const gateReceipts: {
  path: string;
  startedAt: number;
  releasedAt: number | null;
  result: string;
}[] = [];

let gateReleaseAt = 0;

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

const localDataDir = fixture?.dataDir;

const headers = readDesktopLocalAuthHeaders({
  dataDir: localDataDir,
  serverUrl: origin,
});

if (!Object.keys(headers).length)
  throw new Error("Native local ownership is unavailable");

const identity = {};

const windows = new Set<number>();

const webContents = new Map<number, BrowserWindow>();

const owner = createReadReplicaScopeOwner({
  current: () => ({
    credential: identity,
    generation: 1,
    serverOrigin: origin,
  }),
  verify: () =>
    verifyLocalReadReplicaOwnership({
      serverOrigin: origin,
      fetchImpl: (input, init) =>
        net.fetch(input instanceof URL ? input.href : input, {
          ...init,
          headers,
          bypassCustomProtocolHandlers: true,
          signal: AbortSignal.timeout(5000),
        }),
    }),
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
  target: { kind: "builtin" as const },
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
        bypassCustomProtocolHandlers: true,
        signal: AbortSignal.timeout(5000),
      });

const trust = {
  applicationWindowWebContentsIds: windows,
  getAllowedAppOrigin: () => origin,
};

ipcMain.handle(OMNYO_DESKTOP_GET_READ_REPLICA_SCOPE_CHANNEL, async (event) => {
  assertTrustedApplicationIpcSender(event, trust);
  const scope = await owner.get();
  assertTrustedApplicationIpcSender(event, trust);

  return scope;
});

ipcMain.handle(OMNYO_DESKTOP_READ_REPLICA_GRANT_CHANNEL, async (event, raw) => {
  assertTrustedApplicationIpcSender(event, trust);
  const operation = readGrantOperationSchema.parse(raw);
  const binding = await desktopReadGrantBinding(grantContext);

  if (!binding) return null;

  if (operation === "clear") {
    await grantStore.clear();

    return null;
  }

  const grant =
    operation === "get"
      ? await grantStore.get(binding)
      : await grantStore.refresh(binding, () =>
          issueDesktopReadGrant(grantContext, grantFetch),
        );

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
});

ipcMain.handle("omnyo-desktop:get-server-choices", () => [
  { id: "builtin", name: "This Mac", active: true },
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
  complete?: boolean;
  method: string;
  indexSha256?: string;
  localOwnershipVerified?: boolean;
  preload?: unknown;
  coverage?: unknown;
  cases: unknown[];
  error?: string;
  failureCode?: string;
  phase?: string;
  diagnostic?: unknown;
  preloadError?: string;
  condition?: string | null;
  gates?: typeof gateReceipts;
  grant?: unknown;
  offlineControl?: unknown;
  apiDiagnostics?: Record<string, unknown>;
} = {
  schema: 1,
  method:
    "Instrumented Electron with production preload and native local ownership verifier; candidate static UI overrides only, real local coordinator reads, no conversation text or screenshots retained",
  cases: [],
};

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

function evaluate(win: BrowserWindow, source: string): Promise<any> {
  return bounded(win.webContents.executeJavaScript(source), 15000);
}

const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

async function prepare(name: string) {
  const target = session.fromPartition(name, { cache: false });
  await installLocalServerSessionCookie({
    cookies: target.cookies,
    dataDir: localDataDir,
    serverUrl: origin,
  });
  target.protocol.handle("http", async (request) => {
    const url = new URL(request.url);

    if (url.origin !== origin) return new Response(null, { status: 403 });

    if (gatedSessions.has(target) && condition === "full-offline") {
      gateReceipts.push({
        path: url.pathname,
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
        path: url.pathname,
        startedAt: Date.now(),
        releasedAt: null,
        result: "offline",
      });

      return new Response(null, { status: 503 });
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

    if (request.method !== "GET") return new Response(null, { status: 405 });

    if (/\/(?:files|terminal|exec|secrets)(?:\/|$)/u.test(url.pathname))
      return new Response(null, { status: 403 });

    const response = await net.fetch(request.url, {
      method: "GET",
      headers,
      bypassCustomProtocolHandlers: true,
      signal: AbortSignal.timeout(30000),
    });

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

async function windowFor(target: Electron.Session) {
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
  win.once("ready-to-show", () => win.showInactive());
  let diagnosticPending = false;

  const diagnosticTimer = setInterval(async () => {
    if (diagnosticPending || win.isDestroyed()) return;
    diagnosticPending = true;

    try {
      const info = await bounded(
        evaluate(
          win,
          `({ready:document.readyState,visibility:document.visibilityState,native:typeof window.omnyoDesktop?.getReadReplicaScope,sidebarRows:document.querySelectorAll("a[data-sidebar-thread-id]").length,timelineRows:document.querySelectorAll("[data-timeline-row-kind]").length,resources:performance.getEntriesByType("resource").length,serviceWorkerAvailable:"serviceWorker" in navigator,secureContext:isSecureContext,serviceWorkerControlled:!!navigator.serviceWorker?.controller,sync:globalThis.__nativeSyncStatus??null,writer:globalThis.__writerProbe??null})`,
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
  const id = win.webContents.id;
  windows.add(id);
  webContents.set(id, win);
  win.on("closed", () => {
    windows.delete(id);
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
    const expected=${JSON.stringify(href)}, expectedText=${JSON.stringify(expectedText)};
    globalThis.__startNativeReadProbe=(epoch=0)=>{
      globalThis.__stopNativeReadProbe?.();
      const proof={shellMs:null,textMs:null,imageMs:null,titleMs:null,sidebarMs:null,sidebarFirstVisibleMs:null,sidebarAlreadyVisible:false,blobImage:false,timeOrigin:performance.timeOrigin,epoch,timeout:false,firstRafMs:null,mutationMs:null,imageMountMs:null,imageReadyMs:null,liveHandoffMs:null,longTasks:[]};
      globalThis.__nativeChatReadProof=proof;
      let raf=0,dirty=true,candidates=[],rootObserved=false,tasks=null;
      const watched=new WeakSet(),observers=[];
      const clip=(el,rect)=>{const view=el.ownerDocument.defaultView;let r={left:Math.max(0,rect.left),top:Math.max(0,rect.top),right:Math.min(view.innerWidth,rect.right),bottom:Math.min(view.innerHeight,rect.bottom)};for(let p=el.parentElement;p;p=p.parentElement){const s=view.getComputedStyle(p);if(/hidden|clip|auto|scroll/.test(s.overflowX+s.overflowY)){const c=p.getBoundingClientRect();r={left:Math.max(r.left,c.left),right:Math.min(r.right,c.right),top:Math.max(r.top,c.top),bottom:Math.min(r.bottom,c.bottom)};}}return r;};
      const visible=(el,frame)=>{
        if(!el||!el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))return false;
        let r=clip(el,el.getBoundingClientRect());if(r.right<=r.left||r.bottom<=r.top)return false;
        if(frame){if(!frame.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))return false;const f=frame.getBoundingClientRect();const outer=clip(frame,{left:f.left+r.left,top:f.top+r.top,right:f.left+r.right,bottom:f.top+r.bottom});if(outer.right<=outer.left||outer.bottom<=outer.top)return false;const x=(outer.left+outer.right)/2,y=(outer.top+outer.bottom)/2;const top=document.elementFromPoint(x,y);if(top!==frame)return false;r={left:x-f.left,right:x-f.left,top:y-f.top,bottom:y-f.top};}
        const hit=el.ownerDocument.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2);return !!hit&&(el.contains(hit)||hit.contains(el));
      };
      const watch=(doc)=>{if(!doc?.documentElement||watched.has(doc))return;watched.add(doc);const o=new MutationObserver(()=>{dirty=true;});o.observe(doc.documentElement,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['style','class','hidden']});observers.push(o);};
      const lookup=()=>{
        dirty=false;watch(document);const contexts=[];const id=expected.split('/').at(-1);
        const live=document.querySelector('[data-chat-read-thread="'+id+'"]')??document.querySelector('[data-thread-initial-load="'+id+'"]');
        if(live)contexts.push({doc:document,frame:null,root:live,surface:'canonical'});
        for(const frame of document.querySelectorAll('iframe[data-native-saved-reader]')){try{const doc=frame.contentDocument;watch(doc);const root=doc?.querySelector('main[aria-label="Saved conversation"]');if(root)contexts.push({doc,frame,root,surface:'saved-iframe'});if(!frame.__qaObserved){frame.__qaObserved=true;frame.addEventListener('load',()=>{dirty=true;},{once:true});}}catch{}}
        candidates=contexts.map(c=>{const row=[...c.root.querySelectorAll('[data-timeline-row-kind="assistant"]')].find(el=>expectedText?el.textContent.includes(expectedText):el.textContent.trim().length>0)??null;const image=row?.querySelector('img')??(c.frame?c.root.querySelector('img'):null);const sidebar=[...c.doc.querySelectorAll('a[data-sidebar-thread-id]')].find(el=>el.getAttribute('href')===expected)??null;const title=[...c.doc.querySelectorAll('h1,[data-testid="thread-header-title"]')].find(el=>el.textContent.trim()==='Performance fixture A')??sidebar;const anySidebar=[...c.doc.querySelectorAll('a[data-sidebar-thread-id]')].find(el=>/^(Performance fixture A|Heavy render fixture|Coverage decoy [0-9]+)$/.test(el.textContent.trim())&&visible(el,c.frame))??null;return {...c,row,image,sidebar,title,anySidebar};});
        const outerSidebar=[...document.querySelectorAll('a[data-sidebar-thread-id]')].find(el=>el.getAttribute('href')===expected)??null;
        if(outerSidebar&&!candidates.some(c=>!c.frame))candidates.push({doc:document,frame:null,root:null,row:null,image:null,sidebar:outerSidebar,title:outerSidebar,surface:'canonical'});
        if(location.pathname===expected&&candidates.some(c=>c.row)&&proof.mutationMs===null)proof.mutationMs=performance.now()-epoch;
        if(location.pathname===expected&&candidates.some(c=>c.image)&&proof.imageMountMs===null)proof.imageMountMs=performance.now()-epoch;
      };
      const pixels=(image)=>{if(!image?.complete||image.naturalWidth!==160||image.naturalHeight!==90)return null;try{const canvas=image.ownerDocument.createElement('canvas');canvas.width=160;canvas.height=90;const ctx=canvas.getContext('2d');ctx.drawImage(image,0,0);const data=[Array.from(ctx.getImageData(10,10,1,1).data),Array.from(ctx.getImageData(150,80,1,1).data)];return [[53,121,166],[42,114,80]].every((rgb,i)=>rgb.every((v,c)=>Math.abs(v-data[i][c])<=6))?data:null;}catch{return null;}};
      lookup();for(const c of candidates)if(c.anySidebar){proof.sidebarFirstVisibleMs=0;proof.sidebarFirstVisibleTitle=c.anySidebar.textContent.trim();proof.sidebarFirstVisibleSurface=c.surface;break;}for(const c of candidates)if(visible(c.title,c.frame)){proof.titleMs=0;proof.titleSurface=c.surface;break;}for(const c of candidates)if(visible(c.sidebar,c.frame)){proof.sidebarMs=0;proof.sidebarAlreadyVisible=true;proof.sidebarSurface=c.surface;break;}
      try{tasks=new PerformanceObserver(list=>{for(const entry of list.getEntries())if(proof.longTasks.length<20)proof.longTasks.push({start:entry.startTime-epoch,duration:entry.duration});});tasks.observe({entryTypes:['longtask']});}catch{}
      const stop=()=>{cancelAnimationFrame(raf);for(const o of observers)o.disconnect();tasks?.disconnect();};globalThis.__stopNativeReadProbe=stop;
      const handoff=()=>{if(proof.textSurface!=='saved-iframe'){proof.liveHandoffMs=proof.textMs;return;}let pending=false;const done=()=>{observer.disconnect();document.removeEventListener('omnyo-chat-read-painted',queue);document.removeEventListener('load',queue,true);clearTimeout(timer);};const check=()=>{pending=false;dirty=true;lookup();const live=candidates.find(c=>c.surface==='canonical');if(live&&visible(live.row,null)&&visible(live.image,null)&&pixels(live.image)){proof.liveHandoffMs=performance.now()-epoch;done();}};const queue=()=>{if(!pending){pending=true;requestAnimationFrame(check);}};const observer=new MutationObserver(queue);observer.observe(document.documentElement,{subtree:true,childList:true,attributes:true});document.addEventListener('omnyo-chat-read-painted',queue);document.addEventListener('load',queue,true);const timer=setTimeout(done,45000);globalThis.__stopNativeReadProbe=()=>{stop();done();};queue();};
      function scan(){
        if(dirty||!rootObserved){lookup();rootObserved=!!document.documentElement;}
        if(proof.firstRafMs===null)proof.firstRafMs=performance.now()-epoch;
        if(proof.shellMs===null){const shell=document.querySelector('iframe[data-native-saved-reader]')??document.querySelector('main')??document.querySelector('[data-thread-initial-load]');if(visible(shell,null))proof.shellMs=performance.now()-epoch;}
        if(location.pathname===expected)for(const c of candidates){
          if(proof.sidebarFirstVisibleMs===null&&c.anySidebar&&visible(c.anySidebar,c.frame)){proof.sidebarFirstVisibleMs=performance.now()-epoch;proof.sidebarFirstVisibleTitle=c.anySidebar.textContent.trim();proof.sidebarFirstVisibleSurface=c.surface;}
          if(proof.titleMs===null&&visible(c.title,c.frame)){proof.titleMs=performance.now()-epoch;proof.titleSurface=c.surface;}
          if(proof.sidebarMs===null&&visible(c.sidebar,c.frame)){proof.sidebarMs=performance.now()-epoch;proof.sidebarSurface=c.surface;}
          if(proof.textMs===null&&visible(c.row,c.frame)){proof.textMs=performance.now()-epoch;proof.textSurface=c.surface;proof.exactTextVerified=expectedText!==null;proof.mountedBodyCount=[...c.root.querySelectorAll('[data-timeline-row-kind]')].filter(el=>el.getBoundingClientRect().height>0).length;const rect=c.row.getBoundingClientRect();proof.targetGeometry={x:rect.x,y:rect.y,width:rect.width,height:rect.height};proof.targetGeometrySpace=c.frame?'iframe':'top';if(c.frame){const f=c.frame.getBoundingClientRect();proof.targetFrameGeometry={x:f.x,y:f.y,width:f.width,height:f.height};}}
          if(proof.imageReadyMs===null&&c.image?.complete&&c.image.naturalWidth>0)proof.imageReadyMs=performance.now()-epoch;
          if(proof.imageMs===null&&visible(c.image,c.frame)){const data=pixels(c.image);if(data){proof.imageWidth=160;proof.imageHeight=90;proof.imagePixels=data;proof.blobImage=c.image.currentSrc.startsWith('blob:');proof.imageSurface=c.surface;proof.imageMs=performance.now()-epoch;}}
        }
        if(proof.textMs!==null&&proof.imageMs!==null&&proof.titleMs!==null){stop();handoff();return;}
        if(performance.now()-epoch>45000){proof.timeout=true;stop();return;}
        raf=requestAnimationFrame(scan);
      }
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

  report.cases.push({
    kind,
    imageExpected: expectImage,
    ...result,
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
    Reflect.get(row, "textSurface") !== "saved-iframe"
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
  await collect(win, kind, expectImage);
  await recordHandoff(win);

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

async function tap(
  win: BrowserWindow,
  href: string,
  kind: string,
  forward = false,
  expectImage = true,
) {
  const profiling = process.argv.includes("--profile-only");

  if (profiling) {
    if (!win.webContents.debugger.isAttached())
      win.webContents.debugger.attach("1.3");
    await win.webContents.debugger.sendCommand("Profiler.enable");
    await win.webContents.debugger.sendCommand("Profiler.start");
  }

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

  if (profiling) {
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

    for (let i = 0; i < (profile.samples?.length ?? 0); i++) {
      const id = profile.samples[i];
      const duration = profile.timeDeltas?.[i] ?? 0;

      if (!counts.has(id)) counts.set(id, { self: 0, total: 0 });
      counts.get(id)!.self += duration;
      let current: number | undefined = id;

      while (current !== undefined) {
        if (!counts.has(current)) counts.set(current, { self: 0, total: 0 });
        counts.get(current)!.total += duration;
        current = parents.get(current);
      }
    }

    const top = [...counts]
      .map(([id, count]) => ({
        function: nodes.get(id)?.callFrame.functionName ?? "",
        script: (nodes.get(id)?.callFrame.url ?? "")
          .split("/")
          .at(-1)
          ?.split("?")[0],
        lineNumber: nodes.get(id)?.callFrame.lineNumber,
        columnNumber: nodes.get(id)?.callFrame.columnNumber,
        selfMs: count.self / 1000,
        totalMs: count.total / 1000,
      }))
      .sort((a, b) => b.selfMs - a.selfMs)
      .slice(0, 20);

    report.cases.push({
      kind: "v8-profile-summary",
      spanMs: (profile.endTime - profile.startTime) / 1000,
      samples: profile.samples?.length ?? 0,
      top,
    });
  }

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

async function run() {
  await app.whenReady();
  await checkpoint("ready");

  try {
    report.indexSha256 = createHash("sha256")
      .update(await readFile(join(dist, "index.html")))
      .digest("hex");
    await checkpoint("ownership");
    const readinessWindow = await windowFor(session.defaultSession);
    report.localOwnershipVerified =
      (await bounded(owner.get(), 15000)) !== null;
    readinessWindow.destroy();

    if (!report.localOwnershipVerified)
      throw new Error("Native local ownership verification failed");

    if (!process.argv.includes("--trust-only")) {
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
