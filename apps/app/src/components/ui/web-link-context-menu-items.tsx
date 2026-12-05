import {
  ContextMenuItem,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "@omnyo/shared-ui/context-menu";
import { Icon } from "@omnyo/shared-ui/icon";
import { appToast } from "@/components/ui/app-toast";
import { copyToClipboardWithToast } from "@/lib/clipboard";
import {
  linkOpenBehaviorFromPreference,
  preferenceFromLinkOpenBehavior,
  useOpenLinksInAppBrowserPreference,
  type LinkOpenBehavior,
} from "@/lib/in-app-browser-link-preference";
import { isDesktopBrowserAvailable } from "@/lib/omnyo-desktop";
import { openUrlInExternalBrowser } from "@/lib/url-open-routing";

export interface WebLinkContextMenuItemsProps {
  url: string;
  onOpenExternal?: () => void;
  onOpenInAppBrowser?: (() => void) | null;
  onCopyUrl?: () => void;
  copyLabel?: string;
  showOpenInAppBrowser?: boolean;
  showPreferenceSubmenu?: boolean;
}

export function applyLinkOpenPreferenceChange(
  openInAppBrowser: boolean,
  setOpenLinksInAppBrowser: (value: boolean) => void,
): void {
  setOpenLinksInAppBrowser(openInAppBrowser);
  appToast.success(
    openInAppBrowser
      ? "Web links will open in the in-app browser"
      : "Web links will open in your external browser",
  );
}

export function WebLinkContextMenuItems({
  url,
  onOpenExternal,
  onOpenInAppBrowser = null,
  onCopyUrl,
  copyLabel = "Copy link",
  showOpenInAppBrowser,
  showPreferenceSubmenu,
}: WebLinkContextMenuItemsProps) {
  const [openLinksInAppBrowser, setOpenLinksInAppBrowser] =
    useOpenLinksInAppBrowserPreference();

  const desktopBrowserAvailable = isDesktopBrowserAvailable();

  const canOpenInAppBrowser =
    (showOpenInAppBrowser ?? desktopBrowserAvailable) &&
    onOpenInAppBrowser !== null;

  const shouldShowPreferenceSubmenu =
    showPreferenceSubmenu ?? desktopBrowserAvailable;

  const handleOpenExternal = () => {
    if (onOpenExternal) {
      onOpenExternal();

      return;
    }

    openUrlInExternalBrowser(url);
  };

  const handleCopyUrl = () => {
    if (onCopyUrl) {
      onCopyUrl();

      return;
    }

    void copyToClipboardWithToast(url, {
      successMessage: "Link copied",
      errorMessage: "Failed to copy link",
    });
  };

  const handleBehaviorChange = (value: string) => {
    if (value !== "in-app" && value !== "external") {
      return;
    }

    applyLinkOpenPreferenceChange(
      preferenceFromLinkOpenBehavior(value as LinkOpenBehavior),
      setOpenLinksInAppBrowser,
    );
  };

  return (
    <>
      <ContextMenuItem onSelect={handleOpenExternal}>
        <Icon name="ExternalLink" className="size-4" />
        Open in external browser
      </ContextMenuItem>

      {canOpenInAppBrowser ? (
        <ContextMenuItem onSelect={onOpenInAppBrowser}>
          <Icon name="Browser" className="size-4" />
          Open in in-app browser
        </ContextMenuItem>
      ) : null}

      <ContextMenuItem onSelect={handleCopyUrl}>
        <Icon name="Copy" className="size-4" />
        {copyLabel}
      </ContextMenuItem>

      {shouldShowPreferenceSubmenu ? (
        <>
          <ContextMenuSeparator />
          <ContextMenuSub>
            <ContextMenuSubTrigger>
              <Icon name="Settings" className="size-4" />
              Always open links in
            </ContextMenuSubTrigger>
            <ContextMenuSubContent className="w-48">
              <ContextMenuRadioGroup
                value={linkOpenBehaviorFromPreference(openLinksInAppBrowser)}
                onValueChange={handleBehaviorChange}
              >
                <ContextMenuRadioItem value="in-app">
                  In-app browser
                </ContextMenuRadioItem>
                <ContextMenuRadioItem value="external">
                  External browser
                </ContextMenuRadioItem>
              </ContextMenuRadioGroup>
            </ContextMenuSubContent>
          </ContextMenuSub>
        </>
      ) : null}
    </>
  );
}
