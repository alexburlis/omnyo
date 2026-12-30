import {
  identifyPluginError,
  PLUGIN_READ_DEADLINE_MS,
} from "./plugin-request-error";
import {
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
  type RefObject,
} from "react";
import { useKeptThreadLifecycle } from "@/lib/kept-thread-lifecycle";
import { useThreadInitialLoad } from "@/components/thread/ThreadInitialLoad";
import {
  dropHostDuplicatePluginRules,
  normalizePluginStylesheet,
} from "./plugin-css-selectors";

import { requestBrowserIdle } from "./plugin-frontend-boot-schedule";
import {
  isForegroundThreadOpenBusy,
  whenForegroundThreadIdle,
} from "./foreground-thread-priority";

const CSS_MARKER = "data-omnyo-plugin-css";

const CSS_PRELOAD_MARKER = "data-omnyo-plugin-css-preload";

const CSS_RELEASE_GRACE_MS = 1_500;

interface PluginCssRecord {
  consumers: number;
  warmConsumers: number;
  cleanupEpoch: number;
  cleanupTimer: ReturnType<typeof setTimeout> | null;
  failure: Error | null;
  loadedUrl: string | null;
  pendingStylesheet: HTMLLinkElement | null;
  preload: HTMLLinkElement | null;
  stylesheet: HTMLLinkElement | null;
  url: string | null;
}

const recordsByPluginId = new Map<string, PluginCssRecord>();

const settledUrls = new Set<string>();

const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

function settle(url: string): void {
  settledUrls.add(url);
  notify();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

function recordFor(pluginId: string): PluginCssRecord {
  const existing = recordsByPluginId.get(pluginId);

  if (existing !== undefined) return existing;

  const created: PluginCssRecord = {
    consumers: 0,
    warmConsumers: 0,
    cleanupEpoch: 0,
    cleanupTimer: null,
    failure: null,
    loadedUrl: null,
    pendingStylesheet: null,
    preload: null,
    stylesheet: null,
    url: null,
  };

  recordsByPluginId.set(pluginId, created);

  return created;
}

function linkUrl(link: HTMLLinkElement | null): string | null {
  return link?.getAttribute("href") ?? null;
}

const deadlines = new WeakMap<HTMLLinkElement, ReturnType<typeof setTimeout>>();

function clearLinkDeadline(link: HTMLLinkElement) {
  clearTimeout(deadlines.get(link));
  deadlines.delete(link);
}

function removeLink(link: HTMLLinkElement | null): void {
  if (link) clearLinkDeadline(link);
  link?.remove();
}

function warnLoadFailure(pluginId: string, url: string): void {
  console.warn(`Omnyo plugin "${pluginId}": failed to load stylesheet ${url}`);
}

function startPreload(
  pluginId: string,
  record: PluginCssRecord,
  url: string,
): void {
  if (record.loadedUrl === url || linkUrl(record.preload) === url) return;
  removeLink(record.preload);
  const link = document.createElement("link");
  link.rel = "preload";
  link.as = "style";
  link.fetchPriority = "low";
  link.href = url;
  link.setAttribute(CSS_PRELOAD_MARKER, pluginId);
  record.preload = link;
  link.onload = () => {
    link.remove();

    if (record.preload === link) record.preload = null;

    if (record.url !== url) return;
    record.loadedUrl = url;

    if (record.consumers > 0) activateStylesheet(pluginId, record, url);
    notify();
  };

  link.onerror = () => {
    link.remove();

    if (record.preload === link) record.preload = null;

    if (record.url !== url) return;
    warnLoadFailure(pluginId, url);
    settle(url);
  };

  document.head.appendChild(link);
}

function hostStylesheets(): CSSStyleSheet[] {
  return [...document.styleSheets].filter(
    (sheet) =>
      !(sheet.ownerNode instanceof Element) ||
      !sheet.ownerNode.hasAttribute(CSS_MARKER),
  );
}

const optimizedSheets = new WeakSet<CSSStyleSheet>();

function optimizePluginCssAfterPaint(
  pluginId: string,
  record: PluginCssRecord,
  link: HTMLLinkElement,
  sheet: CSSStyleSheet,
): void {
  if (sheet.cssRules.length === 0 || optimizedSheets.has(sheet)) return;

  const optimize = () => {
    if (
      record.stylesheet !== link ||
      !link.isConnected ||
      optimizedSheets.has(sheet)
    )
      return;

    if (isForegroundThreadOpenBusy()) {
      void whenForegroundThreadIdle().then(afterPaint);

      return;
    }

    normalizePluginStylesheet(sheet, pluginId);

    if (isForegroundThreadOpenBusy()) {
      void whenForegroundThreadIdle().then(afterPaint);

      return;
    }

    dropHostDuplicatePluginRules(sheet, pluginId, hostStylesheets());
    optimizedSheets.add(sheet);
  };

  const afterPaint = () => {
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => requestBrowserIdle(optimize));
    });
  };

  afterPaint();
}

