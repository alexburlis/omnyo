import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { APP_OVERLAY_LAYER } from "../apps/app/src/components/ui/app-overlay-layers.ts";
import { overlayRegistry } from "../apps/app/tests/overlay-registry.mjs";
import {
  checkCoverage,
  collectOverlays,
  listOverlayFiles,
  scanOverlayFiles,
  sourceSites,
  fixtureExports,
} from "./lib/overlay-coverage.mjs";
import { layerClaims } from "./lib/overlay-layers.mjs";

const inventory = collectOverlays();

test("legacy exemptions are frozen at registry adoption", async () => {
  const snapshot = await readFile(
    new URL("./overlay-legacy.txt", import.meta.url),
    "utf8",
  );

  assert.equal(
    createHash("sha256")
      .update(snapshot.replaceAll("\r\n", "\n"))
      .digest("hex"),
    "663ba1c7b8f2e8125aa4d49c704d10fa45368836c9a5f496e89966dcd384badc",
    "Never add legacy exemptions. Review deletions before updating the checksum in this test.",
  );
});

test("every new overlay has a matching registered fixture", async () => {
  const read = (file) => readFile(new URL(file, import.meta.url), "utf8");
  const renderer = "../apps/app/tests/overlay-fixtures.jsx";
  const native = "../apps/desktop/test/overlay-native-fixtures.mjs";

  const [legacy, ui, desktop, { sites }] = await Promise.all([
    read("./overlay-legacy.txt"),
    read(renderer),
    read(native),
    inventory,
  ]);

  const fixtures = fixtureExports(ui, renderer);

  for (const [id, kind] of fixtureExports(desktop, native)) {
    assert.equal(kind, "flow", "Native fixtures must be async");
    assert.ok(!fixtures.has(id), "Duplicate fixture " + id);
    fixtures.set(id, "native");
  }

  checkCoverage({
    sites,
    legacy: legacy.trim().split(/\r?\n/u).filter(Boolean),
    registry: overlayRegistry,
    fixtures,
  });
});

test("tracks shared layers by owner, including the boundary between toasts and portals", () => {
  assert.deepEqual(APP_OVERLAY_LAYER, {
    secondaryPanel: 0,
    sidebarTrigger: 44,
    secondaryPanelFullPage: 45,
    compactSidebarTrigger: 46,
    mobileSidebarBackdrop: 47,
    mobileSidebarPanel: 48,
    toast: 49,
    sharedPortaledOverlay: 50,
  });

  assert.equal(
    layerClaims(
      'const style = { zIndex: APP_OVERLAY_LAYER.toast }; el.style.zIndex = "77";',
    ),
    "style z=APP_OVERLAY_LAYER.toast, module z=77",
  );
});

test("reversing a sheet and editor or moving a portal changes the inventory", () => {
  const view = (sheet, editor, target) => `
    function Sheet() { return <div className="z-10 focus:z-${sheet}" />; }
    function Editor() { return createPortal(<div className="z-[${editor}]" />, ${target}); }
  `;

  const claims = layerClaims(view(90, 95, "document.body"));
  assert.equal(
    claims,
    "Sheet z=90, Editor createPortal@document.body, Editor z=95",
  );
  assert.notEqual(layerClaims(view(95, 90, "document.body")), claims);
  assert.notEqual(layerClaims(view(90, 95, "header")), claims);
  assert.equal(layerClaims(view(90, 95, "document . body")), claims);
  assert.equal(
    layerClaims(".hint { z-index: 20; } .panel { z-index: 55; }", "styles.css"),
    ".panel z=55",
  );
});

test("recognizes low-level React and Radix portals through imports and local aliases", () => {
  assert.equal(
    layerClaims(`
      import { createPortal as mount } from "react-dom";
      import { Portal as Host } from "@radix-ui/react-portal";
      import * as Dialog from "@radix-ui/react-dialog";
      const Wrapper = Dialog.Portal;
      function Panel() {
        return mount(<Host><Dialog.Portal/><Wrapper container={root}/></Host>, root);
      }
    `),
    "Panel createPortal@root, Panel Host@body, Panel Dialog.Portal@body, Panel Wrapper@root",
  );
});

