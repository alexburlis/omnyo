import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { stripRoutePathSuffix } from "@omnyo/client-core/route-paths";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@omnyo/shared-ui/context-menu";
import { Icon } from "@omnyo/shared-ui/icon";
import { useOpenBesideLabel } from "@/components/sidebar/usePaneContentSplitDrag";
import { useOptionalRouteNavigation } from "@/components/ui/app-route-anchor";
import { WebLinkContextMenuItems } from "@/components/ui/web-link-context-menu-items";
import { copyToClipboardWithToast } from "@/lib/clipboard";
import { isHttpOrHttpsUrl } from "@/lib/in-app-browser-link-preference";
import { resolveRouteHref } from "@/lib/route-paths";
import {
  openUrlInExternalBrowser,
  resolveInAppBrowserOpenerForElement,
  type OpenInAppBrowserUrl,
} from "@/lib/url-open-routing";
import { paneContentForPathname } from "@/views/thread-detail/splitThreadNavigation";

const IGNORED_CONTEXT_MENU_TARGET_SELECTOR =
  'input, textarea, select, [contenteditable]:not([contenteditable="false"]), img, video, audio, canvas';

const PREVIEW_PATH_PREFIX = "/preview/";

const MAILTO_SCHEME_PREFIX = "mailto:";

export type GlobalLinkContextMenuTarget =
  | {
      kind: "web";
      url: string;
    }
  | {
      kind: "mailto";
      url: string;
      copyValue: string;
    }
  | {
      kind: "route";
      path: string;
      copyUrl: string;
    };

export function resolveGlobalLinkContextMenuTarget({
  rawHref,
  currentOrigin,
}: {
  rawHref: string | null;
  currentOrigin: string;
}): GlobalLinkContextMenuTarget | null {
  const href = rawHref?.trim() ?? "";

  if (href.length === 0 || href.startsWith("#")) {
    return null;
  }

  const routeHref = resolveRouteHref({ currentOrigin, href });

  if (routeHref !== null) {
    let copyUrl = routeHref.path;

    try {
      copyUrl = new URL(routeHref.path, currentOrigin).href;
    } catch {
      return {
        kind: "route",
        path: routeHref.path,
        copyUrl: routeHref.path,
      };
    }

    return {
      kind: "route",
      path: routeHref.path,
      copyUrl,
    };
  }

  if (href.startsWith(PREVIEW_PATH_PREFIX)) {
    try {
      return {
        kind: "web",
        url: new URL(href, currentOrigin).href,
      };
    } catch {
      return null;
    }
  }

  if (isHttpOrHttpsUrl(href)) {
    return {
      kind: "web",
      url: href,
    };
  }

  if (href.toLowerCase().startsWith(MAILTO_SCHEME_PREFIX)) {
    const emailAddress =
      href.slice(MAILTO_SCHEME_PREFIX.length).split("?")[0]?.trim() ?? "";

    return {
      kind: "mailto",
      url: href,
      copyValue: emailAddress.length > 0 ? emailAddress : href,
    };
  }

  return null;
}

interface GlobalLinkMenuState {
  target: GlobalLinkContextMenuTarget;
  openInAppBrowser: OpenInAppBrowserUrl | null;
}

function contextMenuAriaLabel(target: GlobalLinkContextMenuTarget): string {
  switch (target.kind) {
    case "web":
      return "Web link actions";
    case "mailto":
      return "Email link actions";
    case "route":
      return "Link actions";
  }
}

