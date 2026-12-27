import { useContext, useEffect, useRef, useState } from "react";
import { CanonicalRouteOriginContext } from "@/lib/app-route-href";
import { flushSync } from "react-dom";
import { stripRoutePathSuffix } from "@omnyo/client-core/route-paths";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
  isEditingContextMenuTarget,
  openKeyboardContextMenu,
} from "@omnyo/shared-ui/context-menu";
import { Icon } from "@omnyo/shared-ui/icon";
import { isMacKeyboardPlatform } from "@omnyo/domain";
import {
  useAppCommandRunner,
  useAppCommandShortcut,
} from "@/components/commands/AppCommandProvider";
import { browserPlatform } from "@/lib/app-keybindings";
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

type LinkMenuTarget =
  | Exclude<GlobalLinkContextMenuTarget, { kind: "web" }>
  | { kind: "web"; url: string; openInAppBrowser: OpenInAppBrowserUrl | null };

type ImageMenuTarget = {
  kind: "image";
  src: string;
  alt: string;
  inMediaViewer: boolean;
  link: LinkMenuTarget | null;
};

type VideoMenuTarget = {
  kind: "video";
  video: HTMLVideoElement;
  src: string;
  paused: boolean;
  muted: boolean;
};

type SurfaceTarget = {
  kind: "surface";
  readableScope: Element | null;
  selection: string;
  inDialog: boolean;
  pageUrl: string | null;
};

type MenuTarget =
  | LinkMenuTarget
  | ImageMenuTarget
  | VideoMenuTarget
  | SurfaceTarget;

