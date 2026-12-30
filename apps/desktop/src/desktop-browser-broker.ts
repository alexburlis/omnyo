import { randomUUID } from "node:crypto";
import type {
  OmnyoDesktopBrowserCookieSyncStatus,
  OmnyoDesktopBrowserControlState,
  OmnyoDesktopBrowserTarget,
} from "@omnyo/desktop-contract";
import { isRawThreadId } from "@omnyo/domain";
import type {
  DesktopBrowserBrokerCommand,
  DesktopBrowserBrokerResult,
  DesktopBrowserCookieSyncStatus,
  DesktopBrowserChanged,
  DesktopBrowserInstance,
  DesktopBrowserLease,
  DesktopBrowserTab,
  DesktopRendererProfile,
} from "@omnyo/host-daemon-contract";
import {
  createDesktopBrowserCdpBridge,
  type DesktopBrowserCdpAdapter,
} from "./desktop-browser-cdp.js";
import { createDesktopBrowserCdpAdapter } from "./desktop-browser-cdp-adapter.js";
import {
  OMNYO_DESKTOP_BROWSER_CONTROL_CHANNEL,
  OMNYO_DESKTOP_BROWSER_REVEAL_CHANNEL,
} from "./desktop-browser-ipc.js";
import type {
  DesktopBrowserHostWindow,
  DesktopBrowserNativeTab,
  DesktopBrowserViewManager,
  OpenedChildTab,
} from "./desktop-browser-view.js";
import type { BrowserImportService } from "./browser-import/browser-import.js";
import { createBrowserCookieSync } from "./browser-import/cookie-sync.js";
import {
  electronBrowserCookieSyncHost,
  type BrowserCookieSyncHost,
} from "./browser-cookie-sync-ipc.js";

function remoteSyncStatus(
  status: OmnyoDesktopBrowserCookieSyncStatus,
): DesktopBrowserCookieSyncStatus {
  const { lastRun } = status;

  if (lastRun?.ok === false && lastRun.reason === "storageFailed")
    throw new Error(
      "Login sync is configured, but Omnyo could not save the sync result.",
    );

  if (status.paused)
    throw new Error("Login sync is paused. Review the browser settings.");

  return {
    source: status.source,
    running: status.running,
    nextRunAt: status.nextRunAt,
    lastRun,
  };
}

interface InstanceEntry {
  webContentsId: number;
  window: DesktopBrowserHostWindow;
  descriptor: DesktopBrowserInstance;
  threads: Set<string>;
}

interface ControlLease {
  instance: InstanceEntry;
  threadId: string;
  metadata: DesktopBrowserLease;
  tabs: Map<string, string>;
  timer: ReturnType<typeof setTimeout>;
  bridge: Awaited<ReturnType<typeof createDesktopBrowserCdpBridge>> | null;
  connection: { wsEndpoint: string; expiresAt: number } | null;
}