export function GlobalLinkContextMenuHost() {
  const triggerRef = useRef<HTMLSpanElement | null>(null);
  const routeNavigation = useOptionalRouteNavigation();
  const openBesideLabel = useOpenBesideLabel();
  const [menuState, setMenuState] = useState<GlobalLinkMenuState | null>(null);

  useEffect(() => {
    const handleContextMenu = (event: MouseEvent) => {
      if (event.defaultPrevented) {
        return;
      }

      const trigger = triggerRef.current;
      const targetNode = event.target;

      const targetElement =
        targetNode instanceof Element
          ? targetNode
          : targetNode instanceof Node
            ? targetNode.parentElement
            : null;

      if (targetElement === null) {
        return;
      }

      if (trigger !== null && trigger.contains(targetElement)) {
        return;
      }

      if (
        targetElement.closest(IGNORED_CONTEXT_MENU_TARGET_SELECTOR) !== null
      ) {
        return;
      }

      const anchor = targetElement.closest("a[href]");

      if (!(anchor instanceof HTMLAnchorElement)) {
        return;
      }

      if (anchor.getAttribute("aria-disabled") === "true") {
        return;
      }

      const resolvedTarget = resolveGlobalLinkContextMenuTarget({
        rawHref: anchor.getAttribute("href"),
        currentOrigin: window.location.origin,
      });

      if (resolvedTarget === null) {
        return;
      }

      if (resolvedTarget.kind === "route" && routeNavigation === null) {
        return;
      }

      if (trigger === null) {
        return;
      }

      const openInAppBrowser =
        resolvedTarget.kind === "web"
          ? resolveInAppBrowserOpenerForElement(anchor)
          : null;

      event.preventDefault();

      flushSync(() => {
        setMenuState({
          target: resolvedTarget,
          openInAppBrowser,
        });
      });

      trigger.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: event.clientX,
          clientY: event.clientY,
          screenX: event.screenX,
          screenY: event.screenY,
          button: 2,
        }),
      );
    };

    document.addEventListener("contextmenu", handleContextMenu);

    return () => {
      document.removeEventListener("contextmenu", handleContextMenu);
    };
  }, [routeNavigation]);

  const target = menuState?.target ?? null;

  return (
    <ContextMenu modal={false}>
      <ContextMenuTrigger asChild>
        <span
          ref={triggerRef}
          aria-hidden="true"
          tabIndex={-1}
          className="pointer-events-none fixed left-0 top-0 size-0 overflow-hidden"
        />
      </ContextMenuTrigger>

      {target !== null ? (
        <ContextMenuContent
          aria-label={contextMenuAriaLabel(target)}
          size="wide"
        >
          {target.kind === "web" ? (
            <WebLinkContextMenuItems
              url={target.url}
              onOpenInAppBrowser={
                menuState?.openInAppBrowser
                  ? () => menuState.openInAppBrowser?.(target.url)
                  : null
              }
            />
          ) : target.kind === "mailto" ? (
            <>
              <ContextMenuItem
                onSelect={() => openUrlInExternalBrowser(target.url)}
              >
                <Icon name="Mail" className="size-4" />
                Compose email
              </ContextMenuItem>
              <ContextMenuItem
                onSelect={() => {
                  void copyToClipboardWithToast(target.copyValue, {
                    successMessage: "Email address copied",
                    errorMessage: "Failed to copy email address",
                  });
                }}
              >
                <Icon name="Copy" className="size-4" />
                Copy email address
              </ContextMenuItem>
            </>
          ) : (
            <>
              <ContextMenuItem
                onSelect={() => routeNavigation?.activate(target.path)}
              >
                <Icon name="ArrowUpRight" className="size-4" />
                Open
              </ContextMenuItem>
              {routeNavigation !== null &&
              paneContentForPathname(stripRoutePathSuffix(target.path)) !==
                null ? (
                <ContextMenuItem
                  onSelect={() => routeNavigation.openInSplit(target.path)}
                >
                  <Icon name="Columns2" className="size-4" />
                  {openBesideLabel}
                </ContextMenuItem>
              ) : null}
              <ContextMenuItem
                onSelect={() => {
                  void copyToClipboardWithToast(target.copyUrl, {
                    successMessage: "Link copied",
                    errorMessage: "Failed to copy link",
                  });
                }}
              >
                <Icon name="Copy" className="size-4" />
                Copy link
              </ContextMenuItem>
            </>
          )}
        </ContextMenuContent>
      ) : null}
    </ContextMenu>
  );
}