test("scopes portal claims to their lexical owners", () => {
  const source = `
    import { createPortal as mount } from "react-dom";
    function First() {
      const Local = mount;
      { const mount = other; mount(child, ignored); }
      return Local(child, dock);
    }
    function Hidden(mount) { mount(child, ignored); }
    function Last() { Local(child, ignored); return mount(child, body); }
  `;

  assert.equal(
    layerClaims(source),
    "First createPortal@dock, Last createPortal@body",
  );
});

test("recognizes browser top-layer activation with or without a method call", () => {
  assert.equal(
    layerClaims(
      '<button popovertarget="info">Open</button><div id="info" popover=""></div>',
      "page.html",
    ),
    "popovertarget, popover",
  );
  assert.equal(
    layerClaims(
      '<><button popoverTarget="info"/><div id="info" popover /></>; el.showPopover(); dialog.showModal();',
    ),
    "module popovertarget, module popover, module showPopover, module showModal",
  );
  assert.equal(layerClaims('const theme = { popover: "#ffffff" };'), "");
});

test("recognizes native views, windows and always-on-top requests", () => {
  assert.equal(
    layerClaims(`
      import { BrowserWindow as Window } from "electron";
      new Window({ alwaysOnTop: true });
      new electron.WebContentsView({});
      win.setAlwaysOnTop(true);
    `),
    "module BrowserWindow, module alwaysOnTop=true, module WebContentsView, module setAlwaysOnTop",
  );
});

