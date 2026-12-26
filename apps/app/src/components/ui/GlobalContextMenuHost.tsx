import { useContext, useEffect, useRef, useState } from "react";
import { CanonicalRouteOriginContext } from "@/lib/app-route-href";
import { flushSync } from "react-dom";
import { stripRoutePathSuffix } from "@omnyo/client-core/route-paths";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
  isEditingContextMenuTarget,
  openKeyboardContextMenu,
} from "@omnyo/shared-ui/context-menu";
import { Icon } from "@omnyo/shared-ui/icon";
import { useOpenBesideLabel } from "@/components/sidebar/usePaneContentSplitDrag";
import { useOptionalRouteNavigation } from "@/components/ui/app-route-anchor";
import { WebLinkContextMenuItems } from "@/components/ui/web-link-context-menu-items";
import { copyToClipboardWithToast } from "@/lib/clipboard";
import { isHttpOrHttpsUrl } from "@/lib/in-app-browser-link-preference";
import {
  getOmnyoDesktopInfo,
  readWindowFindTopOffset,
} from "@/lib/omnyo-desktop";
import {
  AUTH_CALLBACK_ROUTE_PATH,
  isRoutePath,
  resolveRouteHref,
} from "@/lib/route-paths";
import {
  openUrlInExternalBrowser,
  resolveInAppBrowserOpenerForElement,
  type OpenInAppBrowserUrl,
} from "@/lib/url-open-routing";
import { paneContentForPathname } from "@/views/thread-detail/splitThreadNavigation";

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
  canonicalOrigin = null,
}: {
  rawHref: string | null;
  currentOrigin: string;
  canonicalOrigin?: string | null;
}): GlobalLinkContextMenuTarget | null {
  const href = rawHref?.trim() ?? "";

  if (href.length === 0 || href.startsWith("#")) {
    return null;
  }

  const routeHref = resolveRouteHref({ currentOrigin, canonicalOrigin, href });

  if (routeHref !== null) {
    return {
      kind: "route",
      path: routeHref.path,
      copyUrl: new URL(href, currentOrigin).href,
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

type SurfaceTarget = {
  kind: "surface";
  scope: Element;
  selection: string;
  pageUrl: string | null;
};

type MenuTarget =
  | Exclude<GlobalLinkContextMenuTarget, { kind: "web" }>
  | { kind: "web"; url: string; openInAppBrowser: OpenInAppBrowserUrl | null }
  | SurfaceTarget;

function resolveMenuTarget(
  element: Element,
  canNavigate: boolean,
  canonicalOrigin: string | null,
): MenuTarget | null {
  if (
    isEditingContextMenuTarget(element) ||
    element.closest("[data-no-context-menu], img, video, audio, canvas")
  )
    return null;

  const anchor = element.closest("a[href]");

  if (
    anchor instanceof HTMLAnchorElement &&
    anchor.getAttribute("aria-disabled") !== "true"
  ) {
    const link = resolveGlobalLinkContextMenuTarget({
      rawHref: anchor.getAttribute("href"),
      currentOrigin: window.location.origin,
      canonicalOrigin,
    });

    if (
      link?.kind === "route" &&
      canonicalOrigin &&
      anchor.hasAttribute("data-canonical-app-link")
    )
      return { ...link, copyUrl: new URL(link.path, canonicalOrigin).href };

    if (link?.kind === "web") {
      return {
        ...link,
        openInAppBrowser: resolveInAppBrowserOpenerForElement(anchor),
      };
    }

    if (link && (link.kind !== "route" || canNavigate)) return link;
  }

  const selection = document.getSelection();

  const text =
    selection &&
    !selection.isCollapsed &&
    selection.rangeCount > 0 &&
    selection.getRangeAt(0).intersectsNode(element)
      ? selection.toString()
      : "";

  if (text && getOmnyoDesktopInfo()) return null;

  const { origin, pathname } = window.location;

  const scope =
    element.closest(
      '[role="dialog"], [role="alertdialog"], [data-pane-content], [data-split-pane-id], main, aside, nav, #root',
    ) ?? document.body;

  return {
    kind: "surface",
    scope,
    selection: text,

    pageUrl:
      pathname !== AUTH_CALLBACK_ROUTE_PATH && isRoutePath({ path: pathname })
        ? origin + pathname
        : null,
  };
}

function SurfaceMenuItems({ target }: { target: SurfaceTarget }) {
  const desktop = getOmnyoDesktopInfo();

  return (
    <>
      {target.selection && (
        <ContextMenuItem
          onSelect={() => {
            void copyToClipboardWithToast(target.selection);
          }}
        >
          <Icon name="Copy" />
          Copy
        </ContextMenuItem>
      )}
      <ContextMenuItem
        onSelect={() => {
          if (target.scope.isConnected)
            document.getSelection()?.selectAllChildren(target.scope);
        }}
      >
        Select all
      </ContextMenuItem>
      {target.pageUrl && (
        <ContextMenuItem
          onSelect={() => {
            if (target.pageUrl)
              void copyToClipboardWithToast(target.pageUrl, {
                successMessage: "Link copied",
                errorMessage: "Failed to copy link",
              });
          }}
        >
          <Icon name="Link" />
          Copy page link
        </ContextMenuItem>
      )}
      {desktop?.openWindowFind && (
        <ContextMenuItem
          onSelect={() =>
            desktop.openWindowFind?.({ topOffset: readWindowFindTopOffset() })
          }
        >
          <Icon name="Search" />
          Find in window
        </ContextMenuItem>
      )}
    </>
  );
}

function contextMenuAriaLabel(target: MenuTarget): string {
  switch (target.kind) {
    case "surface":
      return "Omnyo actions";
    case "web":
      return "Web link actions";
    case "mailto":
      return "Email link actions";
    case "route":
      return "Link actions";
  }
}

export function GlobalContextMenuHost({
  eventRoot,
}: {
  eventRoot?: HTMLElement;
}) {
  const triggerRef = useRef<HTMLSpanElement | null>(null);
  const routeNavigation = useOptionalRouteNavigation();
  const canonicalOrigin = useContext(CanonicalRouteOriginContext);
  const openBesideLabel = useOpenBesideLabel();
  const [target, setTarget] = useState<MenuTarget | null>(null);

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

      if (!trigger || !targetElement || trigger.contains(targetElement)) return;

      const resolved = resolveMenuTarget(
        targetElement,
        routeNavigation !== null,
        canonicalOrigin,
      );

      if (!resolved) return;

      if (
        resolved.kind === "surface" &&
        "pointerType" in event &&
        event.pointerType === "touch"
      )
        return;

      event.preventDefault();
      flushSync(() => setTarget(resolved));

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

    const owner: GlobalEventHandlers = eventRoot ?? document;
    owner.addEventListener("contextmenu", handleContextMenu);
    owner.addEventListener("keydown", openKeyboardContextMenu);

    return () => {
      owner.removeEventListener("contextmenu", handleContextMenu);
      owner.removeEventListener("keydown", openKeyboardContextMenu);
    };
  }, [canonicalOrigin, eventRoot, routeNavigation]);

  return (
    <ContextMenu
      modal={false}
      onOpenChange={(open) => {
        if (!open) setTarget(null);
      }}
    >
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
          {target.kind === "surface" ? (
            <SurfaceMenuItems target={target} />
          ) : target.kind === "web" ? (
            <WebLinkContextMenuItems
              url={target.url}
              onOpenInAppBrowser={
                target.openInAppBrowser
                  ? () => target.openInAppBrowser?.(target.url)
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
