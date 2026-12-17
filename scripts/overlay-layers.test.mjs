import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));

function layerClaims(source) {
  const values = [];

  const claims =
    /(?:\bz-\[?|\b(?:z-index|zIndex)["']?\s*[:=]\s*["']?)(\d+)\b|\.(?:showPopover|togglePopover|showModal)\s*\(|\bpopover\s*=\s*["'](?:auto|manual|hint)["']/gu;

  for (const match of source.matchAll(claims)) {
    if (!match[1]) values.push("top");
    else if (Number(match[1]) >= 50) values.push(match[1]);
  }

  for (const match of source.matchAll(
    /\bnew\s+(BrowserWindow|WebContentsView)\s*\(|\b(createPortal|setAlwaysOnTop)\s*\(/gu,
  )) {
    values.push(match[1] ?? match[2]);
  }

  return values
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }))
    .join(" ");
}

async function currentClaims() {
  const { stdout } = await promisify(execFile)(
    "git",
    [
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
      "--",
      "apps",
      "packages",
      "plugins",
      "standalone-plugins",
      "examples",
    ],
    { cwd: root, maxBuffer: 8 * 1024 * 1024 },
  );

  const files = stdout
    .split("\0")
    .filter(
      (file) =>
        /\.(?:[cm]?[jt]sx?|s?css|html?|astro|svelte|vue)$/u.test(file) &&
        !/(?:^|\/)(?:__tests__|__fixtures__|test|tests|fixtures|node_modules|dist|build|generated|bundled-types)\/|\.(?:stories|test|spec|bench|gen|generated|d)\./u.test(
          file,
        ),
    )
    .sort();

  const result = {};

  for (let i = 0; i < files.length; i += 48) {
    await Promise.all(
      files.slice(i, i + 48).map(async (file) => {
        const claims = layerClaims(await readFile(join(root, file), "utf8"));

        if (claims) result[file] = claims;
      }),
    );
  }

  return Object.fromEntries(
    Object.entries(result).sort(([a], [b]) => a.localeCompare(b)),
  );
}

test("recognizes Tailwind, inline styles, CSS and browser top-layer APIs", () => {
  assert.equal(
    layerClaims(
      "new BrowserWindow({}); new WebContentsView({}); node.createPortal(item, root); win.setAlwaysOnTop(true)",
    ),
    "BrowserWindow createPortal setAlwaysOnTop WebContentsView",
  );
  assert.equal(
    layerClaims(
      'z-10 focus:z-50 z-[102] zIndex: 60; z-index: 110; el.style.zIndex = "77"',
    ),
    "50 60 77 102 110",
  );
  assert.equal(
    layerClaims('<div popover="manual"/> el.showPopover() dialog.showModal()'),
    "top top top",
  );
});

test("global overlay layers require explicit review under DESIGN.md", async () => {
  const existing = {
    "apps/app/src/components/commands/AppCommandShortcutOverlay.tsx":
      "90 90 90 95 createPortal",
    "apps/app/src/components/layout/AppShellFrame.tsx": "100",
    "apps/app/src/components/layout/BlockingOverlay.tsx": "60",
    "apps/app/src/components/onboarding/onboarding-intro.css": "50",
    "apps/app/src/components/plugin/PluginPanelRightPanelHost.tsx":
      "createPortal",
    "apps/app/src/components/promptbox/dock/NewChatDock.tsx": "createPortal",
    "apps/app/src/components/secondary-panel/CompactSecondaryPanelShelf.tsx":
      "createPortal",
    "apps/app/src/components/secondary-panel/SecondaryPanelTabStrip.tsx":
      "createPortal",
    "apps/app/src/components/thread-companion/ThreadCompanions.tsx":
      "createPortal",
    "apps/app/src/components/thread/timeline/TimelineSelectionMenu.tsx": "50",
    "apps/app/src/components/ui/image-lightbox.tsx": "50 50 createPortal",
    "apps/app/src/components/ui/markdown-code-fence-renderers.tsx":
      "createPortal",
    "apps/app/src/components/ui/route-navigation-indicator.tsx": "100",
    "apps/app/src/components/ui/theme.css": "50 55 60",
    "apps/app/src/lib/iframe-drag-guard.tsx": "50",
    "apps/app/src/lib/omnyo-desktop.ts": "50",
    "apps/app/src/lib/plugin-portal-retention.tsx": "createPortal",
    "apps/app/src/lib/split-drag/splitDragSession.ts": "90 100",
    "apps/app/src/lib/split-resize-snap.ts": "100 100",
    "apps/app/src/views/thread-detail/ThreadDetailPromptArea.tsx":
      "createPortal",
    "apps/desktop/src/desktop-browser-view.ts": "BrowserWindow WebContentsView",
    "apps/desktop/src/desktop-dialog-window.ts": "BrowserWindow",
    "apps/desktop/src/desktop-find-view.ts": "WebContentsView",
    "apps/desktop/src/macos-permission-guidance.ts":
      "BrowserWindow setAlwaysOnTop",
    "apps/desktop/src/main.ts":
      "BrowserWindow BrowserWindow BrowserWindow BrowserWindow",
    "apps/web/src/blog/lightbox.tsx": "createPortal",
    "apps/web/src/home/macbook.css": "99 100 101",
    "apps/web/src/landing/site-chrome.css": "50",
    "apps/web/src/landing/theme-toggle.css": "2147483647",
    "packages/shared-ui/src/components/ui/alert-dialog.tsx": "50 50",
    "packages/shared-ui/src/components/ui/context-menu.tsx": "70",
    "packages/shared-ui/src/components/ui/dialog.tsx": "50 50",
    "packages/shared-ui/src/components/ui/drawer.tsx": "50 50",
    "packages/shared-ui/src/components/ui/dropdown-menu.tsx": "50 50",
    "packages/shared-ui/src/components/ui/hover-card.tsx": "50",
    "packages/shared-ui/src/components/ui/inline-rename-editor.tsx": "50 50",
    "packages/shared-ui/src/components/ui/menubar.tsx": "50 50",
    "packages/shared-ui/src/components/ui/popover.tsx": "50",
    "packages/shared-ui/src/components/ui/question-form.tsx": "createPortal",
    "packages/shared-ui/src/components/ui/responsive-overlay.tsx":
      "50 50 createPortal",
    "packages/shared-ui/src/components/ui/select.tsx": "50",
    "packages/shared-ui/src/components/ui/sheet.tsx": "50 50",
    "packages/shared-ui/src/components/ui/sidebar-row-classes.ts": "70",
    "packages/shared-ui/src/components/ui/tooltip.tsx": "50",
    "plugins/agent-annotations/page-script.ts": "2147483647",
    "plugins/plugin-api-docs/src/wireframes.tsx": "50 50 50 60 60 60",
    "plugins/storage-retention/src/worktrees/sidebar.tsx":
      "createPortal createPortal",
    "plugins/storage-retention/src/worktrees/style.css": "100",
    "plugins/tasks/editor/tasks-editor.tsx": "50",
    "plugins/tasks/views/board/index.tsx": "50",
    "plugins/tasks/views/detail/attachments.tsx": "50",
    "plugins/voice-mode/app.tsx": "50",
    "standalone-plugins/canvas/app.css": "51 1000 1000",
    "standalone-plugins/canvas/components/fullscreen.tsx": "createPortal",
    "standalone-plugins/canvas/components/html-frame.tsx": "2147483647",
    "standalone-plugins/canvas/project.css": "100",
    "standalone-plugins/chat-topics/app.css": "50 50",
    "standalone-plugins/chat-topics/app.tsx": "createPortal",
    "standalone-plugins/chat-topics/components/feed.tsx": "createPortal",
    "standalone-plugins/chat-topics/components/hint.tsx": "top top",
    "standalone-plugins/chat-topics/components/task-manager.tsx": "top top",
    "standalone-plugins/glance/components/companion.tsx": "50 createPortal",
    "standalone-plugins/self-improvement/app.css": "2147483646",
    "standalone-plugins/self-improvement/app.tsx": "createPortal",
    "standalone-plugins/sentry/src/ui/style.css": "61",
    "standalone-plugins/skill-discovery/app.css": "50",
    "standalone-plugins/skill-discovery/pack-import-popover.tsx":
      "createPortal",
    "standalone-plugins/workspace-github/components/workbench.tsx": "50",
  };

  assert.deepEqual(
    await currentClaims(),
    existing,
    "Prefer a shared overlay. Review new global layers and remove retired claims under DESIGN.md.",
  );
});
