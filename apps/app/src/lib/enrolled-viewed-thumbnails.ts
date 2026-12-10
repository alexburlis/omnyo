import type { TimelineRow } from "@omnyo/server-contract";
import type { QueryClient } from "@tanstack/react-query";
import {
  getThreadOpenReadAuthority,
  subscribeThreadOpenReadAuthority,
} from "@/hooks/cache-owners/thread-open-read-authority";
import { readThreadThumbnail } from "./enrolled-thumbnail-store";

export function observeViewedThreadThumbnails(
  root: HTMLElement,
  args: {
    threadId: string;
    projectId: string;
    queryClient: QueryClient;
    getRow: (id: string) => TimelineRow | undefined;
  },
): () => void {
  const currentAuthority = () => {
    const value = getThreadOpenReadAuthority(args.threadId);

    return value?.projectIds.has(args.projectId) ? value : null;
  };

  let controller = new AbortController();
  let authorityKey: string | undefined;
  let attempted = new WeakMap<HTMLImageElement, string>();
  let active = 0;
  let stopped = false;
  let observer: IntersectionObserver | null = null;
  let mutations: MutationObserver | null = null;
  const images = new Set<HTMLImageElement>();
  const visible = new Set<HTMLImageElement>();
  const selector = "img[data-enrolled-thumbnail-src]";

  const inViewport = (image: HTMLImageElement) => {
    const bounds = image.getBoundingClientRect();

    if (
      bounds.width <= 0 ||
      bounds.height <= 0 ||
      bounds.bottom <= 0 ||
      bounds.top >= innerHeight ||
      bounds.right <= 0 ||
      bounds.left >= innerWidth
    )
      return false;

    if (observer) return visible.has(image);

    for (
      let parent = image.parentElement;
      parent;
      parent = parent.parentElement
    ) {
      const style = getComputedStyle(parent);

      if (
        !/(auto|scroll|hidden|clip)/u.test(
          style.overflow + style.overflowX + style.overflowY,
        )
      )
        continue;
      const clip = parent.getBoundingClientRect();

      if (
        clip.width > 0 &&
        clip.height > 0 &&
        (bounds.bottom <= clip.top ||
          bounds.top >= clip.bottom ||
          bounds.right <= clip.left ||
          bounds.left >= clip.right)
      )
        return false;
    }

    return true;
  };

  const drain = () => {
    for (const image of visible) capture(image);
  };

  const capture = (image: HTMLImageElement) => {
    const authority = currentAuthority();

    if (
      stopped ||
      document.visibilityState === "hidden" ||
      active >= 2 ||
      !authority ||
      !new RegExp(`/threads/${encodeURIComponent(args.threadId)}/?$`).test(
        location.pathname,
      ) ||
      !image.isConnected ||
      !root.contains(image) ||
      !image.complete ||
      image.naturalWidth === 0 ||
      !inViewport(image)
    )
      return;
    const src = image.dataset.enrolledThumbnailSrc;

    const rowId = image.closest<HTMLElement>("[data-timeline-row-id]")?.dataset
      .timelineRowId;

    const row = rowId ? args.getRow(rowId) : undefined;

    if (
      !src ||
      !row ||
      row.kind !== "conversation" ||
      row.threadId !== args.threadId
    )
      return;
    const current = image.currentSrc || image.src;
    const url = new URL(current, location.origin);

    const currentSrc =
      readThreadThumbnail(args.threadId, src) === current
        ? src
        : url.origin === location.origin
          ? url.pathname + url.search
          : null;

    if (!currentSrc) return;
    const signature = JSON.stringify([authority.key, src, currentSrc, row.id]);

    if (attempted.get(image) === signature) return;
    attempted.set(image, signature);
    active++;
    const signal = controller.signal;
    void Promise.all([
      import("./enrolled-chat-thumbnails"),
      import("@/hooks/cache-owners/thread-open-snapshots"),
    ])
      .then(async ([media, snapshots]) => {
        if (signal.aborted || currentAuthority()?.key !== authority.key) return;
        await media.synchronizeViewedThreadThumbnail({
          threadId: args.threadId,
          projectId: args.projectId,
          scope: authority.enrollment,
          signal,
          src,
          currentSrc,
          rowId: row.id,
        });

        if (
          !signal.aborted &&
          currentAuthority()?.key === authority.key &&
          readThreadThumbnail(args.threadId, src)
        )
          await snapshots.persistViewedThreadThumbnail(
            args.queryClient,
            args.threadId,
            row,
          );
      })
      .catch(() => {
        if (!signal.aborted)
          console.warn("[Omnyo] A viewed chat image could not be saved.");
      })
      .finally(() => {
        active--;

        if (!stopped) drain();
      });
  };

  const register = (image: HTMLImageElement) => {
    if (images.has(image)) return;
    images.add(image);

    if (observer) observer.observe(image);
    else {
      visible.add(image);
      capture(image);
    }
  };

  const visitImages = (
    node: Node,
    callback: (image: HTMLImageElement) => void,
  ) => {
    if (!(node instanceof Element)) return;

    if (node instanceof HTMLImageElement && node.matches(selector))
      callback(node);

    for (const image of node.querySelectorAll<HTMLImageElement>(selector))
      callback(image);
  };

  const onLoad = (event: Event) => {
    if (event.target instanceof HTMLImageElement && images.has(event.target))
      capture(event.target);
  };

  const detach = () => {
    controller.abort();
    mutations?.disconnect();
    observer?.disconnect();
    mutations = null;
    observer = null;
    images.clear();
    visible.clear();
    root.removeEventListener("load", onLoad, true);
    document.removeEventListener("visibilitychange", drain);
  };

  const update = () => {
    const next = currentAuthority()?.key;

    if (authorityKey === next) return;
    detach();
    authorityKey = next;

    if (!next || stopped) return;
    controller = new AbortController();
    attempted = new WeakMap();
    observer =
      typeof IntersectionObserver === "function"
        ? new IntersectionObserver((entries) => {
            for (const entry of entries) {
              const image = entry.target as HTMLImageElement;

              if (entry.isIntersecting) {
                visible.add(image);
                capture(image);
              } else visible.delete(image);
            }
          })
        : null;
    mutations = new MutationObserver((records) => {
      for (const record of records) {
        if (
          record.type === "attributes" &&
          record.target instanceof HTMLImageElement &&
          record.target.matches(selector)
        ) {
          register(record.target);
          capture(record.target);
        }

        for (const node of record.removedNodes)
          visitImages(node, (image) => {
            observer?.unobserve(image);
            images.delete(image);
            visible.delete(image);
          });

        for (const node of record.addedNodes) visitImages(node, register);
      }
    });
    mutations.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["src", "data-enrolled-thumbnail-src"],
    });
    root.addEventListener("load", onLoad, true);
    document.addEventListener("visibilitychange", drain);
    visitImages(root, register);
  };

  const unsubscribe = subscribeThreadOpenReadAuthority(update);
  update();

  return () => {
    stopped = true;
    unsubscribe();
    detach();
  };
}
