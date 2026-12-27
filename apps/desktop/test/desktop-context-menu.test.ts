import type {
  BrowserWindow,
  ContextMenuParams,
  MenuItemConstructorOptions,
  WebFrameMain,
} from "electron";
import { describe, expect, it, vi } from "vitest";
import {
  buildDesktopContextMenuTemplate,
  registerDesktopContextMenu,
  type DesktopContextMenuWebContents,
} from "../src/desktop-context-menu.js";

const popup = vi.fn();

const { writeClipboardText } = vi.hoisted(() => ({
  writeClipboardText: vi.fn(),
}));

vi.mock("electron", () => ({
  clipboard: {
    writeText: writeClipboardText,
  },
  Menu: {
    buildFromTemplate(template: MenuItemConstructorOptions[]) {
      return { popup, template };
    },
  },
}));

const DEFAULT_EDIT_FLAGS = {
  canUndo: false,
  canRedo: false,
  canCut: false,
  canCopy: false,
  canPaste: false,
  canDelete: false,
  canSelectAll: false,
  canEditRichly: false,
} satisfies ContextMenuParams["editFlags"];

const DEFAULT_MEDIA_FLAGS = {
  inError: false,
  isPaused: false,
  isMuted: false,
  hasAudio: false,
  isLooping: false,
  isControlsVisible: false,
  canToggleControls: false,
  canPrint: false,
  canSave: false,
  canShowPictureInPicture: false,
  isShowingPictureInPicture: false,
  canRotate: false,
  canLoop: false,
} satisfies ContextMenuParams["mediaFlags"];

interface FakeWebContents extends Pick<
  DesktopContextMenuWebContents,
  "replaceMisspelling" | "session"
> {
  addedDictionaryWords: string[];
  replacedMisspellings: string[];
  spellCheckerEnabledValues: boolean[];
  downloadedUrls: string[];
  copiedImagePositions: Array<{ x: number; y: number }>;
  destroyed: boolean;
  downloadURL(url: string): void;
  copyImageAt(x: number, y: number): void;
  isDestroyed(): boolean;
}

function createContextMenuParams(
  overrides: Partial<ContextMenuParams> = {},
): ContextMenuParams {
  return {
    x: 0,
    y: 0,
    frame: null,
    linkURL: "",
    linkText: "",
    pageURL: "",
    frameURL: "",
    srcURL: "",
    mediaType: "none",
    hasImageContents: false,
    isEditable: false,
    selectionText: "",
    titleText: "",
    altText: "",
    suggestedFilename: "",
    selectionRect: { x: 0, y: 0, width: 0, height: 0 },
    selectionStartOffset: 0,
    referrerPolicy: { policy: "default", url: "" },
    misspelledWord: "",
    dictionarySuggestions: [],
    frameCharset: "utf-8",
    formControlType: "none",
    spellcheckEnabled: false,
    menuSourceType: "mouse",
    mediaFlags: DEFAULT_MEDIA_FLAGS,
    editFlags: DEFAULT_EDIT_FLAGS,
    ...overrides,
  };
}

function createFakeWebContents(): FakeWebContents {
  const addedDictionaryWords: string[] = [];
  const replacedMisspellings: string[] = [];
  const spellCheckerEnabledValues: boolean[] = [];
  const downloadedUrls: string[] = [];
  const copiedImagePositions: Array<{ x: number; y: number }> = [];

  return {
    addedDictionaryWords,
    replacedMisspellings,
    spellCheckerEnabledValues,
    downloadedUrls,
    copiedImagePositions,
    destroyed: false,
    downloadURL(url) {
      downloadedUrls.push(url);
    },
    copyImageAt(x, y) {
      copiedImagePositions.push({ x, y });
    },
    isDestroyed() {
      return this.destroyed;
    },
    replaceMisspelling(text) {
      replacedMisspellings.push(text);
    },
    session: {
      addWordToSpellCheckerDictionary(word) {
        addedDictionaryWords.push(word);

        return true;
      },
      setSpellCheckerEnabled(enabled) {
        spellCheckerEnabledValues.push(enabled);
      },
    },
  };
}

