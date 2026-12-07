import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { useAtomValue, useStore } from "jotai";
import { useLocation } from "react-router-dom";
import { useActivatedRouteNavigate } from "@/components/ui/app-route-anchor";
import { registerAppRouteTabResolver } from "@/lib/app-route-history";
import {
  pendingWindowTabActivationAtom,
  windowTabCountAtom,
  windowTabsAtom,
} from "./atoms";
import {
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
  const activate = useActivatedRouteNavigate();

  const showActiveTab = useCallback(
    (previous: WindowTabsState, next: WindowTabsState) => {
      store.set(windowTabsAtom, next);

      if (next.activeTabId === previous.activeTabId) return;

      const active = findActiveTab(next);

      if (active !== null) activate(active.url);
    },
    [activate, store],
  );

  const select = useCallback(
    (id: string) => {
      const state = store.get(windowTabsAtom);
      const tab = state?.tabs.find((candidate) => candidate.id === id);

      if (state === null || tab === undefined) return false;

      if (state.activeTabId === id) return true;

      store.set(pendingWindowTabActivationAtom, id);
      activate(tab.url);

      return true;
    },
    [activate, store],
  );

  const openNew = useCallback(() => {
    const state = store.get(windowTabsAtom);
    const active = state === null ? null : findActiveTab(state);

    if (
      active === null ||
      !openWindowTabInStore(store, active.url, active.title)
    ) {
      return false;
    }

    activate(active.url);

    return true;
  }, [activate, store]);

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

      store.set(pendingWindowTabActivationAtom, next.activeTabId);
      store.set(windowTabsAtom, next);
      const active = findActiveTab(next);

      if (active !== null) activate(active.url);

      return true;
    },
    [activate, store],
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
