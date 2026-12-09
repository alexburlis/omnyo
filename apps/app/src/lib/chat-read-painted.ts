import { getNativeShell } from "./native-shell/native-shell";

export const CHAT_READ_PAINTED_EVENT = "omnyo-chat-read-painted";

export function observeChatReadPaint(
  root: HTMLElement,
  threadId: string,
): () => void {
  let stopped = false;
  let frame = 0;
  let checking = false;
  let paintedPath: string | null = null;
  const decoded = new WeakMap<HTMLImageElement, string>();

  const visible = (element: HTMLElement) => {
    if (
      typeof element.checkVisibility === "function" &&
      !element.checkVisibility({ contentVisibilityAuto: true })
    )
      return false;
    const rect = element.getBoundingClientRect();

    if (
      rect.width <= 0 ||
      rect.height <= 0 ||
      rect.bottom <= 0 ||
      rect.top >= innerHeight ||
      rect.right <= 0 ||
      rect.left >= innerWidth
    )
      return false;

    for (
      let node: HTMLElement | null = element;
      node;
      node = node.parentElement
    ) {
      const style = getComputedStyle(node);

      if (
        node.hidden ||
        style.display === "none" ||
        style.visibility === "hidden" ||
        style.opacity === "0"
      )
        return false;
    }

    return true;
  };

  const check = async () => {
    if (stopped || checking || !root.isConnected) return;

    const match = /^(?:\/projects\/[^/]+)?\/threads\/([^/]+)\/?$/.exec(
      location.pathname,
    );

    if (!match || decodeURIComponent(match[1]!) !== threadId) return;
    const path = location.pathname + location.search + location.hash;

    if (paintedPath === path) return;

    const bodies = [
      ...root.querySelectorAll<HTMLElement>("[data-message-column]"),
    ];

    if (
      !bodies.some(
        (body) => visible(body) && (body.textContent?.trim().length ?? 0) > 0,
      )
    )
      return;

    const images = [...root.querySelectorAll<HTMLImageElement>("img")].filter(
      visible,
    );

    if (images.some((img) => !img.complete || img.naturalWidth <= 0)) return;
    checking = true;

    try {
      await Promise.all(
        images.map(async (img) => {
          const source = img.currentSrc || img.src;

          if (decoded.get(img) === source) return;

          if (typeof img.decode === "function") await img.decode();
          decoded.set(img, source);
        }),
      );

      if (
        stopped ||
        path !== location.pathname + location.search + location.hash ||
        images.some((img) => decoded.get(img) !== (img.currentSrc || img.src))
      )
        return;
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          if (
            stopped ||
            !visible(root) ||
            path !== location.pathname + location.search + location.hash
          )
            return;

          const currentImages = [
            ...root.querySelectorAll<HTMLImageElement>("img"),
          ].filter(visible);

          if (
            currentImages.some(
              (img) =>
                !img.complete ||
                img.naturalWidth <= 0 ||
                decoded.get(img) !== (img.currentSrc || img.src),
            ) ||
            ![
              ...root.querySelectorAll<HTMLElement>("[data-message-column]"),
            ].some((body) => visible(body) && body.textContent?.trim())
          ) {
            schedule();

            return;
          }

          paintedPath = path;
          root.dataset.chatReadPainted = path;
          window.dispatchEvent(
            new CustomEvent(CHAT_READ_PAINTED_EVENT, { detail: { path } }),
          );
          getNativeShell()?.post({ type: "chat-read-painted", path });
        });
      });
    } catch {
    } finally {
      checking = false;
    }
  };

  const schedule = () => {
    if (
      !stopped &&
      paintedPath !== location.pathname + location.search + location.hash
    ) {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        void check();
      });
    }
  };

  const observer = new MutationObserver(schedule);
  observer.observe(root, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["src", "srcset", "style", "hidden", "class"],
  });

  for (let parent = root.parentElement; parent; parent = parent.parentElement)
    observer.observe(parent, {
      attributes: true,
      attributeFilter: ["style", "hidden", "class"],
    });
  root.addEventListener("transitionend", schedule, true);
  root.addEventListener("load", schedule, true);
  window.addEventListener("resize", schedule);
  window.addEventListener("popstate", schedule);
  window.addEventListener("hashchange", schedule);
  schedule();

  return () => {
    stopped = true;
    cancelAnimationFrame(frame);
    observer.disconnect();
    root.removeEventListener("transitionend", schedule, true);
    root.removeEventListener("load", schedule, true);
    window.removeEventListener("resize", schedule);
    window.removeEventListener("popstate", schedule);
    window.removeEventListener("hashchange", schedule);
  };
}