function activateStylesheet(
  pluginId: string,
  record: PluginCssRecord,
  url: string,
  retry = true,
  media: "all" | "not all" = "all",
): void {
  if (record.failure) return;

  if (record.pendingStylesheet && linkUrl(record.pendingStylesheet) === url) {
    if (media === "all" && record.pendingStylesheet.media === "not all") {
      record.pendingStylesheet.media = "all";
    }

    return;
  }

  if (record.stylesheet && linkUrl(record.stylesheet) === url) {
    if (media === "all") {
      record.stylesheet.media = "all";
    }

    record.loadedUrl = url;
    removeLink(record.preload);
    record.preload = null;

    return;
  }

  removeLink(record.preload);
  record.preload = null;
  removeLink(record.pendingStylesheet);

  const previous = record.stylesheet;
  const link = document.createElement("link");
  link.rel = "stylesheet";

  if (media !== "all") {
    link.media = media;
  }

  link.href = url;
  link.setAttribute(CSS_MARKER, pluginId);
  record.pendingStylesheet = link;

  const finish = (loaded: boolean, expired = false) => {
    clearLinkDeadline(link);

    if (record.pendingStylesheet !== link) return;

    if (record.url !== url) {
      record.pendingStylesheet = null;
      link.remove();

      return;
    }

    const sheet = loaded ? link.sheet : null;

    if (sheet === null) {
      record.pendingStylesheet = null;
      link.remove();
      warnLoadFailure(pluginId, url);

      if (!expired && retry && record.consumers > 0) {
        activateStylesheet(pluginId, record, url, false, media);

        return;
      }

      record.failure = identifyPluginError(
        pluginId,
        "stylesheet",
        expired
          ? Object.assign(
              new Error(
                "The stylesheet did not finish loading within 5 seconds",
              ),
              { code: "timeout" },
            )
          : new Error("The browser could not load the plugin stylesheet"),
        "stylesheet",
      );
      settle(url);

      return;
    }

    const activeMedia = record.consumers > 0 ? "all" : "not all";

    if (link.media !== activeMedia) link.media = activeMedia;

    previous?.remove();
    record.stylesheet = link;
    record.pendingStylesheet = null;
    record.loadedUrl = url;
    settle(url);
    optimizePluginCssAfterPaint(pluginId, record, link, sheet);
  };

  deadlines.set(
    link,
    setTimeout(() => finish(false, true), PLUGIN_READ_DEADLINE_MS),
  );
  link.onload = () => finish(true);
  link.onerror = () => finish(false);

  document.head.appendChild(link);
}

function deactivateStylesheet(record: PluginCssRecord): void {
  removeLink(record.pendingStylesheet);
  removeLink(record.stylesheet);
  record.pendingStylesheet = null;
  record.stylesheet = null;
}

function cancelDeferredDeactivate(record: PluginCssRecord): void {
  record.cleanupEpoch += 1;

  if (record.cleanupTimer !== null) {
    clearTimeout(record.cleanupTimer);
    record.cleanupTimer = null;
  }
}

function deactivateAfterFinalRelease(
  pluginId: string,
  record: PluginCssRecord,
): void {
  cancelDeferredDeactivate(record);
  const cleanupEpoch = record.cleanupEpoch;
  record.cleanupTimer = setTimeout(() => {
    record.cleanupTimer = null;

    if (record.cleanupEpoch !== cleanupEpoch || record.consumers > 0) return;

    if (record.stylesheet && linkUrl(record.stylesheet) === record.url) {
      record.stylesheet.media = "not all";

      return;
    }

    deactivateStylesheet(record);

    if (record.url === null) {
      recordsByPluginId.delete(pluginId);

      return;
    }

    startPreload(pluginId, record, record.url);
  }, CSS_RELEASE_GRACE_MS);
}