test("global overlay layers require explicit review under DESIGN.md", async () => {
  const existing = {
    "apps/app/src/components/AppToasterView.tsx":
      "TOASTER_STYLE z=APP_OVERLAY_LAYER.toast",
    "apps/app/src/components/commands/AppCommandShortcutOverlay.tsx":
      "AppCommandShortcutOverlay createPortal@document.body, ShortcutBadges z=90, ShortcutSheet z=90, ShortcutSheet z=90, ShortcutEditorPopover z=95",
    "apps/app/src/components/layout/AppLayout.tsx":
      "SidebarTriggerOverlay z=APP_OVERLAY_LAYER.sidebarTrigger, SidebarTriggerOverlay z=isCompactViewport?APP_OVERLAY_LAYER.compactSidebarTrigger:APP_OVERLAY_LAYER.sidebarTrigger",
    "apps/app/src/components/layout/AppShellFrame.tsx": "AppShellFrame z=100",
    "apps/app/src/components/layout/BlockingOverlay.tsx":
      "BlockingOverlay z=60",
    "apps/app/src/components/layout/DesktopZoomIndicator.tsx":
      "DesktopZoomIndicator z=APP_OVERLAY_LAYER.sharedPortaledOverlay",
    "apps/app/src/components/onboarding/onboarding-intro.css":
      ".omnyo-intro z=50",
    "apps/app/src/components/plugin/PluginPanelRightPanelHost.tsx":
      "PluginPanelRightPanelHost.routedPage createPortal@togglePortalTarget",
    "apps/app/src/components/promptbox/ComposerPanels.tsx":
      "ComposerPanel createPortal@scope.target",
    "apps/app/src/components/promptbox/ComposerToolbar.tsx":
      "ComposerControl createPortal@target",
    "apps/app/src/components/promptbox/ComposerPopupHost.tsx":
      "AnchoredComposerPopup Portal@placementTarget.portalContainer, AnchoredComposerPopup z=APP_OVERLAY_LAYER.sharedPortaledOverlay",
    "apps/app/src/components/secondary-panel/CompactSecondaryPanelShelf.tsx":
      'setShelfLayerElevation z=String(elevated?APP_OVERLAY_LAYER.secondaryPanelFullPage:APP_OVERLAY_LAYER.secondaryPanel,), CompactSecondaryPanelShelf createPortal@portalTarget, CompactSecondaryPanelShelf z=state==="full"?APP_OVERLAY_LAYER.secondaryPanelFullPage:APP_OVERLAY_LAYER.secondaryPanel',
    "apps/app/src/components/secondary-panel/SecondaryPanelTabStrip.tsx":
      "SecondaryPanelTabStrip.dndTabs createPortal@document.body",
    "apps/app/src/components/storage/ArchiveStorageCleanupBannerHost.tsx":
      "ArchiveStorageCleanupBannerHost z=APP_OVERLAY_LAYER.sidebarTrigger",
    "apps/app/src/components/thread-companion/ThreadCompanions.tsx":
      "ThreadCompanionInstance createPortal@container",
    "apps/app/src/components/thread/timeline/TimelineSelectionMenu.tsx":
      "SELECTION_MENU_CONTENT_CLASS z=50, TimelineSelectionMenu PopoverPrimitive.Portal@body",
    "apps/app/src/components/ui/GlobalContextMenuHost.tsx":
      "GlobalContextMenuHost z=110",
    "apps/app/src/components/ui/markdown-code-fence-renderers.tsx":
      "CodeFenceRendererHost createPortal@entry.container",
    "apps/app/src/components/ui/route-navigation-indicator.tsx":
      "RouteNavigationIndicator z=100",
    "apps/app/src/components/ui/sidebar.tsx":
      "SidebarMobilePanel z=APP_OVERLAY_LAYER.mobileSidebarBackdrop, SidebarMobilePanel z=APP_OVERLAY_LAYER.mobileSidebarBackdrop, SidebarMobilePanel z=APP_OVERLAY_LAYER.mobileSidebarPanel",
    "apps/app/src/components/ui/theme.css":
      '[data-sidebar-sticky-stack]::before z=55, [data-sidebar-sticky-stack] [data-sidebar-sticky-tier="label"] z=60, [data-sidebar-sticky-stack] [data-sidebar-sticky-tier="project"] z=50',
    "apps/app/src/lib/iframe-drag-guard.tsx": "IframeDragGuardOverlay z=50",
    "apps/app/src/lib/omnyo-desktop.ts": "MACOS_WINDOW_NO_DRAG_CLASS z=50",
    "apps/app/src/lib/plugin-portal-retention.tsx":
      "createPluginPortal createPortal@container",
    "apps/app/src/lib/split-drag/splitDragSession.ts":
      "createGhost z=100, createOverlay z=90",
    "apps/app/src/lib/split-resize-snap.ts":
      "createGuide z=100, createGuide z=100",
    "apps/app/src/views/thread-detail/ThreadDetailPromptArea.tsx":
      "ThreadDetailPromptArea.sentMessageEditorPortal createPortal@hostElement",
    "apps/desktop/src/desktop-browser-view.ts":
      "createDesktopBrowserViewManager.createPopupWindow.popupWindow BrowserWindow, createDesktopBrowserViewManager.createTabView WebContentsView",
    "apps/desktop/src/desktop-dialog-window.ts":
      "createDesktopDialogWindow.window BrowserWindow",
    "apps/desktop/src/desktop-find-view.ts":
      "createFindBarView WebContentsView",
    "apps/desktop/src/desktop-toast-overlay-view.ts":
      "createToastOverlayView WebContentsView",
    "apps/desktop/src/macos-permission-guidance.ts":
      "createMacosPermissionGuidanceController.openSettingsWithGuidance.win BrowserWindow, createMacosPermissionGuidanceController.openSettingsWithGuidance.win alwaysOnTop=true, createMacosPermissionGuidanceController.openSettingsWithGuidance setAlwaysOnTop",
    "apps/desktop/src/macos-spotlight-panel.ts":
      "openMacosSpotlightPanel.win BrowserWindow, openMacosSpotlightPanel.handleProceed setAlwaysOnTop",
    "apps/desktop/src/main.ts":
      "openConnectSignIn.signInWindow BrowserWindow, checkLoopbackOutboxOnRemoteLoad BrowserWindow, loadLogViewerWindow.browserWindow BrowserWindow, runDesktopApp.browserWindowCreator.create BrowserWindow",
    "apps/web/src/blog/lightbox.tsx":
      "LightboxImage createPortal@document.body",
    "apps/web/src/home/macbook.css":
      ".mac-panel::before z=100, .mac-panel::after z=101, .mac-screen::after z=99",
    "apps/web/src/landing/site-chrome.css": ".site-nav z=50",
    "apps/web/src/landing/theme-toggle.css": ".theme-rim z=2147483647",
    "packages/shared-ui/src/components/ui/alert-dialog.tsx":
      "AlertDialogContent AlertDialogPortal@body",
    "packages/shared-ui/src/components/ui/context-menu.tsx":
      "ContextMenuPortal ContextMenuPrimitive.Portal@body, HtmlContextMenuSubContent ContextMenuPrimitive.Portal@body, HtmlContextMenuContent ContextMenuPrimitive.Portal@body",
    "packages/shared-ui/src/components/ui/dialog.tsx":
      "DialogContent DialogPrimitive.Portal@body",
    "packages/shared-ui/src/components/ui/drawer.tsx":
      "DrawerOverlay z=50, DrawerContent DrawerPortal@body, DrawerContent z=50",
    "packages/shared-ui/src/components/ui/dropdown-menu.tsx":
      "DropdownMenuContent DropdownMenuPrimitive.Portal@body, DropdownMenuPortal DropdownMenuPrimitive.Portal@body, DropdownMenuSubContent DropdownMenuPrimitive.Portal@body",
    "packages/shared-ui/src/components/ui/hover-card.tsx":
      "HoverCardContent HoverCardPrimitive.Portal@body",
    "packages/shared-ui/src/components/ui/image-lightbox.tsx":
      "ImageLightbox DialogPrimitive.Portal@document.body, ImageLightbox z=100",
    "packages/shared-ui/src/components/ui/inline-rename-editor.tsx":
      "InlineRenameEditor z=50, InlineRenameEditor PopoverPrimitive.Portal@body, InlineRenameEditor z=50",
    "packages/shared-ui/src/components/ui/menu-styles.ts":
      "menuContentClass z=70, menuContentClass z=50",
    "packages/shared-ui/src/components/ui/menubar.tsx":
      "MenubarPortal MenubarPrimitive.Portal@body, MenubarSubContent MenubarPrimitive.Portal@body, MenubarContent MenubarPrimitive.Portal@body",
    "packages/shared-ui/src/components/ui/popover.tsx":
      "PopoverContent PopoverPrimitive.Portal@body",
    "packages/shared-ui/src/components/ui/question-form.tsx":
      "QuestionForm createPortal@progressTarget",
    "packages/shared-ui/src/components/ui/responsive-overlay.tsx":
      "PersistentResponsiveDrawerShell createPortal@portalTarget, PersistentResponsiveDrawerShell z=50, PersistentResponsiveDrawerShell z=50",
    "packages/shared-ui/src/components/ui/select.tsx":
      "SelectContent.floating SelectPrimitive.Portal@body, SelectContent.floating z=50",
    "packages/shared-ui/src/components/ui/sheet.tsx":
      "SheetContent SheetPortal@body",
    "packages/shared-ui/src/components/ui/sidebar-row-classes.ts":
      "SIDEBAR_SECTION_DROP_TARGET_BASE_CLASS z=70",
    "packages/shared-ui/src/components/ui/sortable-motion.ts":
      "useSidebarSortable.style z=lifted?100:undefined",
    "packages/shared-ui/src/components/ui/surface-styles.ts":
      "FLOATING_PANEL_CLASS z=50, MODAL_OVERLAY_CLASS z=50, PANEL_CLASS z=50",
    "packages/shared-ui/src/components/ui/tooltip.tsx":
      "TooltipContent.TooltipContentComponent TooltipPrimitive.Portal@body, TooltipContent.TooltipContentComponent z=50",
    "packages/shared-ui/src/components/ui/video-preview.tsx":
      "VideoPreview showPopover, VideoPreview popover, VideoPreview z=100",
    "plugins/agent-annotations/page-script.ts":
      "installAgentAnnotations z=2147483647",
    "plugins/plugin-api-docs/src/wireframes.tsx":
      "PlacedChip z=50, MeasuredBadge z=50, RealComposerAnnotated z=50, StaticEmbeddedComposer z=60, StaticEmbeddedComposer z=60, StaticEmbeddedComposer z=60",
    "plugins/storage-retention/src/worktrees/sidebar.tsx":
      "SidebarStatus createPortal@mount.element",
    "plugins/tasks/editor/tasks-editor.tsx":
      "TasksEditor createPortal@document.body, TasksEditor z=50",
    "plugins/tasks/views/board/index.tsx": "BoardView z=50",
    "standalone-plugins/canvas/app.css": ".cnv-overlay-toast z=1000",
    "standalone-plugins/canvas/components/html-frame.tsx":
      "HtmlFrame z=2147483647",
    "standalone-plugins/chat-topics/app.css": ".ct-hint z=50",
    "standalone-plugins/chat-topics/app.tsx":
      "HoverHint createPortal@document.body",
    "standalone-plugins/self-improvement/app.tsx":
      "Overlay createPortal@document.body",
    "standalone-plugins/sentry/src/ui/project-setup.tsx":
      "SentryEditorSurface Dialog.Portal@body",
    "standalone-plugins/sentry/src/ui/style.css":
      ":where(.sentry-panel) .sentry-dialog z=50",
    "standalone-plugins/skill-discovery/app.css":
      ".sd-modal-backdrop z=50, .sd-modal-dialog z=50",
    "standalone-plugins/skill-discovery/pack-import-popover.tsx":
      "SkillPackImportOverlay Dialog.Portal@body",
  };

  assert.deepEqual(
    (await inventory).layers,
    existing,
    "Prefer a shared overlay. Review new global layers and remove retired claims under DESIGN.md.",
  );
});