export function createDesktopBrowserBroker(args: {
  manager: DesktopBrowserViewManager;
  product: string;
  browserImport?: BrowserImportService;
  cookieSyncHost?: BrowserCookieSyncHost;
  profileRenderer?: (input: {
    webContentsId: number;
    durationMs: number;
  }) => Promise<DesktopRendererProfile>;
}) {
  const instances = new Map<string, InstanceEntry>();
  const leases = new Map<string, ControlLease>();
  const listeners = new Set<(event: DesktopBrowserChanged) => void>();
  const registryListeners = new Set<() => void>();
  const snapshots = new Map<string, string>();
  let hostId: string | null = null;

  function instanceForWindow(webContentsId: number): InstanceEntry | undefined {
    return [...instances.values()].find(
      (entry) => entry.webContentsId === webContentsId,
    );
  }

  function controlFor(
    instance: InstanceEntry,
    tabId: string,
  ): ControlLease | undefined {
    return [...leases.values()].find(
      (lease) => lease.instance === instance && lease.tabs.has(tabId),
    );
  }

  function tabsFor(
    instance: InstanceEntry,
    threadId: string,
  ): DesktopBrowserNativeTab[] {
    return args.manager.listTabs({
      hostWebContentsId: instance.webContentsId,
      threadId,
    });
  }

  function wireTab(
    instance: InstanceEntry,
    tab: DesktopBrowserNativeTab,
  ): DesktopBrowserTab {
    return {
      tabId: tab.tabId,
      threadId: tab.threadId,
      url: tab.url,
      title: tab.title ?? "",
      presentation: tab.presentation,
      control: controlFor(instance, tab.tabId)?.metadata ?? null,
    };
  }

  function publish(instance: InstanceEntry, threadId: string): void {
    if (
      instance.window.isDestroyed() ||
      instance.window.webContents.isDestroyed()
    )
      return;
    instance.threads.add(threadId);

    const tabs = tabsFor(instance, threadId).map((tab) =>
      wireTab(instance, tab),
    );

    const event: DesktopBrowserChanged = {
      type: "desktop-browser.changed",
      instanceId: instance.descriptor.instanceId,
      generation: instance.descriptor.generation,
      threadId,
      tabs,
    };

    const key = `${instance.descriptor.instanceId}:${threadId}`;
    const serialized = JSON.stringify(event);

    if (snapshots.get(key) === serialized) return;
    snapshots.set(key, serialized);

    if (isRawThreadId(threadId))
      for (const listener of listeners) listener(event);

    for (const tab of tabs) {
      instance.window.webContents.send(OMNYO_DESKTOP_BROWSER_CONTROL_CHANNEL, {
        tabId: tab.tabId,
        threadId,
        control: tab.control,
      });
    }
  }

  function revoke(lease: ControlLease): void {
    leases.delete(lease.metadata.leaseId);
    clearTimeout(lease.timer);

    for (const tab of tabsFor(lease.instance, lease.threadId)) {
      if (lease.tabs.get(tab.tabId) === tab.generation)
        args.manager.setTabLeased(
          {
            hostWebContentsId: lease.instance.webContentsId,
            threadId: lease.threadId,
            tabId: tab.tabId,
            generation: tab.generation,
          },
          false,
        );
    }

    void lease.bridge?.close().catch(() => undefined);
    publish(lease.instance, lease.threadId);
  }

  function changed(): void {
    for (const lease of [...leases.values()]) {
      const tabs = tabsFor(lease.instance, lease.threadId);

      for (const [id, generation] of lease.tabs) {
        if (
          !tabs.some((tab) => tab.tabId === id && tab.generation === generation)
        )
          lease.tabs.delete(id);
      }

      if (lease.tabs.size === 0) revoke(lease);
    }

    for (const instance of instances.values()) {
      const activeThreadIds = new Set<string>();

      for (const tab of args.manager.listTabs({
        hostWebContentsId: instance.webContentsId,
        threadId: null,
      })) {
        instance.threads.add(tab.threadId);
        activeThreadIds.add(tab.threadId);
      }

      for (const lease of leases.values()) {
        if (lease.instance === instance) activeThreadIds.add(lease.threadId);
      }

      for (const threadId of [...instance.threads]) {
        publish(instance, threadId);

        if (!activeThreadIds.has(threadId)) {
          instance.threads.delete(threadId);
          snapshots.delete(`${instance.descriptor.instanceId}:${threadId}`);
        }
      }
    }
  }

  function adoptIntoOpenerLease(opened: OpenedChildTab): void {
    const instance = instanceForWindow(opened.hostWebContentsId);

    if (!instance) return;
    const lease = controlFor(instance, opened.openerTabId);

    if (!lease || lease.threadId !== opened.threadId || lease.tabs.size >= 100)
      return;
    lease.tabs.set(opened.tabId, opened.generation);
    args.manager.setTabLeased(opened, true);
  }

  const unsubscribeManager = args.manager.subscribeAutomationTabs((opened) => {
    if (opened) adoptIntoOpenerLease(opened);
    changed();

    if (!opened || hostId === null) return;
    const instance = instanceForWindow(opened.hostWebContentsId);

    if (instance) reveal(instance, opened.threadId, opened.tabId);
  });

  const cookieSyncHost = args.cookieSyncHost ?? electronBrowserCookieSyncHost;

  const cookieSync = args.browserImport
    ? createBrowserCookieSync({
        browserImport: args.browserImport,
        session: () => args.manager.session(),
        statePath: cookieSyncHost.statePath(),
        ...(cookieSyncHost.vault ? { vault: cookieSyncHost.vault } : {}),
        ...(cookieSyncHost.log ? { log: cookieSyncHost.log } : {}),
      })
    : null;

  const unbindCookieSync = cookieSync
    ? cookieSyncHost.bind(
        cookieSync,
        (webContentsId) => instanceForWindow(webContentsId) !== undefined,
      )
    : () => undefined;

  function requireCookieSync() {
    if (!cookieSync) throw new Error("Browser cookie import is unavailable");

    return cookieSync;
  }

  function requireInstance(target: {
    instanceId: string;
    generation: string;
  }): InstanceEntry {
    const instance = instances.get(target.instanceId);

    if (
      !instance ||
      instance.descriptor.generation !== target.generation ||
      instance.window.isDestroyed()
    )
      throw new Error("Desktop instance is unavailable or has reconnected");

    return instance;
  }

  function requireTab(
    instance: InstanceEntry,
    threadId: string,
    tabId: string,
  ): DesktopBrowserNativeTab {
    const tab = tabsFor(instance, threadId).find((tab) => tab.tabId === tabId);

    if (!tab) throw new Error("Browser tab is outside the requested thread");

    return tab;
  }

  function reveal(
    instance: InstanceEntry,
    threadId: string,
    tabId: string,
  ): void {
    requireTab(instance, threadId, tabId);

    if (hostId === null)
      throw new Error("Desktop is not connected to its host daemon");
    instance.window.webContents.send(OMNYO_DESKTOP_BROWSER_REVEAL_CHANNEL, {
      tabId,
      threadId,
      desktopTarget: {
        hostId,
        instanceId: instance.descriptor.instanceId,
        generation: instance.descriptor.generation,
      },
    });
  }

  async function openConnection(lease: ControlLease) {
    if (lease.connection !== null) return lease.connection;

    const scope = {
      hostWebContentsId: lease.instance.webContentsId,
      threadId: lease.threadId,
    };

    const ensureLease = () => {
      if (
        leases.get(lease.metadata.leaseId) !== lease ||
        lease.metadata.expiresAt <= Date.now()
      )
        throw new Error("Browser control lease has expired");
    };

    const nativeAdapter = createDesktopBrowserCdpAdapter({
      manager: args.manager,
      async createTab(_scope, url, signal) {
        signal.throwIfAborted();
        ensureLease();

        if (lease.tabs.size >= 100)
          throw new Error("Browser lease tab limit reached");

        const tab = args.manager.createTab({
          hostWindow: lease.instance.window,
          threadId: lease.threadId,
          tabId: `browser:${randomUUID()}:none`,
          url,
          viewport: { width: 1280, height: 720 },
        });

        lease.tabs.set(tab.tabId, tab.generation);
        publish(lease.instance, lease.threadId);
        reveal(lease.instance, lease.threadId, tab.tabId);

        return tab.tabId;
      },
      async activateTab(_scope, tabId, signal) {
        signal.throwIfAborted();
        ensureLease();

        if (!lease.tabs.has(tabId))
          throw new Error("Tab is outside this lease");
        reveal(lease.instance, lease.threadId, tabId);
      },
      async closeTab(_scope, tabId, signal) {
        signal.throwIfAborted();
        ensureLease();
        const generation = lease.tabs.get(tabId);

        if (generation === undefined)
          throw new Error("Tab is outside this lease");
        lease.tabs.delete(tabId);
        args.manager.closeTab({ ...scope, tabId, generation });
      },
    });

    const adapter: DesktopBrowserCdpAdapter = {
      ...nativeAdapter,
      listTabs(requestedScope) {
        if (leases.get(lease.metadata.leaseId) !== lease) return [];

        return nativeAdapter
          .listTabs(requestedScope)
          .filter((tab) => lease.tabs.has(tab.tabId));
      },
    };

    const bridge = await createDesktopBrowserCdpBridge({
      adapter,
      product: args.product,
    });

    try {
      ensureLease();
      const grant = bridge.grant(scope, lease.metadata.expiresAt);
      lease.bridge = bridge;
      lease.connection = {
        wsEndpoint: grant.endpoint,
        expiresAt: grant.expiresAt,
      };

      return lease.connection;
    } catch (error) {
      await bridge.close();
      throw error;
    }
  }

  return {
    registerWindow(window: DesktopBrowserHostWindow) {
      if (instanceForWindow(window.webContents.id)) return;

      const descriptor: DesktopBrowserInstance = {
        instanceId: randomUUID(),
        generation: randomUUID(),
        label: `Omnyo window ${window.webContents.id}`,
        ...(args.profileRenderer === undefined
          ? {}
          : { rendererProfiling: true }),
      };

      instances.set(descriptor.instanceId, {
        window,
        webContentsId: window.webContents.id,
        descriptor,
        threads: new Set(),
      });

      for (const listener of registryListeners) listener();
      changed();
      cookieSync?.noteBrowserActivity();
    },
    releaseWindow(webContentsId: number) {
      const instance = instanceForWindow(webContentsId);

      if (!instance) return;

      for (const lease of [...leases.values()])
        if (lease.instance === instance) revoke(lease);
      const snapshotPrefix = `${instance.descriptor.instanceId}:`;

      for (const key of [...snapshots.keys()]) {
        if (key.startsWith(snapshotPrefix)) snapshots.delete(key);
      }

      instances.delete(instance.descriptor.instanceId);

      for (const listener of registryListeners) listener();
    },
    listInstances(): DesktopBrowserInstance[] {
      return [...instances.values()].map((entry) => ({ ...entry.descriptor }));
    },
    setHostId(value: string | null) {
      hostId = value;
      snapshots.clear();

      if (value === null) {
        for (const lease of [...leases.values()]) revoke(lease);

        for (const instance of instances.values())
          instance.descriptor.generation = randomUUID();
      } else changed();
    },
    resetServer() {
      hostId = null;

      for (const lease of [...leases.values()]) revoke(lease);
      args.manager.destroyAll();

      for (const instance of instances.values()) {
        instance.threads.clear();
        instance.descriptor.generation = randomUUID();
      }

      snapshots.clear();
    },
    getTarget(webContentsId: number): OmnyoDesktopBrowserTarget | null {
      const instance = instanceForWindow(webContentsId);

      return instance && hostId !== null
        ? {
            hostId,
            instanceId: instance.descriptor.instanceId,
            generation: instance.descriptor.generation,
          }
        : null;
    },
    getControl(
      webContentsId: number,
      tabId: string,
    ): OmnyoDesktopBrowserControlState | null {
      const instance = instanceForWindow(webContentsId);

      const tab =
        instance &&
        args.manager
          .listTabs({ hostWebContentsId: webContentsId, threadId: null })
          .find((tab) => tab.tabId === tabId);

      return instance && tab
        ? {
            threadId: tab.threadId,
            tabId,
            control: controlFor(instance, tabId)?.metadata ?? null,
          }
        : null;
    },
    takeOver(webContentsId: number, tabId: string) {
      const instance = instanceForWindow(webContentsId);
      const lease = instance && controlFor(instance, tabId);

      if (lease) revoke(lease);
    },
    subscribe(listener: (event: DesktopBrowserChanged) => void) {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    subscribeInstances(listener: () => void) {
      registryListeners.add(listener);

      return () => {
        registryListeners.delete(listener);
      };
    },
    async execute(
      command: DesktopBrowserBrokerCommand,
    ): Promise<DesktopBrowserBrokerResult> {
      if (command.type === "desktop.browser.list_instances")
        return { instances: this.listInstances() };
      const instance = requireInstance(command);

      if (command.type === "desktop.browser.profile_renderer") {
        if (args.profileRenderer === undefined)
          throw new Error(
            "Desktop renderer profiling is unavailable on this client",
          );

        const result = await args.profileRenderer({
          webContentsId: instance.webContentsId,
          durationMs: command.durationMs,
        });

        if (
          requireInstance(command) !== instance ||
          instance.window.webContents.isDestroyed()
        )
          throw new Error("Desktop instance changed during renderer profiling");

        return result;
      }

      if (command.type === "desktop.browser.list_import_sources") {
        if (!args.browserImport)
          throw new Error("Browser cookie import is unavailable");

        return args.browserImport.listImportSources();
      }

      if (command.type === "desktop.browser.import_cookies") {
        if (!args.browserImport)
          throw new Error("Browser cookie import is unavailable");

        return args.browserImport.importCookies(
          {
            sourceId: command.sourceId,
            sourceProfileDirectory: command.sourceProfileDirectory,
          },
          args.manager.session(),
        );
      }

      if (command.type === "desktop.browser.cookie_sync_status")
        return remoteSyncStatus(await requireCookieSync().status());

      if (command.type === "desktop.browser.cookie_sync_configure")
        return remoteSyncStatus(
          await requireCookieSync().configure(command.source),
        );

      if (command.type === "desktop.browser.cookie_sync_run")
        return remoteSyncStatus(await requireCookieSync().run());

      const scope = {
        hostWebContentsId: instance.webContentsId,
        threadId: command.threadId,
      };

      switch (command.type) {
        case "desktop.browser.list_tabs":
          return {
            tabs: tabsFor(instance, command.threadId).map((tab) =>
              wireTab(instance, tab),
            ),
          };
        case "desktop.browser.create_tab": {
          const tab = args.manager.createTab({
            hostWindow: instance.window,
            ...command,
            viewport: { width: 1280, height: 720 },
          });

          if (command.presentation === "reveal")
            reveal(instance, command.threadId, tab.tabId);

          return { tab: wireTab(instance, tab) };
        }

        case "desktop.browser.reveal_tab":
          reveal(instance, command.threadId, command.tabId);

          return { ok: true };
        case "desktop.browser.close_tab": {
          const tab = requireTab(instance, command.threadId, command.tabId);
          args.manager.closeTab({
            ...scope,
            tabId: tab.tabId,
            generation: tab.generation,
          });

          return { ok: true };
        }

        case "desktop.browser.capture_tab": {
          const tab = requireTab(instance, command.threadId, command.tabId);

          const capture = await args.manager.captureTab({
            ...scope,
            tabId: tab.tabId,
            generation: tab.generation,
            maxWidth: 1920,
            maxHeight: 1080,
            quality: 80,
          });

          return {
            mimeType: "image/jpeg",
            base64: capture.data.toString("base64"),
            width: capture.width,
            height: capture.height,
          };
        }

        case "desktop.browser.acquire_control": {
          if (leases.size >= 100 || leases.has(command.leaseId))
            throw new Error("Browser lease limit or duplicate lease");

          if (
            command.expiresAt <= Date.now() ||
            command.expiresAt - Date.now() > 3_600_000
          )
            throw new Error("Browser lease must expire within one hour");
          const tabs = new Map<string, string>();

          for (const tabId of command.tabIds) {
            const tab = requireTab(instance, command.threadId, tabId);

            if (controlFor(instance, tabId))
              throw new Error("Browser tab already has a controller");
            tabs.set(tabId, tab.generation);
          }

          const metadata = {
            leaseId: command.leaseId,
            controllerLabel: command.controllerLabel,
            expiresAt: command.expiresAt,
          };

          const timer = setTimeout(() => {
            const lease = leases.get(command.leaseId);

            if (lease) revoke(lease);
          }, command.expiresAt - Date.now());

          timer.unref();

          for (const [tabId, generation] of tabs) {
            args.manager.setTabLeased(
              {
                hostWebContentsId: instance.webContentsId,
                threadId: command.threadId,
                tabId,
                generation,
              },
              true,
            );
          }

          leases.set(command.leaseId, {
            instance,
            threadId: command.threadId,
            metadata,
            tabs,
            timer,
            bridge: null,
            connection: null,
          });
          publish(instance, command.threadId);

          return { lease: metadata };
        }

        case "desktop.browser.open_connection":
        case "desktop.browser.release_control": {
          const lease = leases.get(command.leaseId);

          if (
            !lease ||
            lease.instance !== instance ||
            lease.threadId !== command.threadId
          )
            throw new Error("Browser lease is unavailable");

          if (command.type === "desktop.browser.release_control") {
            revoke(lease);

            return { ok: true };
          }

          if (
            command.tabIds.length !== lease.tabs.size ||
            command.tabIds.some((id) => !lease.tabs.has(id))
          )
            throw new Error("Connection tab set does not match the lease");

          return openConnection(lease);
        }
      }
    },
    dispose() {
      unsubscribeManager();
      cookieSync?.stop();
      unbindCookieSync();

      for (const lease of [...leases.values()]) revoke(lease);
      listeners.clear();
      registryListeners.clear();
      instances.clear();
    },
  };
}

export type DesktopBrowserBroker = ReturnType<
  typeof createDesktopBrowserBroker
>;
