import {
  BrowserWindow,
  clipboard,
  Menu,
  type BaseWindow,
  type ContextMenuParams,
  type Event,
  type MenuItemConstructorOptions,
  type Session,
  type WebContents,
} from "electron";
import { desktopMenuLabel } from "./desktop-menu-label.js";

export interface DesktopContextMenuWebContents {
  on(
    eventName: "context-menu",
    listener: (event: Event, params: ContextMenuParams) => void,
  ): void;
  downloadURL(url: string): void;
  copyImageAt(x: number, y: number): void;
  isDestroyed(): boolean;
  replaceMisspelling(text: string): void;
  session: Pick<
    Session,
    "addWordToSpellCheckerDictionary" | "setSpellCheckerEnabled"
  >;
}

interface DesktopContextMenuSpellcheckContext {
  dictionarySuggestions: string[];
  misspelledWord: string;
}

export interface DesktopContextMenuPageNavigation {
  canGoBack: () => boolean;
  canGoForward: () => boolean;
  goBack: () => void;
  goForward: () => void;
  reload: () => void;
}

type DesktopContextMenuTemplateWebContents = Pick<
  DesktopContextMenuWebContents,
  | "replaceMisspelling"
  | "session"
  | "downloadURL"
  | "copyImageAt"
  | "isDestroyed"
>;

export type DesktopContextMenuMode =
  | "app"
  | "browser"
  | "find-bar"
  | "dialog"
  | "panel"
  | "auth"
  | "logs";

interface DesktopContextMenuOptions {
  mode?: DesktopContextMenuMode;
  openExternalUrl?: (url: string) => void;
  openLinkInNewTab?: (url: string) => void;
  pageNavigation?: DesktopContextMenuPageNavigation;
  fallback?: MenuItemConstructorOptions;
}

interface BuildDesktopContextMenuTemplateArgs extends DesktopContextMenuOptions {
  params: ContextMenuParams;
  webContents: DesktopContextMenuTemplateWebContents;
}

interface RegisterDesktopContextMenuArgs extends DesktopContextMenuOptions {
  window?: BaseWindow;
  webContents: DesktopContextMenuWebContents;
  getViewOffset?: () => { x: number; y: number };
}

const HTTP_OR_HTTPS_URL_PATTERN = /^https?:\/\//iu;

function isHttpOrHttpsUrl(url: string): boolean {
  return HTTP_OR_HTTPS_URL_PATTERN.test(url) && URL.canParse(url);
}

function pushSeparatorIfNeeded(template: MenuItemConstructorOptions[]): void {
  if (template.length === 0) {
    return;
  }

  if (template.at(-1)?.type === "separator") {
    return;
  }

  template.push({ type: "separator" });
}

function trimTrailingSeparator(
  template: MenuItemConstructorOptions[],
): MenuItemConstructorOptions[] {
  if (template.at(-1)?.type !== "separator") {
    return template;
  }

  return template.slice(0, -1);
}

function getSpellcheckContextFromParams(
  params: ContextMenuParams,
): DesktopContextMenuSpellcheckContext | null {
  if (!params.isEditable || params.misspelledWord.length === 0) {
    return null;
  }

  return {
    dictionarySuggestions: params.dictionarySuggestions,
    misspelledWord: params.misspelledWord,
  };
}

