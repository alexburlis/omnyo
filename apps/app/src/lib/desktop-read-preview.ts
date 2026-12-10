import type { OmnyoDesktopApi } from "@omnyo/desktop-contract";

/** Serialized into the public shell: keep this function free of module dependencies. */
export function installDesktopReadPreview(template: string): void {
  const desktop = (window as Window & { omnyoDesktop?: OmnyoDesktopApi })
    .omnyoDesktop;

  const threadRoute = (path: string) =>
    /^(?:\/projects\/([^/]+))?\/threads\/([^/]+)\/?$/.exec(path);

  if (
    window !== window.top ||
    !desktop?.readReplicaGrant ||
    !desktop.getReadReplicaScope ||
    !desktop.onReadReplicaScopeChange ||
    desktop.windowRole === "settings"
  )
    return;
  let path = location.href;
  let closeActive: (() => void) | undefined;

  const routeChanged = () => {
    if (path === location.href) return;
    path = location.href;
    closeActive?.();
    open(false);
  };

  const stop = () => {
    closeActive?.();
    detachScope();
    window.removeEventListener("popstate", routeChanged);
    window.removeEventListener("hashchange", routeChanged);
    window.removeEventListener("omnyo-app-route", routeChanged);
    window.removeEventListener("omnyo-saved-read-revoked", stop);
    window.removeEventListener("pagehide", stop);
  };

  const detachScope = desktop.onReadReplicaScopeChange((revoked) => {
    if (revoked) stop();
    else closeActive?.();
  });

  window.addEventListener("popstate", routeChanged);
  window.addEventListener("hashchange", routeChanged);
  window.addEventListener("omnyo-app-route", routeChanged);
  window.addEventListener("omnyo-saved-read-revoked", stop);
  window.addEventListener("pagehide", stop);

  function open(initial: boolean) {
    const initialPath = location.pathname;
    let displayedPath = initialPath;

    if (location.search || location.hash || !threadRoute(initialPath)) return;
    let finishPriority!: () => void;

    const firstPaint = new Promise<void>((resolve) => {
      finishPriority = resolve;
    });

    if (initial)
      window.__omnyoPrioritizeSavedRead = (work) => {
        if (work === "preload") return firstPaint;

        return new Promise<void>((resolve) => {
          const limit = setTimeout(resolve, 200);
          void firstPaint.then(() => {
            clearTimeout(limit);
            resolve();
          });
        });
      };

    let closed = false;
    let iframe: HTMLIFrameElement | null = null;
    let bodyObserver: MutationObserver | undefined;
    let sidebarObserver: MutationObserver | undefined;
    let expiry: ReturnType<typeof setTimeout> | undefined;

    const close = () => {
      if (closed) return;
      closed = true;
      finishPriority();

      if (initial) delete window.__omnyoPrioritizeSavedRead;
      closeActive = undefined;
      iframe?.contentWindow?.dispatchEvent(
        new Event("omnyo-saved-read-revoked"),
      );
      iframe?.remove();
      bodyObserver?.disconnect();
      sidebarObserver?.disconnect();

      if (expiry !== undefined) clearTimeout(expiry);

      window.removeEventListener("omnyo-chat-read-painted", handoff);
      window.removeEventListener("message", message);
    };

    const closeIfPainted = () => {
      const match = threadRoute(location.pathname);

      if (!match) return;

      let selectedThread: string;

      try {
        selectedThread = decodeURIComponent(match[2]!);
      } catch {
        return;
      }

      for (const root of document.querySelectorAll<HTMLElement>(
        "[data-chat-read-thread]",
      )) {
        if (
          root.dataset.chatReadThread !== selectedThread ||
          root.dataset.chatReadPainted !== displayedPath ||
          !root.querySelector("[data-message-column]")?.textContent?.trim()
        )
          continue;
        const rect = root.getBoundingClientRect();

        if (rect.width > 0 && rect.height > 0) close();
      }
    };

    const handoff = (event: Event) => {
      if (event instanceof CustomEvent && event.detail?.path === displayedPath)
        closeIfPainted();
    };

    const message = (event: MessageEvent) => {
      if (
        event.source !== iframe?.contentWindow ||
        event.origin !== location.origin ||
        !event.data ||
        event.data.type !== "omnyo-saved-document"
      )
        return;

      if (
        event.data.kind === "missing" &&
        event.data.path === displayedPath &&
        iframe
      ) {
        finishPriority();
        const nav = iframe.contentDocument?.querySelector("nav");
        const width = nav?.getBoundingClientRect().width ?? 0;

        if (width > 0 && nav?.querySelector("a[data-sidebar-thread-id]")) {
          iframe.style.visibility = "";
          iframe.style.clipPath = `inset(0 calc(100% - ${width}px) 0 0)`;

          const takeLiveSidebar = () => {
            for (const row of document.querySelectorAll<HTMLElement>(
              "[data-sidebar-thread-id]",
            )) {
              if (row.getBoundingClientRect().width > 0) {
                close();

                return;
              }
            }
          };

          sidebarObserver?.disconnect();
          sidebarObserver = new MutationObserver(takeLiveSidebar);
          sidebarObserver.observe(document.body, {
            childList: true,
            subtree: true,
          });
          takeLiveSidebar();

          return;
        }
      }

      if (event.data.kind === "closed" || event.data.kind === "missing") {
        close();

        return;
      }

      if (
        event.data.kind === "content" &&
        event.data.path === displayedPath &&
        iframe
      ) {
        iframe.style.visibility = "";

        return;
      }

      if (event.data.kind === "painted" && event.data.path === displayedPath) {
        finishPriority();

        return;
      }

      if (event.data.kind !== "navigate" || typeof event.data.path !== "string")
        return;
      const match = threadRoute(event.data.path);

      if (
        !match ||
        !allowedThreads.has(decodeURIComponent(match[2]!)) ||
        (match[1] && !allowedProjects.has(decodeURIComponent(match[1])))
      )
        return;
      sidebarObserver?.disconnect();

      if (iframe) iframe.style.clipPath = "";
      displayedPath = event.data.path;
      history.pushState(history.state, "", event.data.path);
      path = location.href;
      window.dispatchEvent(
        new PopStateEvent("popstate", { state: history.state }),
      );
    };

    const allowedThreads = new Set<string>();
    const allowedProjects = new Set<string>();
    closeActive = close;
    window.addEventListener("omnyo-chat-read-painted", handoff);
    window.addEventListener("message", message);

    if (!initial) closeIfPainted();

    if (closed) return;
    void Promise.all([
      desktop!.readReplicaGrant!("get"),
      desktop!.getReadReplicaScope!(),
    ])
      .then(([grant, scope]) => {
        if (
          closed ||
          location.pathname !== initialPath ||
          location.search ||
          location.hash ||
          !grant ||
          !scope ||
          grant.serverOrigin !== location.origin ||
          grant.serverIdentity !== scope.serverIdentity ||
          scope.serverOrigin !== location.origin ||
          !Number.isSafeInteger(grant.issuedAt) ||
          !Number.isSafeInteger(grant.expiresAt) ||
          grant.expiresAt <= grant.issuedAt ||
          grant.issuedAt > Date.now() ||
          grant.expiresAt <= Date.now() ||
          grant.expiresAt - grant.issuedAt > 86400000
        ) {
          close();

          return;
        }

        for (const id of grant.threadIds) allowedThreads.add(id);

        for (const id of grant.projectIds) allowedProjects.add(id);
        const match = threadRoute(initialPath)!;

        if (
          !allowedThreads.has(decodeURIComponent(match[2]!)) ||
          (match[1] && !allowedProjects.has(decodeURIComponent(match[1])))
        ) {
          close();

          return;
        }

        expiry = setTimeout(close, grant.expiresAt - Date.now());

        const mount = () => {
          if (closed) return;
          iframe = document.createElement("iframe");
          iframe.title = "Saved chat";
          iframe.dataset.nativeSavedReader = "";
          iframe.setAttribute("sandbox", "allow-scripts allow-same-origin");
          iframe.style.cssText =
            "position:fixed;inset:0;width:100%;height:100%;border:0;z-index:2147483000;background:Canvas";

          if (!initial) iframe.style.visibility = "hidden";

          const context = JSON.stringify({
            ...grant,
            routePath: initialPath,
          }).replace(/</gu, "\\u003c");

          iframe.srcdoc = template.replace(
            'id="saved-context">',
            () => 'id="saved-context">' + context,
          );
          document.body.append(iframe);
        };

        if (document.body) mount();
        else {
          bodyObserver = new MutationObserver(() => {
            if (!document.body) return;
            bodyObserver?.disconnect();
            mount();
          });
          bodyObserver.observe(document.documentElement, { childList: true });
        }
      })
      .catch(close);
  }

  open(true);
}