function canDownloadImageUrl(url: string): boolean {
  try {
    const { protocol } = new URL(url, window.location.href);

    return (
      protocol === "http:" ||
      protocol === "https:" ||
      protocol === "blob:" ||
      (protocol === "data:" && /^data:image\//iu.test(url))
    );
  } catch {
    return false;
  }
}

function downloadImageUrl(url: string, alt: string): void {
  const anchor = document.createElement("a");
  anchor.href = url;
  const safeName = alt.trim().replace(/[/\\?%*:|"<>]/gu, "-");
  anchor.download = safeName.length > 0 ? safeName : "image";
  anchor.rel = "noopener noreferrer";
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

function resolveLinkMenuTarget(
  element: Element,
  canNavigate: boolean,
  canonicalOrigin: string | null,
): LinkMenuTarget | null {
  const anchor = element.closest("a[href]");

  if (
    !(anchor instanceof HTMLAnchorElement) ||
    anchor.getAttribute("aria-disabled") === "true"
  ) {
    return null;
  }

  const link = resolveGlobalLinkContextMenuTarget({
    rawHref: anchor.getAttribute("href"),
    currentOrigin: window.location.origin,
    canonicalOrigin,
  });

  if (
    link?.kind === "route" &&
    canonicalOrigin &&
    anchor.hasAttribute("data-canonical-app-link")
  ) {
    return { ...link, copyUrl: new URL(link.path, canonicalOrigin).href };
  }

  if (link?.kind === "web") {
    return {
      ...link,
      openInAppBrowser: resolveInAppBrowserOpenerForElement(anchor),
    };
  }

  if (link && (link.kind !== "route" || canNavigate)) {
    return link;
  }

  return null;
}

function isContentImageElement(img: HTMLImageElement): boolean {
  const src = img.currentSrc || img.getAttribute("src") || "";

  if (src.trim().length === 0) return false;

  if (img.closest("[data-media-viewer]") !== null) return true;

  if (
    img.getAttribute("aria-hidden") === "true" ||
    img.closest('button, [role="button"], [data-avatar]') !== null
  ) {
    return false;
  }

  const rect = img.getBoundingClientRect();

  if (rect.width > 0 || rect.height > 0) {
    return rect.width > 48 || rect.height > 48;
  }

  return img.hasAttribute("src");
}

function resolveMenuTarget(
  element: Element,
  canNavigate: boolean,
  canonicalOrigin: string | null,
): MenuTarget | null {
  if (
    isEditingContextMenuTarget(element) ||
    element.closest("[data-no-context-menu]")
  ) {
    return null;
  }

  const img = element.closest("img");

  if (img instanceof HTMLImageElement && isContentImageElement(img)) {
    const inMediaViewer = img.closest("[data-media-viewer]") !== null;

    return {
      kind: "image",
      src: img.currentSrc || img.src,
      alt: img.alt,
      inMediaViewer,
      link: inMediaViewer
        ? null
        : resolveLinkMenuTarget(element, canNavigate, canonicalOrigin),
    };
  }

  const video = element.closest("video");

  if (video instanceof HTMLVideoElement) {
    return {
      kind: "video",
      video,
      src: video.currentSrc || video.src || "",
      paused: video.paused,
      muted: video.muted,
    };
  }

  const link = resolveLinkMenuTarget(element, canNavigate, canonicalOrigin);

  if (link !== null) return link;

  const selection = document.getSelection();

  const text =
    selection &&
    !selection.isCollapsed &&
    selection.rangeCount > 0 &&
    selection.getRangeAt(0).intersectsNode(element)
      ? selection.toString()
      : "";

  const { origin, pathname } = window.location;

  const readableScope = element.closest(
    "[data-selectable-content], article, pre, code, .prose",
  );

  const inDialog =
    element.closest('[role="dialog"], [role="alertdialog"]') !== null;

  return {
    kind: "surface",
    readableScope,
    selection: text,
    inDialog,
    pageUrl:
      pathname !== AUTH_CALLBACK_ROUTE_PATH && isRoutePath({ path: pathname })
        ? origin + pathname
        : null,
  };
}

function LinkMenuItems({
  target,
  routeNavigation,
  openBesideLabel,
}: {
  target: LinkMenuTarget;
  routeNavigation: ReturnType<typeof useOptionalRouteNavigation>;
  openBesideLabel: string;
}) {
  if (target.kind === "web") {
    return (
      <WebLinkContextMenuItems
        url={target.url}
        onOpenInAppBrowser={
          target.openInAppBrowser
            ? () => target.openInAppBrowser?.(target.url)
            : null
        }
      />
    );
  }

  if (target.kind === "mailto") {
    return (
      <>
        <ContextMenuItem onSelect={() => openUrlInExternalBrowser(target.url)}>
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
    );
  }

  return (
    <>
      <ContextMenuItem onSelect={() => routeNavigation?.activate(target.path)}>
        <Icon name="ArrowUpRight" className="size-4" />
        Open
      </ContextMenuItem>
      {routeNavigation !== null &&
      paneContentForPathname(stripRoutePathSuffix(target.path)) !== null ? (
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
  );
}

function ImageMenuItems({
  target,
  routeNavigation,
  openBesideLabel,
}: {
  target: ImageMenuTarget;
  routeNavigation: ReturnType<typeof useOptionalRouteNavigation>;
  openBesideLabel: string;
}) {
  const isWebUrl = isHttpOrHttpsUrl(target.src);
  const canDownload = canDownloadImageUrl(target.src);

  return (
    <>
      <ContextMenuItem
        onSelect={() => {
          void copyToClipboardWithToast("", {
            imageUrl: target.src,
            successMessage: "Copied image",
            errorMessage: "Failed to copy image",
          });
        }}
      >
        <Icon name="Copy" />
        Copy image
      </ContextMenuItem>
      {isWebUrl ? (
        <>
          <ContextMenuItem
            onSelect={() => {
              void copyToClipboardWithToast(target.src, {
                successMessage: "Link copied",
                errorMessage: "Failed to copy link",
              });
            }}
          >
            <Icon name="Link" />
            Copy image link
          </ContextMenuItem>
          <ContextMenuItem
            onSelect={() => openUrlInExternalBrowser(target.src)}
          >
            <Icon name="ExternalLink" />
            Open image in external browser
          </ContextMenuItem>
        </>
      ) : null}
      {canDownload ? (
        <ContextMenuItem
          onSelect={() => downloadImageUrl(target.src, target.alt)}
        >
          <Icon name="Download" />
          Save image…
        </ContextMenuItem>
      ) : null}
      {target.link !== null ? (
        <>
          <ContextMenuSeparator />
          <LinkMenuItems
            target={target.link}
            routeNavigation={routeNavigation}
            openBesideLabel={openBesideLabel}
          />
        </>
      ) : null}
    </>
  );
}

function VideoMenuItems({ target }: { target: VideoMenuTarget }) {
  const isWebUrl = isHttpOrHttpsUrl(target.src);

  return (
    <>
      <ContextMenuItem
        onSelect={() => {
          if (!target.video.isConnected) return;

          if (target.video.paused) {
            void target.video.play().catch(() => {});
          } else {
            target.video.pause();
          }
        }}
      >
        <Icon name={target.paused ? "Play" : "Pause"} />
        {target.paused ? "Play" : "Pause"}
      </ContextMenuItem>
      <ContextMenuItem
        onSelect={() => {
          if (!target.video.isConnected) return;
          target.video.muted = !target.video.muted;
        }}
      >
        {target.muted ? "Unmute" : "Mute"}
      </ContextMenuItem>
      {isWebUrl ? (
        <>
          <ContextMenuSeparator />
          <ContextMenuItem
            onSelect={() => {
              void copyToClipboardWithToast(target.src, {
                successMessage: "Link copied",
                errorMessage: "Failed to copy link",
              });
            }}
          >
            <Icon name="Link" />
            Copy video link
          </ContextMenuItem>
          <ContextMenuItem
            onSelect={() => openUrlInExternalBrowser(target.src)}
          >
            <Icon name="ExternalLink" />
            Open in external browser
          </ContextMenuItem>
        </>
      ) : null}
    </>
  );
}

function SurfaceMenuItems({ target }: { target: SurfaceTarget }) {
  const desktop = getOmnyoDesktopInfo();
  const commands = useAppCommandRunner();
  const newChatShortcut = useAppCommandShortcut("thread.new");
  const paletteShortcut = useAppCommandShortcut("palette.open");
  const findShortcut = useAppCommandShortcut("window.find");
  const sidebarShortcut = useAppCommandShortcut("sidebar.toggle");
  const reloadShortcut = useAppCommandShortcut("window.reload");

  const copyShortcut = isMacKeyboardPlatform(browserPlatform())
    ? "⌘C"
    : "Ctrl+C";

  const canNewChat =
    !target.inDialog && commands.isCommandAvailable("thread.new", null);

  const canPalette =
    !target.inDialog && commands.isCommandAvailable("palette.open", null);

  const canFind = Boolean(desktop?.openWindowFind);

  const canBack =
    !target.inDialog && commands.isCommandAvailable("history.back", null);

  const canForward =
    !target.inDialog && commands.isCommandAvailable("history.forward", null);

  const canToggleSidebar =
    !target.inDialog && commands.isCommandAvailable("sidebar.toggle", null);

  const hasSelectionGroup = Boolean(target.selection || target.readableScope);
  const hasWorkspaceGroup = canNewChat || canPalette || canFind;

  return (
    <>
      {target.selection ? (
        <ContextMenuItem
          onSelect={() => {
            void copyToClipboardWithToast(target.selection);
          }}
        >
          <Icon name="Copy" />
          Copy
          <ContextMenuShortcut>{copyShortcut}</ContextMenuShortcut>
        </ContextMenuItem>
      ) : null}
      {target.readableScope ? (
        <ContextMenuItem
          onSelect={() => {
            if (target.readableScope?.isConnected) {
              document.getSelection()?.selectAllChildren(target.readableScope);
            }
          }}
        >
          <Icon name="AlignLeft" />
          Select all
        </ContextMenuItem>
      ) : null}
      {hasSelectionGroup && hasWorkspaceGroup ? <ContextMenuSeparator /> : null}
      {canNewChat ? (
        <ContextMenuItem
          onSelect={() => commands.runOutsideKeyboard("thread.new", null)}
        >
          <Icon name="MessageSquarePlus" />
          New chat
          {newChatShortcut ? (
            <ContextMenuShortcut>{newChatShortcut.label}</ContextMenuShortcut>
          ) : null}
        </ContextMenuItem>
      ) : null}
      {canPalette ? (
        <ContextMenuItem
          onSelect={() => commands.runOutsideKeyboard("palette.open", null)}
        >
          <Icon name="Search" />
          Command palette
          {paletteShortcut ? (
            <ContextMenuShortcut>{paletteShortcut.label}</ContextMenuShortcut>
          ) : null}
        </ContextMenuItem>
      ) : null}
      {canFind ? (
        <ContextMenuItem
          onSelect={() =>
            desktop?.openWindowFind?.({ topOffset: readWindowFindTopOffset() })
          }
        >
          <Icon name="Search" />
          Find in window
          {findShortcut ? (
            <ContextMenuShortcut>{findShortcut.label}</ContextMenuShortcut>
          ) : null}
        </ContextMenuItem>
      ) : null}
      {hasSelectionGroup || hasWorkspaceGroup ? <ContextMenuSeparator /> : null}
      {canBack ? (
        <ContextMenuItem
          onSelect={() => commands.runOutsideKeyboard("history.back", null)}
        >
          <Icon name="ArrowLeft" />
          Back
        </ContextMenuItem>
      ) : null}
      {canForward ? (
        <ContextMenuItem
          onSelect={() => commands.runOutsideKeyboard("history.forward", null)}
        >
          <Icon name="ArrowRight" />
          Forward
        </ContextMenuItem>
      ) : null}
      {canToggleSidebar ? (
        <ContextMenuItem
          onSelect={() => commands.runOutsideKeyboard("sidebar.toggle", null)}
        >
          <Icon name="PanelLeft" />
          Toggle sidebar
          {sidebarShortcut ? (
            <ContextMenuShortcut>{sidebarShortcut.label}</ContextMenuShortcut>
          ) : null}
        </ContextMenuItem>
      ) : null}
      {target.pageUrl ? (
        <ContextMenuItem
          onSelect={() => {
            if (target.pageUrl) {
              void copyToClipboardWithToast(target.pageUrl, {
                successMessage: "Link copied",
                errorMessage: "Failed to copy link",
              });
            }
          }}
        >
          <Icon name="Link" />
          Copy page link
        </ContextMenuItem>
      ) : null}
      <ContextMenuItem
        onSelect={() => {
          if (desktop?.reloadWindow) {
            desktop.reloadWindow();
          } else {
            window.location.reload();
          }
        }}
      >
        <Icon name="ArrowReloadHorizontal" />
        Reload
        {reloadShortcut ? (
          <ContextMenuShortcut>{reloadShortcut.label}</ContextMenuShortcut>
        ) : null}
      </ContextMenuItem>
    </>
  );
}

function contextMenuAriaLabel(target: MenuTarget): string {
  switch (target.kind) {
    case "surface":
      return "Omnyo actions";
    case "image":
      return "Image actions";
    case "video":
      return "Video actions";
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
          className={
            target.kind === "image" && target.inMediaViewer
              ? "z-[110]"
              : undefined
          }
        >
          {target.kind === "surface" ? (
            <SurfaceMenuItems target={target} />
          ) : target.kind === "image" ? (
            <ImageMenuItems
              target={target}
              routeNavigation={routeNavigation}
              openBesideLabel={openBesideLabel}
            />
          ) : target.kind === "video" ? (
            <VideoMenuItems target={target} />
          ) : (
            <LinkMenuItems
              target={target}
              routeNavigation={routeNavigation}
              openBesideLabel={openBesideLabel}
            />
          )}
        </ContextMenuContent>
      ) : null}
    </ContextMenu>
  );
}