test("inventory reuses exact analyses and rechecks edits, membership, parser changes and corruption", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "overlay-analysis-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const cacheFile = join(directory, "inventory.json");
  const calls = [];

  const scan = (files, key = "rules") =>
    scanOverlayFiles(files, {
      directory,
      cacheFile,
      key,
      analyze(source, file) {
        calls.push(file);

        return sourceSites(source, file);
      },
    });

  const a = "sheet.tsx";
  const b = "panel.css";
  const files = [a, b];
  await writeFile(join(directory, a), "const a = <dialog/>;");
  await writeFile(join(directory, b), ".modal { position:fixed; z-index:90; }");
  const cold = await scan(files);
  assert.equal(cold.sites.length, 2);
  assert.ok(cold.layers[b]);
  await utimes(cacheFile, 1, 1);
  const saved = await stat(cacheFile);
  assert.deepEqual(await scan(files), cold);
  assert.equal((await stat(cacheFile)).mtimeMs, saved.mtimeMs);
  assert.deepEqual(calls.sort(), files.slice().sort());
  calls.length = 0;
  await writeFile(join(directory, a), "const a = <button/>;");
  const edited = await scan(files);
  assert.notEqual((await stat(cacheFile)).mtimeMs, saved.mtimeMs);
  assert.deepEqual(calls, [a]);
  assert.deepEqual(edited, await scanOverlayFiles(files, { directory }));
  assert.deepEqual(await scan([a]), { layers: {}, sites: [] });
  calls.length = 0;
  assert.deepEqual(await scan(files), edited);
  assert.deepEqual(calls, [b]);
  calls.length = 0;
  assert.deepEqual(await scan(files, "new rules"), edited);
  assert.equal(calls.length, 2);
  const tampered = JSON.parse(await readFile(cacheFile, "utf8"));
  tampered.entries[b].sites = [];
  await writeFile(cacheFile, JSON.stringify(tampered));
  calls.length = 0;
  assert.deepEqual(await scan(files, "new rules"), edited);
  assert.equal(calls.length, 2);
  await assert.rejects(scan(["missing.ts"]), { code: "ENOENT" });
});

test("the overlay scan keeps new files and excludes unstaged deletions", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "overlay-files-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const app = join(cwd, "apps");
  await mkdir(app);
  const git = (...args) => execFileSync("git", args, { cwd, stdio: "pipe" });
  git("init", "-q");
  await writeFile(join(app, "removed.tsx"), "export {}");
  await writeFile(join(app, "kept.tsx"), "export {}");
  git("add", "apps");
  await rm(join(app, "removed.tsx"));
  await writeFile(join(app, "new.tsx"), "export {}");
  assert.deepEqual(await listOverlayFiles(cwd), [
    "apps/kept.tsx",
    "apps/new.tsx",
  ]);
});