export function applyPluginCss(pluginId: string, url: string | null): void {
  const record = recordFor(pluginId);

  if (url === null) {
    cancelDeferredDeactivate(record);
    record.url = null;
    record.failure = null;
    record.loadedUrl = null;
    removeLink(record.preload);
    record.preload = null;
    deactivateStylesheet(record);

    if (record.consumers === 0 && record.warmConsumers === 0)
      recordsByPluginId.delete(pluginId);
    notify();

    return;
  }

  if (record.url === url) {
    if (record.consumers > 0) activateStylesheet(pluginId, record, url);
    else if (record.warmConsumers > 0) warmPluginCss(pluginId);
    else startPreload(pluginId, record, url);

    return;
  }

  cancelDeferredDeactivate(record);
  record.url = url;
  record.failure = null;
  record.loadedUrl = linkUrl(record.stylesheet) === url ? url : null;
  removeLink(record.preload);
  record.preload = null;

  if (record.consumers > 0) {
    activateStylesheet(pluginId, record, url);
  } else if (record.warmConsumers > 0) {
    deactivateStylesheet(record);
    activateStylesheet(pluginId, record, url, true, "not all");
  } else {
    deactivateStylesheet(record);
    startPreload(pluginId, record, url);
  }

  notify();
}

export function retainPluginCss(pluginId: string): () => void {
  const record = recordFor(pluginId);
  cancelDeferredDeactivate(record);
  record.consumers += 1;

  if (record.url !== null) activateStylesheet(pluginId, record, record.url);
  let released = false;

  return () => {
    if (released) return;
    released = true;
    record.consumers = Math.max(0, record.consumers - 1);

    if (record.consumers === 0) {
      deactivateAfterFinalRelease(pluginId, record);
    }
  };
}

const bodyPluginSubscribers = new Set<() => void>();

let bodyPluginObserver: MutationObserver | null = null;

function subscribeBodyPluginRoots(listener: () => void): () => void {
  bodyPluginSubscribers.add(listener);

  if (
    bodyPluginObserver === null &&
    typeof MutationObserver !== "undefined" &&
    typeof document !== "undefined" &&
    document.body
  ) {
    bodyPluginObserver = new MutationObserver(() => {
      for (const subscriber of bodyPluginSubscribers) subscriber();
    });
    bodyPluginObserver.observe(document.body, { childList: true });
  }

  return () => {
    bodyPluginSubscribers.delete(listener);

    if (bodyPluginSubscribers.size === 0 && bodyPluginObserver !== null) {
      bodyPluginObserver.disconnect();
      bodyPluginObserver = null;
    }
  };
}

function hasPluginBodyPortal(
  pluginId: string,
  excludeRoot: HTMLElement | null,
): boolean {
  if (typeof document === "undefined" || !document.body) return false;

  for (const child of document.body.children) {
    if (child.id === "root") continue;

    if (
      child !== excludeRoot &&
      child.getAttribute("data-omnyo-plugin") === pluginId
    ) {
      return true;
    }

    for (const node of child.querySelectorAll("[data-omnyo-plugin]")) {
      if (
        node !== excludeRoot &&
        node.getAttribute("data-omnyo-plugin") === pluginId
      ) {
        return true;
      }
    }
  }

  return false;
}

function retainWarmPluginCss(pluginId: string): () => void {
  const record = recordFor(pluginId);
  record.warmConsumers += 1;

  if (record.url !== null && record.consumers === 0) {
    warmPluginCss(pluginId);
  }

  let released = false;

  return () => {
    if (released) return;
    released = true;
    record.warmConsumers = Math.max(0, record.warmConsumers - 1);

    if (
      record.consumers === 0 &&
      record.warmConsumers === 0 &&
      record.url === null
    ) {
      recordsByPluginId.delete(pluginId);
    }
  };
}

export interface UsePluginCssOptions {
  deferUntilContent?: boolean;
  rootRef?: RefObject<HTMLDivElement | null>;
}