function canDownloadContextUrl(url: string, isImage: boolean): boolean {
  try {
    const { protocol } = new URL(url);

    return (
      protocol === "http:" ||
      protocol === "https:" ||
      (isImage &&
        (protocol === "blob:" ||
          (protocol === "data:" && /^data:image\//iu.test(url))))
    );
  } catch {
    return false;
  }
}

function buildEditableTemplate(
  params: ContextMenuParams,
  webContents: DesktopContextMenuTemplateWebContents,
): MenuItemConstructorOptions[] {
  const template: MenuItemConstructorOptions[] = [];
  const spellcheckContext = getSpellcheckContextFromParams(params);

  if (spellcheckContext !== null) {
    if (spellcheckContext.dictionarySuggestions.length > 0) {
      for (const suggestion of spellcheckContext.dictionarySuggestions) {
        template.push({
          ...desktopMenuLabel(suggestion),
          click: () => {
            if (!webContents.isDestroyed())
              webContents.replaceMisspelling(suggestion);
          },
        });
      }
    } else {
      template.push({
        label: "No Spelling Suggestions",
        enabled: false,
      });
    }

    template.push({
      ...desktopMenuLabel(
        `Add "${spellcheckContext.misspelledWord}" to Dictionary`,
        "Add to Dictionary",
      ),
      click: () => {
        if (webContents.isDestroyed()) return;
        webContents.session.addWordToSpellCheckerDictionary(
          spellcheckContext.misspelledWord,
        );
      },
    });
    pushSeparatorIfNeeded(template);
  }

  const { editFlags } = params;
  template.push(
    { role: "undo", enabled: editFlags.canUndo },
    { role: "redo", enabled: editFlags.canRedo },
    { type: "separator" },
    { role: "cut", enabled: editFlags.canCut },
    { role: "copy", enabled: editFlags.canCopy },
    { role: "paste", enabled: editFlags.canPaste },
    { role: "delete", enabled: editFlags.canDelete },
    { type: "separator" },
    { role: "selectAll", enabled: editFlags.canSelectAll },
  );

  return trimTrailingSeparator(template);
}

function appendPageNavigationItems(
  template: MenuItemConstructorOptions[],
  pageNavigation: DesktopContextMenuPageNavigation,
): void {
  template.push(
    {
      label: "Back",
      enabled: pageNavigation.canGoBack(),
      click: () => {
        pageNavigation.goBack();
      },
    },
    {
      label: "Forward",
      enabled: pageNavigation.canGoForward(),
      click: () => {
        pageNavigation.goForward();
      },
    },
    {
      label: "Reload",
      click: () => {
        pageNavigation.reload();
      },
    },
  );
}

export function buildDesktopContextMenuTemplate({
  mode = "browser",
  params,
  webContents,
  openExternalUrl,
  openLinkInNewTab,
  pageNavigation,
  fallback,
}: BuildDesktopContextMenuTemplateArgs): MenuItemConstructorOptions[] {
  const canCopy = params.selectionText.length > 0 && params.editFlags.canCopy;

  if (mode === "app") {
    if (params.isEditable) {
      return buildEditableTemplate(params, webContents);
    }

    if (params.pageURL.startsWith("data:") && canCopy) {
      return [{ role: "copy", enabled: true }];
    }

    return [];
  }

  if (mode === "panel") {
    return canCopy ? [{ role: "copy", enabled: true }] : [];
  }

  if (mode === "dialog") {
    if (params.isEditable) {
      return buildEditableTemplate(params, webContents);
    }

    return canCopy ? [{ role: "copy", enabled: true }] : [];
  }

  if (mode === "find-bar") {
    if (params.isEditable) {
      return buildEditableTemplate(params, webContents);
    }

    if (canCopy) {
      return [{ role: "copy", enabled: true }];
    }

    return fallback ? [fallback] : [];
  }

  if (mode === "auth") {
    if (params.isEditable) {
      return buildEditableTemplate(params, webContents);
    }

    if (canCopy) {
      return [{ role: "copy", enabled: true }];
    }

    const template: MenuItemConstructorOptions[] = [];

    if (pageNavigation) {
      appendPageNavigationItems(template, pageNavigation);
    }

    if (fallback) {
      pushSeparatorIfNeeded(template);
      template.push(fallback);
    }

    return trimTrailingSeparator(template);
  }

  if (mode === "logs") {
    if (params.isEditable) {
      return buildEditableTemplate(params, webContents);
    }

    const template: MenuItemConstructorOptions[] = [];

    if (canCopy) {
      template.push({ role: "copy", enabled: true });
    }

    if (params.editFlags.canSelectAll) {
      template.push({ role: "selectAll", enabled: true });
    }

    if (fallback) {
      pushSeparatorIfNeeded(template);
      template.push(fallback);
    }

    return trimTrailingSeparator(template);
  }

  if (params.isEditable) {
    return buildEditableTemplate(params, webContents);
  }

  const template: MenuItemConstructorOptions[] = [];
  const { mediaType, srcURL } = params;

  if (mediaType === "image" || mediaType === "audio" || mediaType === "video") {
    const isImage = mediaType === "image";
    const loadedImage = isImage && params.hasImageContents;
    const label = { image: "Image", video: "Video", audio: "Audio" }[mediaType];

    if (
      (isImage ? loadedImage : params.mediaFlags.canSave) &&
      canDownloadContextUrl(srcURL, isImage)
    ) {
      template.push({
        label: `Save ${label} As…`,
        click: () => {
          if (!webContents.isDestroyed()) webContents.downloadURL(srcURL);
        },
      });
    }

    if (loadedImage) {
      template.push({
        label: "Copy Image",
        click: () => {
          if (!webContents.isDestroyed())
            webContents.copyImageAt(params.x, params.y);
        },
      });
    }

    if (srcURL.length > 0) {
      template.push({
        label: `Copy ${label} Address`,
        click: () => clipboard.writeText(srcURL),
      });
    }

    pushSeparatorIfNeeded(template);
  }

  if (params.linkURL.length > 0) {
    if (openLinkInNewTab && isHttpOrHttpsUrl(params.linkURL)) {
      template.push({
        label: "Open Link in New Tab",
        click: () => {
          openLinkInNewTab(params.linkURL);
        },
      });
    }

    if (openExternalUrl && isHttpOrHttpsUrl(params.linkURL)) {
      template.push({
        label: "Open Link in External Browser",
        click: () => {
          openExternalUrl(params.linkURL);
        },
      });
    }

    template.push({
      label: "Copy Link",
      click: () => {
        clipboard.writeText(params.linkURL);
      },
    });

    if (canDownloadContextUrl(params.linkURL, false)) {
      template.push({
        label: "Save Link As…",
        click: () => {
          if (!webContents.isDestroyed()) {
            webContents.downloadURL(params.linkURL);
          }
        },
      });
    }

    pushSeparatorIfNeeded(template);
  }

  if (pageNavigation && template.length === 0 && !canCopy) {
    appendPageNavigationItems(template, pageNavigation);

    if (params.pageURL.length > 0 && isHttpOrHttpsUrl(params.pageURL)) {
      pushSeparatorIfNeeded(template);

      if (openExternalUrl) {
        template.push({
          label: "Open Page in External Browser",
          click: () => {
            openExternalUrl(params.pageURL);
          },
        });
      }

      template.push({
        label: "Copy Page URL",
        click: () => {
          clipboard.writeText(params.pageURL);
        },
      });
    }

    pushSeparatorIfNeeded(template);
  }

  if (canCopy) {
    template.push({ role: "copy", enabled: true });
  }

  if (template.length === 0) {
    return fallback ? [fallback] : [];
  }

  return trimTrailingSeparator(template);
}

function isElectronWebContents(
  webContents: DesktopContextMenuWebContents,
): webContents is WebContents {
  return "id" in webContents && typeof webContents.id === "number";
}

export function registerDesktopContextMenu({
  window,
  webContents,
  getViewOffset,
  ...options
}: RegisterDesktopContextMenuArgs): void {
  webContents.on("context-menu", (_event, params) => {
    if (webContents.isDestroyed()) return;

    const template = buildDesktopContextMenuTemplate({
      webContents,
      params,
      ...options,
    });

    if (template.length === 0) return;

    const popupWindow =
      window ??
      (typeof BrowserWindow?.fromWebContents === "function" &&
      isElectronWebContents(webContents)
        ? (BrowserWindow.fromWebContents(webContents) ?? undefined)
        : undefined);

    const includeFrame = params.isEditable || params.selectionText.length > 0;

    const position =
      params.menuSourceType === "keyboard"
        ? (() => {
            const offset = getViewOffset?.() ?? { x: 0, y: 0 };

            return {
              x: Math.max(0, Math.round(offset.x + params.x)),
              y: Math.max(0, Math.round(offset.y + params.y)),
            };
          })()
        : {};

    Menu.buildFromTemplate(template).popup({
      window: popupWindow,
      ...(includeFrame && params.frame ? { frame: params.frame } : {}),
      ...position,
    });
  });
}

export function registerAuxiliaryWindowContextMenu(
  window: BrowserWindow,
  options: Pick<DesktopContextMenuOptions, "mode" | "pageNavigation"> = {},
): void {
  registerDesktopContextMenu({
    window,
    webContents: window.webContents,
    mode: options.mode ?? "dialog",
    pageNavigation: options.pageNavigation,
    fallback: {
      label: "Close Window",
      click: () => {
        if (!window.isDestroyed()) window.close();
      },
    },
  });
}
