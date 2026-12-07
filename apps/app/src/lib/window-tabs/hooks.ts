import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { useAtomValue, useStore } from "jotai";
import { useLocation } from "react-router-dom";
import { stripRoutePathSuffix } from "@omnyo/client-core/route-paths";
import { useSidebarScope } from "@/components/sidebar/sidebarScope";
import { useImmediateRouteNavigate } from "@/components/ui/app-route-anchor";
import {
  registerAppRouteTabResolver,
  setCurrentAppRouteHistoryTabId,
} from "@/lib/app-route-history";
import { getRootComposeRoutePath } from "@/lib/route-paths";
import { useSetRootComposeProjectId } from "@/lib/root-compose-selection";
import { useChatOpenHaptic } from "@/lib/visible-chat-haptics";
import { paneContentForPathname } from "@/views/thread-detail/splitThreadNavigation";
import {
  pendingWindowTabActivationAtom,
  windowTabCountAtom,
  windowTabsAtom,
} from "./atoms";
import {
  activateTab,
  adjacentTabId,
  closeOtherTabs,
  closeTab,
  closeTabsToRight,
  duplicateTab,
  findActiveTab,
  setActiveTabLocation,
} from "./ops";
import { applyLocationToWindowTabs, openWindowTabInStore } from "./sync";
import type { WindowTabDirection, WindowTabsState } from "./types";

const NEW_CHAT_TAB_TITLE = "New chat";

interface LatestPlaceTitle {
  url: string;
  title: string;
}

export interface WindowTabActions {
  select: (id: string) => boolean;
  openNew: () => boolean;
  duplicate: (id: string) => boolean;
  close: (id: string) => boolean;
  closeActive: () => boolean;
  closeOthers: (id: string) => boolean;
  closeToRight: (id: string) => boolean;
  cycle: (direction: WindowTabDirection) => boolean;
}

export function useWindowTabsState(): WindowTabsState | null {
  return useAtomValue(windowTabsAtom);
}

export function useWindowTabCount(): number {
  return useAtomValue(windowTabCountAtom);
}

export function useWindowTabsRouteSync(activeTitle: string): void {
  const store = useStore();
  const location = useLocation();
  const currentUrl = `${location.pathname}${location.search}${location.hash}`;
  const latestTitleRef = useRef<LatestPlaceTitle | null>(null);

  useLayoutEffect(() => {
    latestTitleRef.current = { url: currentUrl, title: activeTitle };
  }, [activeTitle, currentUrl]);

  useLayoutEffect(
    () =>
      registerAppRouteTabResolver((resolution) => {
        const latestTitle = latestTitleRef.current;
        const pendingTabId = store.get(pendingWindowTabActivationAtom);

        if (pendingTabId !== null) {
          store.set(pendingWindowTabActivationAtom, null);
        }

        const current = store.get(windowTabsAtom);

        const next = applyLocationToWindowTabs(current, {
          ...resolution,
          pendingTabId,
          title: latestTitle?.url === resolution.url ? latestTitle.title : "",
        });

        if (next !== current) store.set(windowTabsAtom, next);

        return next.activeTabId;
      }),
    [store],
  );

  useEffect(() => {
    const state = store.get(windowTabsAtom);

    if (state === null || activeTitle.length === 0) return;

    if (findActiveTab(state)?.url !== currentUrl) return;

    const next = setActiveTabLocation(state, currentUrl, activeTitle);

    if (next !== state) store.set(windowTabsAtom, next);
  }, [activeTitle, currentUrl, store]);
}

