import { useEffect } from "react";
import type { PreviewBinding, PreviewStatus } from "@omnyo/server-contract";
import {
  createBrowserFixedPanelTab,
  type BrowserFixedPanelTab,
  type FixedPanelTab,
} from "@/lib/fixed-panel-tabs-state";
import { getDesktopBrowserApi } from "@/lib/omnyo-desktop";
import { useOpenLinksInAppBrowserPreference } from "@/lib/in-app-browser-link-preference";
import { parseManagedPreviewHref } from "@/lib/managed-preview-url";

// INVARIANT: Only one speculative view per renderer. An ordinary panel attach with the same id adopts the in-flight WebContents.
interface PendingPreview {
  tab: BrowserFixedPanelTab;
  threadId: string;
  runId: string;
  owners: number;
  dispose: (adopted?: boolean) => void;
}

let pending: PendingPreview | null = null;

const attempted = new Set<string>();

let adopted: { id: string; threadId: string; url: string } | null = null;

function retainPreview(binding: PreviewBinding, runId: string) {
  const desktop = getDesktopBrowserApi();

  if (!desktop || document.visibilityState !== "visible") return;
  const url = new URL(binding.remoteUrl, window.location.href).href;
  const { threadId, environmentId } = binding;
  const parsed = parseManagedPreviewHref(url, window.location.origin);

  if (!parsed || parsed.previewId !== binding.id) return;
  const key = JSON.stringify([threadId, environmentId, runId, binding.id]);

  if (
    pending &&
    pending.tab.url === url &&
    pending.threadId === threadId &&
    pending.tab.environmentId === environmentId &&
    pending.runId === runId
  ) {
    const current = pending;
    current.owners++;

    return () => {
      if (--current.owners === 0) current.dispose();
    };
  }

  if (attempted.has(key)) return;
  pending?.dispose();
  const tab = createBrowserFixedPanelTab({ environmentId, url });
  let attached = false;
  let unsubscribe: (() => void) | undefined;

  function cancel() {
    current.dispose();
  }

  const current: PendingPreview = {
    tab,
    runId,
    threadId,
    owners: 1,
    dispose(adopted = false) {
      if (pending !== current) return;
      pending = null;
      clearTimeout(start);
      clearTimeout(expire);
      document.removeEventListener("visibilitychange", cancel);
      window.removeEventListener("pagehide", cancel);
      unsubscribe?.();

      if (attached && !adopted) desktop?.detach(tab.id);
    },
  };

  pending = current;
  document.addEventListener("visibilitychange", cancel);
  window.addEventListener("pagehide", cancel);
  const expire = setTimeout(cancel, 55_000);

  const start = setTimeout(() => {
    if (pending !== current) return;
    attempted.add(key);

    if (attempted.size > 64) {
      const oldest = attempted.values().next();

      if (!oldest.done) attempted.delete(oldest.value);
    }

    unsubscribe = desktop.onState((state) => {
      if (state.tabId !== tab.id) return;

      if (
        state.errorText ||
        (state.url &&
          state.url !== "about:blank" &&
          parseManagedPreviewHref(state.url, window.location.origin)
            ?.previewId !== binding.id)
      )
        cancel();
    });
    attached = true;
    desktop.attach({
      tabId: tab.id,
      threadId,
      url,
      visible: false,
      bounds: {
        x: 0,
        y: 0,
        width: Math.max(1, Math.floor(window.innerWidth / 2)),
        height: Math.max(1, window.innerHeight),
      },
    });
  }, 200);

  return () => {
    if (--current.owners === 0) cancel();
  };
}

export function useWarmManagedPreview(
  binding: PreviewBinding | undefined,
  status: PreviewStatus | null,
  threadId: string,
  href: string | undefined,
  visible: boolean,
) {
  const [inApp] = useOpenLinksInAppBrowserPreference();
  const runId = status?.state === "online" ? status.runId : null;
  useEffect(() => {
    // SAFETY: Only navigate to the exact registered preview for this thread.
    if (
      !inApp ||
      !visible ||
      !binding ||
      binding.threadId !== threadId ||
      !runId ||
      href !== binding.remoteUrl
    )
      return;

    return retainPreview(binding, runId);
  }, [inApp, visible, binding, threadId, runId, href]);
}

export function takeWarmManagedPreview(
  threadId: string | null,
  environmentId: string | null | undefined,
  url: string,
  tabs: readonly FixedPanelTab[] = [],
) {
  // INVARIANT: A playground can replace its query string during boot. Only reuse the adopted tab on the same managed path.
  if (adopted && adopted.threadId === threadId && adopted.url === url) {
    const current = tabs.find((tab) => tab.id === adopted?.id);

    if (
      current?.kind === "browser" &&
      current.environmentId === environmentId
    ) {
      const initial = parseManagedPreviewHref(url, window.location.origin);

      const latest = parseManagedPreviewHref(
        current.url,
        window.location.origin,
      );

      if (
        initial &&
        latest &&
        initial.previewId === latest.previewId &&
        initial.pathname === latest.pathname
      )
        return current;
    }
  }

  if (
    !pending ||
    pending.threadId !== threadId ||
    pending.tab.environmentId !== environmentId ||
    pending.tab.url !== url
  )
    return null;
  const { tab } = pending;
  adopted = { id: tab.id, threadId: pending.threadId, url };
  pending.dispose(true);

  return tab;
}