export function usePluginCss(
  pluginId: string | null,
  options?: UsePluginCssOptions,
): void {
  const deferUntilContent = options?.deferUntilContent === true;
  const rootRef = options?.rootRef;
  const initialLoad = useThreadInitialLoad();
  const keptLifecycle = useKeptThreadLifecycle();

  const retainedRef = useRef<{
    pluginId: string;
    release: () => void;
    unregister: () => void;
  } | null>(null);

  useLayoutEffect(() => {
    if (deferUntilContent) {
      if (retainedRef.current !== null) {
        const previous = retainedRef.current;
        retainedRef.current = null;
        previous.unregister();
        previous.release();
      }

      if (pluginId === null) return undefined;

      const releaseWarm = retainWarmPluginCss(pluginId);
      let releaseActive: (() => void) | null = null;

      const sync = () => {
        const root = rootRef?.current ?? null;

        const hasContent =
          (root !== null && root.childNodes.length > 0) ||
          hasPluginBodyPortal(pluginId, root);

        if (hasContent && releaseActive === null) {
          releaseActive = retainPluginCss(pluginId);
        } else if (!hasContent && releaseActive !== null) {
          const release = releaseActive;
          releaseActive = null;
          release();
        }
      };

      sync();

      const unsubscribeBody = subscribeBodyPluginRoots(sync);
      const root = rootRef?.current ?? null;
      let rootObserver: MutationObserver | null = null;

      if (root !== null && typeof MutationObserver !== "undefined") {
        rootObserver = new MutationObserver(sync);
        rootObserver.observe(root, { childList: true });
      }

      return () => {
        rootObserver?.disconnect();
        unsubscribeBody();

        if (releaseActive !== null) {
          const release = releaseActive;
          releaseActive = null;
          release();
        }

        releaseWarm();
      };
    }

    if (keptLifecycle !== null) {
      if (retainedRef.current?.pluginId === pluginId) {
        return undefined;
      }

      if (retainedRef.current !== null) {
        const previous = retainedRef.current;
        retainedRef.current = null;
        previous.unregister();
        previous.release();
      }

      if (pluginId !== null) {
        const release = retainPluginCss(pluginId);

        const unregister = keptLifecycle.registerCleanup(() => {
          if (retainedRef.current?.release === release) {
            retainedRef.current = null;
          }

          release();
        });

        retainedRef.current = { pluginId, release, unregister };
      }

      return undefined;
    }

    if (retainedRef.current !== null) {
      const previous = retainedRef.current;
      retainedRef.current = null;
      previous.unregister();
      previous.release();
    }

    return pluginId === null ? undefined : retainPluginCss(pluginId);
  }, [deferUntilContent, keptLifecycle, pluginId, rootRef]);
  useLayoutEffect(() => {
    if (pluginId === null || initialLoad === null) return;
    const link = recordsByPluginId.get(pluginId)?.pendingStylesheet;

    if (!link) return;
    const finish = initialLoad.begin();
    link.addEventListener("load", finish);
    link.addEventListener("error", finish);

    return () => {
      link.removeEventListener("load", finish);
      link.removeEventListener("error", finish);
      finish();
    };
  }, [initialLoad, pluginId]);
}

function pluginCssStatus(
  pluginId: string | null,
): "ready" | "loading" | "failed" {
  const record =
    pluginId === null ? undefined : recordsByPluginId.get(pluginId);

  if (record?.url == null) return "ready";

  if (record.failure) return "failed";

  return record.stylesheet === null ? "loading" : "ready";
}

export function getPluginCssFailure(pluginId: string): Error | null {
  return recordsByPluginId.get(pluginId)?.failure ?? null;
}

export function isPluginCssLoading(pluginId: string | null): boolean {
  return pluginCssStatus(pluginId) === "loading";
}

export function warmPluginCss(pluginId: string): void {
  const record = recordsByPluginId.get(pluginId);

  if (
    record?.url == null ||
    record.failure ||
    record.consumers > 0 ||
    record.stylesheet !== null ||
    linkUrl(record.pendingStylesheet) === record.url
  ) {
    return;
  }

  activateStylesheet(pluginId, record, record.url, true, "not all");
}

export function retryPluginCss(pluginId: string): void {
  const record = recordsByPluginId.get(pluginId);

  if (record?.url == null || !record.failure) return;
  removeLink(record.stylesheet);
  record.stylesheet = null;
  record.failure = null;
  activateStylesheet(pluginId, record, record.url);
  notify();
}

function isAllPluginCssSettled(): boolean {
  return [...recordsByPluginId.values()].every(
    ({ loadedUrl, url }) =>
      url === null || loadedUrl === url || settledUrls.has(url),
  );
}

export function usePluginCssStatus(pluginId: string | null) {
  return useSyncExternalStore(subscribe, () => pluginCssStatus(pluginId));
}

export function useAllPluginCssSettled(): boolean {
  return useSyncExternalStore(subscribe, isAllPluginCssSettled);
}

export function resetPluginCssForTest(): void {
  bodyPluginSubscribers.clear();

  if (bodyPluginObserver !== null) {
    bodyPluginObserver.disconnect();
    bodyPluginObserver = null;
  }

  for (const record of recordsByPluginId.values()) {
    cancelDeferredDeactivate(record);
    removeLink(record.preload);
    deactivateStylesheet(record);
  }

  recordsByPluginId.clear();
  settledUrls.clear();

  for (const link of document.head.querySelectorAll(
    `link[${CSS_MARKER}], link[${CSS_PRELOAD_MARKER}]`,
  )) {
    link.remove();
  }
}