export function useWindowTabActions(): WindowTabActions {
  const store = useStore();
  const location = useLocation();
  const currentUrl = `${location.pathname}${location.search}${location.hash}`;
  const currentUrlRef = useRef(currentUrl);
  useLayoutEffect(() => {
    currentUrlRef.current = currentUrl;
  }, [currentUrl]);
  const navigateImmediately = useImmediateRouteNavigate();
  const playChatOpenHaptic = useChatOpenHaptic();
  const sidebarScope = useSidebarScope();
  const setRootComposeProjectId = useSetRootComposeProjectId();

  const syncActiveTabRoute = useCallback(
    (tabId: string, url: string, options?: { focusPrompt?: boolean }) => {
      const isSameCommittedUrl =
        url === currentUrlRef.current &&
        store.get(pendingWindowTabActivationAtom) === null;

      if (isSameCommittedUrl) {
        store.set(pendingWindowTabActivationAtom, null);
        setCurrentAppRouteHistoryTabId(tabId);

        return;
      }

      const target = paneContentForPathname(stripRoutePathSuffix(url));

      if (target?.kind === "thread") playChatOpenHaptic(target.threadId);

      store.set(pendingWindowTabActivationAtom, tabId);
      navigateImmediately(
        url,
        options?.focusPrompt ? { state: { focusPrompt: true } } : undefined,
      );
    },
    [navigateImmediately, playChatOpenHaptic, store],
  );

  const showActiveTab = useCallback(
    (previous: WindowTabsState, next: WindowTabsState) => {
      store.set(windowTabsAtom, next);

      if (next.activeTabId === previous.activeTabId) return;

      const active = findActiveTab(next);

      if (active !== null) syncActiveTabRoute(active.id, active.url);
    },
    [store, syncActiveTabRoute],
  );

  const select = useCallback(
    (id: string) => {
      const state = store.get(windowTabsAtom);
      const tab = state?.tabs.find((candidate) => candidate.id === id);

      if (state === null || tab === undefined) return false;

      if (state.activeTabId === id) return true;

      const next = activateTab(state, id);

      store.set(windowTabsAtom, next);
      syncActiveTabRoute(id, tab.url);

      return true;
    },
    [store, syncActiveTabRoute],
  );

  const openNew = useCallback(() => {
    const state = store.get(windowTabsAtom);
    const active = state === null ? null : findActiveTab(state);

    if (active === null) return false;

    const activeContent = paneContentForPathname(
      stripRoutePathSuffix(active.url),
    );

    const newChatProjectId =
      sidebarScope.kind === "project"
        ? sidebarScope.projectId
        : activeContent?.kind === "thread"
          ? activeContent.projectId
          : undefined;

    if (newChatProjectId !== undefined) {
      setRootComposeProjectId(newChatProjectId);
    }

    const newChatUrl = getRootComposeRoutePath();

    const createdTabId = openWindowTabInStore(
      store,
      newChatUrl,
      NEW_CHAT_TAB_TITLE,
    );

    if (createdTabId === null) return false;

    syncActiveTabRoute(createdTabId, newChatUrl, { focusPrompt: true });

    return true;
  }, [setRootComposeProjectId, sidebarScope, store, syncActiveTabRoute]);

  const close = useCallback(
    (id: string) => {
      const state = store.get(windowTabsAtom);

      if (state === null) return false;

      const next = closeTab(state, id);

      if (next === state) return false;

      showActiveTab(state, next);

      return true;
    },
    [showActiveTab, store],
  );

  const closeActive = useCallback(() => {
    const state = store.get(windowTabsAtom);

    return state !== null && close(state.activeTabId);
  }, [close, store]);

  const closeOthers = useCallback(
    (id: string) => {
      const state = store.get(windowTabsAtom);

      if (state === null) return false;

      const next = closeOtherTabs(state, id);

      if (next === state) return false;

      showActiveTab(state, next);

      return true;
    },
    [showActiveTab, store],
  );

  const closeToRight = useCallback(
    (id: string) => {
      const state = store.get(windowTabsAtom);

      if (state === null) return false;

      const next = closeTabsToRight(state, id);

      if (next === state) return false;

      showActiveTab(state, next);

      return true;
    },
    [showActiveTab, store],
  );

  const duplicate = useCallback(
    (id: string) => {
      const state = store.get(windowTabsAtom);

      if (state === null) return false;

      const next = duplicateTab(state, id);

      if (next === state) return false;

      store.set(windowTabsAtom, next);
      const active = findActiveTab(next);

      if (active !== null) syncActiveTabRoute(active.id, active.url);

      return true;
    },
    [store, syncActiveTabRoute],
  );

  const cycle = useCallback(
    (direction: WindowTabDirection) => {
      const state = store.get(windowTabsAtom);
      const id = state === null ? null : adjacentTabId(state, direction);

      return id !== null && select(id);
    },
    [select, store],
  );

  return useMemo(
    () => ({
      select,
      openNew,
      duplicate,
      close,
      closeActive,
      closeOthers,
      closeToRight,
      cycle,
    }),
    [
      close,
      closeActive,
      closeOthers,
      closeToRight,
      cycle,
      duplicate,
      openNew,
      select,
    ],
  );
}