function clickMenuItem(item: MenuItemConstructorOptions | undefined): void {
  item?.click?.(undefined as never, undefined as never, undefined as never);
}

describe("desktop context menu", () => {
  it("uses Electron's spelling result even when spellcheckEnabled is false", () => {
    const webContents = createFakeWebContents();

    const params = createContextMenuParams({
      formControlType: "input-text",
      isEditable: true,
      spellcheckEnabled: false,
      misspelledWord: "teh",
      dictionarySuggestions: ["the", "tech"],
    });

    const template = buildDesktopContextMenuTemplate({
      webContents,
      params,
    });

    expect(template[0]).toMatchObject({ label: "the" });
    expect(template[1]).toMatchObject({ label: "tech" });

    clickMenuItem(template[0]);

    expect(webContents.replacedMisspellings).toEqual(["the"]);
  });

  it("can add a misspelled word to the spellchecker dictionary", () => {
    const webContents = createFakeWebContents();

    const template = buildDesktopContextMenuTemplate({
      webContents,
      params: createContextMenuParams({
        isEditable: true,
        spellcheckEnabled: true,
        misspelledWord: "bbapp",
      }),
    });

    expect(template[0]).toMatchObject({
      label: "No Spelling Suggestions",
      enabled: false,
    });
    expect(template[1]).toMatchObject({
      label: 'Add "bbapp" to Dictionary',
    });

    clickMenuItem(template[1]);

    expect(webContents.addedDictionaryWords).toEqual(["bbapp"]);
  });

  it("shortens native spelling labels while keeping the original words for actions", () => {
    const webContents = createFakeWebContents();
    const misspelledWord = "t".repeat(100);
    const suggestion = "w".repeat(100);

    const template = buildDesktopContextMenuTemplate({
      webContents,
      params: createContextMenuParams({
        isEditable: true,
        misspelledWord,
        dictionarySuggestions: [suggestion],
      }),
    });

    expect(template[0]).toMatchObject({
      label: "w".repeat(39) + "…",
      toolTip: suggestion,
    });
    expect(template[1]).toMatchObject({
      label: "Add to Dictionary",
      accessibilityLabel: `Add "${misspelledWord}" to Dictionary`,
    });
    clickMenuItem(template[0]);
    clickMenuItem(template[1]);
    expect(webContents.replacedMisspellings).toEqual([suggestion]);
    expect(webContents.addedDictionaryWords).toEqual([misspelledWord]);
  });

  it("keeps standard edit actions in editable context menus", () => {
    const webContents = createFakeWebContents();

    const template = buildDesktopContextMenuTemplate({
      webContents,
      params: createContextMenuParams({
        isEditable: true,
        editFlags: {
          ...DEFAULT_EDIT_FLAGS,
          canCopy: true,
          canPaste: true,
          canSelectAll: true,
        },
      }),
    });

    expect(template).toEqual([
      { role: "undo", enabled: false },
      { role: "redo", enabled: false },
      { type: "separator" },
      { role: "cut", enabled: false },
      { role: "copy", enabled: true },
      { role: "paste", enabled: true },
      { role: "delete", enabled: false },
      { type: "separator" },
      { role: "selectAll", enabled: true },
    ]);
  });

  it("copies a link target", () => {
    const webContents = createFakeWebContents();

    const template = buildDesktopContextMenuTemplate({
      webContents,
      params: createContextMenuParams({
        linkURL: "https://example.com/device",
      }),
    });

    expect(template).toEqual([
      { label: "Copy Link", click: expect.any(Function) },
      { label: "Save Link As…", click: expect.any(Function) },
    ]);

    clickMenuItem(template[0]);

    expect(writeClipboardText).toHaveBeenCalledWith(
      "https://example.com/device",
    );
  });

  it("groups selected-text copy without adding Select All", () => {
    const webContents = createFakeWebContents();

    const template = buildDesktopContextMenuTemplate({
      webContents,
      params: createContextMenuParams({
        selectionText: "device authorization",
        editFlags: {
          ...DEFAULT_EDIT_FLAGS,
          canCopy: true,
          canSelectAll: true,
        },
      }),
    });

    expect(template).toEqual([{ role: "copy", enabled: true }]);
  });

  it("preserves selected-text copy for links without adding Select All", () => {
    const webContents = createFakeWebContents();

    const template = buildDesktopContextMenuTemplate({
      webContents,
      params: createContextMenuParams({
        linkURL: "https://example.com/device",
        selectionText: "device authorization",
        editFlags: {
          ...DEFAULT_EDIT_FLAGS,
          canCopy: true,
          canSelectAll: true,
        },
      }),
    });

    expect(template).toMatchObject([
      { label: "Copy Link" },
      { label: "Save Link As…" },
      { type: "separator" },
      { role: "copy", enabled: true },
    ]);
  });

  it("returns an empty template for inert content instead of a disabled Select All", () => {
    const webContents = createFakeWebContents();

    expect(
      buildDesktopContextMenuTemplate({
        webContents,
        params: createContextMenuParams(),
      }),
    ).toEqual([]);
  });

  it("handles app, dialog, panel, find-bar, auth, and logs modes explicitly", () => {
    const webContents = createFakeWebContents();
    const closeFallback = { label: "Close Window", click: vi.fn() };
    const findFallback = { label: "Close Find", click: vi.fn() };

    const nav = {
      canGoBack: () => true,
      canGoForward: () => false,
      goBack: vi.fn(),
      goForward: vi.fn(),
      reload: vi.fn(),
    };

    expect(
      buildDesktopContextMenuTemplate({
        mode: "app",
        webContents,
        params: createContextMenuParams({
          selectionText: "hello",
          editFlags: { ...DEFAULT_EDIT_FLAGS, canCopy: true },
        }),
      }),
    ).toEqual([]);

    expect(
      buildDesktopContextMenuTemplate({
        mode: "app",
        webContents,
        params: createContextMenuParams({
          pageURL: "data:text/html,error",
          selectionText: "log line",
          editFlags: { ...DEFAULT_EDIT_FLAGS, canCopy: true },
        }),
      }),
    ).toEqual([{ role: "copy", enabled: true }]);

    expect(
      buildDesktopContextMenuTemplate({
        mode: "app",
        webContents,
        params: createContextMenuParams({
          isEditable: true,
          editFlags: { ...DEFAULT_EDIT_FLAGS, canPaste: true },
        }),
      }).find((item) => item.role === "paste"),
    ).toMatchObject({ role: "paste", enabled: true });

    expect(
      buildDesktopContextMenuTemplate({
        mode: "dialog",
        webContents,
        fallback: closeFallback,
        params: createContextMenuParams(),
      }),
    ).toEqual([]);

    expect(
      buildDesktopContextMenuTemplate({
        mode: "panel",
        webContents,
        fallback: closeFallback,
        params: createContextMenuParams(),
      }),
    ).toEqual([]);

    expect(
      buildDesktopContextMenuTemplate({
        mode: "find-bar",
        webContents,
        fallback: findFallback,
        params: createContextMenuParams({
          editFlags: { ...DEFAULT_EDIT_FLAGS, canSelectAll: true },
        }),
      }),
    ).toEqual([findFallback]);

    expect(
      buildDesktopContextMenuTemplate({
        mode: "auth",
        webContents,
        pageNavigation: nav,
        fallback: closeFallback,
        params: createContextMenuParams(),
      }).map((item) => item.label ?? item.type),
    ).toEqual(["Back", "Forward", "Reload", "separator", "Close Window"]);

    expect(
      buildDesktopContextMenuTemplate({
        mode: "logs",
        webContents,
        fallback: closeFallback,
        params: createContextMenuParams({
          selectionText: "warn",
          editFlags: {
            ...DEFAULT_EDIT_FLAGS,
            canCopy: true,
            canSelectAll: true,
          },
        }),
      }),
    ).toEqual([
      { role: "copy", enabled: true },
      { role: "selectAll", enabled: true },
      { type: "separator" },
      closeFallback,
    ]);
  });

  it.each([
    ["audio", "Audio"],
    ["video", "Video"],
  ] as const)("saves and copies %s through its owner", (mediaType, label) => {
    const webContents = createFakeWebContents();
    const srcURL = "https://example.com/recording";

    const template = buildDesktopContextMenuTemplate({
      webContents,
      params: createContextMenuParams({
        mediaType,
        srcURL,
        mediaFlags: { ...DEFAULT_MEDIA_FLAGS, canSave: true },
      }),
    });

    expect(template.map((item) => item.label)).toEqual([
      `Save ${label} As…`,
      `Copy ${label} Address`,
    ]);
    clickMenuItem(template[0]);
    writeClipboardText.mockClear();
    clickMenuItem(template[1]);
    expect(webContents.downloadedUrls).toEqual([srcURL]);
    expect(writeClipboardText).toHaveBeenCalledWith(srcURL);
  });

  it.each([
    ["https://example.com/stream", false],
    ["file:///private/recording", true],
    ["blob:https://example.com/stream", true],
  ] as const)("respects media save restrictions on %s", (srcURL, canSave) => {
    const template = buildDesktopContextMenuTemplate({
      webContents: createFakeWebContents(),
      params: createContextMenuParams({
        mediaType: "video",
        srcURL,
        mediaFlags: { ...DEFAULT_MEDIA_FLAGS, canSave },
      }),
    });

    expect(template.map((item) => item.label)).toEqual(["Copy Video Address"]);
  });

  it("saves a generated private host image through its owning web contents and copies its image pixels", () => {
    const webContents = createFakeWebContents();

    const srcURL =
      "https://omnyo.example/api/v1/threads/thr_example/host-files/C%3A/outputs/generated%20image.png";

    const template = buildDesktopContextMenuTemplate({
      webContents,
      params: createContextMenuParams({
        mediaType: "image",
        hasImageContents: true,
        srcURL,
        x: 67,
        y: 89,
      }),
    });

    clickMenuItem(template.find((item) => item.label === "Save Image As…"));
    clickMenuItem(template.find((item) => item.label === "Copy Image"));

    expect(webContents.downloadedUrls).toEqual([srcURL]);
    expect(webContents.copiedImagePositions).toEqual([{ x: 67, y: 89 }]);
  });

  it("keeps image, link and selected-text actions available on a linked image", () => {
    const webContents = createFakeWebContents();

    const template = buildDesktopContextMenuTemplate({
      webContents,
      params: createContextMenuParams({
        mediaType: "image",
        hasImageContents: true,
        srcURL: "https://omnyo.example/generated.png",
        linkURL: "https://omnyo.example/generated-original.png",
        selectionText: "Generated result",
        editFlags: { ...DEFAULT_EDIT_FLAGS, canCopy: true, canSelectAll: true },
      }),
    });

    for (const label of [
      "Save Image As…",
      "Copy Image",
      "Copy Link",
      "Save Link As…",
    ])
      expect(template.find((item) => item.label === label)).toBeDefined();
    expect(template).toContainEqual({ role: "copy", enabled: true });
    expect(template.find((item) => item.role === "selectAll")).toBeUndefined();
    expect(template[0]?.type).not.toBe("separator");
    expect(template.at(-1)?.type).not.toBe("separator");
    expect(
      template.some(
        (item, index) =>
          item.type === "separator" &&
          template[index + 1]?.type === "separator",
      ),
    ).toBe(false);
  });

  it("passes the exact private linked file URL to the owning download path", () => {
    const webContents = createFakeWebContents();

    const linkURL =
      "https://omnyo.example/api/v1/environments/env_example/files/results/report%20final.pdf";

    const template = buildDesktopContextMenuTemplate({
      webContents,
      params: createContextMenuParams({ linkURL }),
    });

    clickMenuItem(template.find((item) => item.label === "Save Link As…"));

    expect(webContents.downloadedUrls).toEqual([linkURL]);
  });

  it.each([
    "data:image/png;base64,iVBORw0KGgo=",
    "blob:https://omnyo.example/3d87c94c-5e0c-4440-b751-c75906c90001",
  ])("saves a loaded image using the proven %s native URL path", (srcURL) => {
    const webContents = createFakeWebContents();

    const template = buildDesktopContextMenuTemplate({
      webContents,
      params: createContextMenuParams({
        mediaType: "image",
        hasImageContents: true,
        srcURL,
      }),
    });

    clickMenuItem(template.find((item) => item.label === "Save Image As…"));

    expect(webContents.downloadedUrls).toEqual([srcURL]);
  });

  it.each([
    "javascript:alert(1)",
    "file:///C:/private/generated.png",
    "omnyo://open/private-file",
    "data:text/html,<script>alert(1)</script>",
    "not a URL",
  ])("does not download an unsafe source %s", (srcURL) => {
    const webContents = createFakeWebContents();

    const template = buildDesktopContextMenuTemplate({
      webContents,
      params: createContextMenuParams({
        mediaType: "image",
        hasImageContents: true,
        srcURL,
        linkURL: srcURL,
      }),
    });

    expect(
      template.find((item) => item.label === "Save Image As…"),
    ).toBeUndefined();
    expect(
      template.find((item) => item.label === "Save Link As…"),
    ).toBeUndefined();
  });

  it.each([
    {
      mediaType: "image",
      hasImageContents: false,
      srcURL: "https://omnyo.example/broken.png",
    },
    { mediaType: "image", hasImageContents: true, srcURL: "" },
    {
      mediaType: "none",
      hasImageContents: false,
      srcURL: "https://omnyo.example/not-an-image",
    },
  ] satisfies Array<Partial<ContextMenuParams>>)(
    "does not offer image saves for unloaded media $srcURL",
    (params) => {
      const template = buildDesktopContextMenuTemplate({
        webContents: createFakeWebContents(),
        params: createContextMenuParams(params),
      });

      expect(
        template.find((item) => item.label === "Save Image As…"),
      ).toBeUndefined();
    },
  );

  it("ignores a stale image action after its owning web contents is destroyed", () => {
    const webContents = createFakeWebContents();

    const template = buildDesktopContextMenuTemplate({
      webContents,
      params: createContextMenuParams({
        mediaType: "image",
        hasImageContents: true,
        srcURL: "https://omnyo.example/generated.png",
      }),
    });

    const save = template.find((item) => item.label === "Save Image As…");
    const copy = template.find((item) => item.label === "Copy Image");
    expect(save).toBeDefined();
    expect(copy).toBeDefined();
    webContents.destroyed = true;

    clickMenuItem(save);
    clickMenuItem(copy);

    expect(webContents.downloadedUrls).toEqual([]);
    expect(webContents.copiedImagePositions).toEqual([]);
  });

  it("registers the native menu popup, omits frame for non-text clicks, and offsets keyboard triggers", async () => {
    popup.mockClear();

    const webContents = {
      ...createFakeWebContents(),
      on: vi.fn(),
    } satisfies DesktopContextMenuWebContents;

    const window = { id: 42 } as BrowserWindow;
    const frame = { name: "editor" } as WebFrameMain;
    registerDesktopContextMenu({
      webContents,
      window,
      getViewOffset: () => ({ x: 100, y: 40 }),
    });

    expect(webContents.spellCheckerEnabledValues).toEqual([]);

    const listener = webContents.on.mock.calls[0]?.[1];
    listener?.(
      undefined as never,
      createContextMenuParams({
        frame,
        selectionText: "selected",
        editFlags: { ...DEFAULT_EDIT_FLAGS, canCopy: true },
      }),
    );

    await Promise.resolve();

    expect(popup).toHaveBeenCalledExactlyOnceWith({ window, frame });

    listener?.(
      undefined as never,
      createContextMenuParams({
        frame,
        linkURL: "https://example.com/page",
        menuSourceType: "keyboard",
        x: 15,
        y: 25,
      }),
    );
    expect(popup).toHaveBeenLastCalledWith({ window, x: 115, y: 65 });

    listener?.(undefined as never, createContextMenuParams({ frame }));
    expect(popup).toHaveBeenCalledTimes(2);

    webContents.destroyed = true;
    listener?.(
      undefined as never,
      createContextMenuParams({ selectionText: "ignored" }),
    );
    expect(popup).toHaveBeenCalledTimes(2);
  });

  it("offers Open Link in New Tab and Open Link in External Browser for http(s) links only", () => {
    const webContents = createFakeWebContents();
    const openExternalUrl = vi.fn();
    const openLinkInNewTab = vi.fn();

    const httpTemplate = buildDesktopContextMenuTemplate({
      webContents,
      openExternalUrl,
      openLinkInNewTab,
      params: createContextMenuParams({
        linkURL: "https://example.com/docs",
      }),
    });

    expect(httpTemplate.map((item) => item.label)).toEqual([
      "Open Link in New Tab",
      "Open Link in External Browser",
      "Copy Link",
      "Save Link As…",
    ]);

    clickMenuItem(httpTemplate[0]);
    clickMenuItem(httpTemplate[1]);

    expect(openLinkInNewTab).toHaveBeenCalledWith("https://example.com/docs");
    expect(openExternalUrl).toHaveBeenCalledWith("https://example.com/docs");

    for (const nonWebUrl of [
      "https://",
      "mailto:test@example.com",
      "javascript:alert(1)",
      "file:///tmp/notes.md",
    ]) {
      const nonWebTemplate = buildDesktopContextMenuTemplate({
        webContents,
        openExternalUrl,
        openLinkInNewTab,
        params: createContextMenuParams({ linkURL: nonWebUrl }),
      });

      expect(
        nonWebTemplate.find((item) => item.label === "Open Link in New Tab"),
      ).toBeUndefined();
      expect(
        nonWebTemplate.find(
          (item) => item.label === "Open Link in External Browser",
        ),
      ).toBeUndefined();
      expect(
        nonWebTemplate.find((item) => item.label === "Copy Link"),
      ).toBeDefined();
    }
  });

  it("adds Copy Image Address for loaded images", () => {
    const webContents = createFakeWebContents();
    const srcURL = "https://omnyo.example/image.png";

    const template = buildDesktopContextMenuTemplate({
      webContents,
      params: createContextMenuParams({
        mediaType: "image",
        hasImageContents: true,
        srcURL,
      }),
    });

    const copyAddress = template.find(
      (item) => item.label === "Copy Image Address",
    );

    expect(copyAddress).toBeDefined();
    writeClipboardText.mockClear();
    clickMenuItem(copyAddress);
    expect(writeClipboardText).toHaveBeenCalledWith(srcURL);
  });

  it("adds Back, Forward, Reload, and page URL actions when pageNavigation is supplied", () => {
    const webContents = createFakeWebContents();
    const openExternalUrl = vi.fn();
    const goBack = vi.fn();
    const goForward = vi.fn();
    const reload = vi.fn();

    const template = buildDesktopContextMenuTemplate({
      webContents,
      openExternalUrl,
      pageNavigation: {
        canGoBack: () => true,
        canGoForward: () => false,
        goBack,
        goForward,
        reload,
      },
      params: createContextMenuParams({
        pageURL: "https://example.com/current",
      }),
    });

    expect(template).toMatchObject([
      { label: "Back", enabled: true },
      { label: "Forward", enabled: false },
      { label: "Reload" },
      { type: "separator" },
      { label: "Open Page in External Browser" },
      { label: "Copy Page URL" },
    ]);

    clickMenuItem(template.find((item) => item.label === "Back"));
    clickMenuItem(template.find((item) => item.label === "Reload"));
    clickMenuItem(
      template.find((item) => item.label === "Open Page in External Browser"),
    );
    writeClipboardText.mockClear();
    clickMenuItem(template.find((item) => item.label === "Copy Page URL"));

    expect(goBack).toHaveBeenCalledOnce();
    expect(reload).toHaveBeenCalledOnce();
    expect(openExternalUrl).toHaveBeenCalledWith("https://example.com/current");
    expect(writeClipboardText).toHaveBeenCalledWith(
      "https://example.com/current",
    );
  });
});
