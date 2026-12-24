import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { expect, it } from "vitest";

const provedRoots = {
  "apps/app/src/components/git-diff/GitDiffCardHeader.tsx": 1,
  "apps/app/src/components/layout/AccountContextMenu.tsx": 1,
  "apps/app/src/components/layout/AppBreadcrumbs.tsx": 2,
  "apps/app/src/components/layout/PaneScopeChip.tsx": 1,
  "apps/app/src/components/layout/WindowRightPanelToggle.tsx": 1,
  "apps/app/src/components/notifications/NotificationCenter.tsx": 1,
  "apps/app/src/components/pickers/ModelFavoritesBar.tsx": 5,
  "apps/app/src/components/pickers/ModelPickerMatrix.tsx": 1,
  "apps/app/src/components/plugin/ExperimentalFileLink.tsx": 1,
  "apps/app/src/components/plugin/PluginSidebarEntry.tsx": 1,
  "apps/app/src/components/plugin/PluginSidebarFooterItems.tsx": 1,
  "apps/app/src/components/promptbox/AttachmentImageMenu.tsx": 1,
  "apps/app/src/components/promptbox/AttachmentPreview.tsx": 1,
  "apps/app/src/components/promptbox/ComposerSendMenu.tsx": 1,
  "apps/app/src/components/promptbox/ComposerToolbar.tsx": 1,
  "apps/app/src/components/promptbox/banner/QueuedMessagesList.tsx": 1,
  "apps/app/src/components/promptbox/banner/ThreadBackgroundCommandsCard.tsx": 2,
  "apps/app/src/components/promptbox/dock/NewChatDock.tsx": 1,
  "apps/app/src/components/secondary-panel/BrowserNewTabScreen.tsx": 1,
  "apps/app/src/components/secondary-panel/FilePreviewChrome.tsx": 1,
  "apps/app/src/components/secondary-panel/NewTabFileSearch.tsx": 2,
  "apps/app/src/components/secondary-panel/SecondaryPanelTabStrip.tsx": 1,
  "apps/app/src/components/secondary-panel/info/info-list.tsx": 1,
  "apps/app/src/components/sidebar/RailSpaceTile.tsx": 1,
  "apps/app/src/components/sidebar/RailToolsLauncher.tsx": 2,
  "apps/app/src/components/sidebar/SectionSidebar.tsx": 2,
  "apps/app/src/components/sidebar/SidebarChrome.tsx": 1,
  "apps/app/src/components/sidebar/SidebarHistoryNavigationControls.tsx": 1,
  "apps/app/src/components/sidebar/SidebarListHeader.tsx": 1,
  "apps/app/src/components/sidebar/SidebarPluginAttentionGlyph.tsx": 1,
  "apps/app/src/components/sidebar/SidebarUpdatesBadge.tsx": 2,
  "apps/app/src/components/thread/ThreadActionsMenu.tsx": 1,
  "apps/app/src/components/thread/ThreadWorkspaceOpenButton.tsx": 1,
  "apps/app/src/components/thread/WorkspaceChangesList.tsx": 1,
  "apps/app/src/components/thread/terminal/ThreadTerminalView.tsx": 1,
  "apps/app/src/components/thread/timeline/ChildActivityRow.tsx": 1,
  "apps/app/src/components/thread/timeline/ConversationAttachments.tsx": 2,
  "apps/app/src/components/thread/timeline/PreviewActivityRow.tsx": 1,
  "apps/app/src/components/thread/timeline/TerminalOutputBlock.tsx": 1,
  "apps/app/src/components/thread/timeline/TimelineCodeBlock.tsx": 1,
  "apps/app/src/components/thread/timeline/ToolCallDetailBlock.tsx": 1,
  "apps/app/src/components/thread/timeline/TurnGitPill.tsx": 3,
  "apps/app/src/components/thread/timeline/message-actions.tsx": 1,
  "apps/app/src/components/thread/toc/ThreadTableOfContents.tsx": 1,
  "apps/app/src/components/ui/GlobalContextMenuHost.tsx": 1,
  "apps/app/src/components/ui/copy-button.tsx": 1,
  "apps/app/src/components/ui/markdown-preview.tsx": 3,
  "apps/app/src/components/ui/sidebar.tsx": 1,
  "apps/app/src/views/NeedsYouPage.tsx": 1,
  "apps/app/src/views/RootComposeStartingChats.tsx": 1,
  "apps/app/src/views/home-orientation/HomeOrientation.tsx": 1,
  "apps/app/src/views/thread-detail/PaneHeaderContextMenu.tsx": 1,
  "apps/app/src/views/thread-detail/ThreadDetailHeader.tsx": 2,
  "plugins/docs/app.tsx": 2,
  "plugins/git/FileRow.tsx": 1,
  "plugins/inline-vis/preview-menu.tsx": 1,
  "plugins/monaco-editor/components/FileTreePanel.tsx": 2,
  "plugins/tasks/views/list/property-menus.tsx": 1,
  "plugins/tasks/views/work/list.tsx": 1,
  "plugins/tasks/views/work/slip.tsx": 1,
  "standalone-plugins/canvas/components/project-board-row.tsx": 1,
  "standalone-plugins/canvas/components/project.tsx": 2,
  "standalone-plugins/chat-topics/components/chat-group-row.tsx": 1,
  "standalone-plugins/chat-topics/components/inbox-view-menu.tsx": 1,
  "standalone-plugins/chat-topics/components/project-items.tsx": 1,
  "standalone-plugins/chat-topics/components/task-manager.tsx": 1,
  "standalone-plugins/state-machines/src/ui/graph/Canvas.tsx": 1,
};

function collectsNativeMenu(attributes: ts.JsxAttributes): boolean {
  return !attributes.properties.some(
    (attribute) =>
      ts.isJsxAttribute(attribute) &&
      attribute.name.getText() === "nativeMenu" &&
      attribute.initializer &&
      ts.isJsxExpression(attribute.initializer) &&
      attribute.initializer.expression?.kind === ts.SyntaxKind.FalseKeyword,
  );
}

it("accounts for every in-tree shared context menu or its explicit HTML opt-out", () => {
  const root = resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../../../../..",
  );

  const files = execFileSync(
    "git",
    [
      "ls-files",
      "--cached",
      "--others",
      "--exclude-standard",
      "-z",
      "--",
      "apps/app/src",
      "plugins",
      "standalone-plugins",
    ],
    { cwd: root, encoding: "utf8" },
  ).split("\0");

  const actual = new Map<string, number>();

  for (const file of files) {
    if (
      !file.endsWith(".tsx") ||
      /\.(?:test|stories)\.tsx$/.test(file) ||
      !existsSync(join(root, file))
    )
      continue;

    const text = readFileSync(join(root, file), "utf8");

    if (!text.includes("ContextMenu")) continue;

    const source = ts.createSourceFile(
      file,
      text,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX,
    );

    const roots = new Set<string>();

    for (const statement of source.statements) {
      if (
        !ts.isImportDeclaration(statement) ||
        !ts.isStringLiteral(statement.moduleSpecifier) ||
        !/^(?:@omnyo\/shared-ui\/|@\/components\/ui\/)(?:responsive-)?context-menu(?:\.js)?$/.test(
          statement.moduleSpecifier.text,
        )
      )
        continue;

      const bindings = statement.importClause?.namedBindings;

      if (!bindings || !ts.isNamedImports(bindings)) continue;

      for (const binding of bindings.elements) {
        const imported = binding.propertyName?.text ?? binding.name.text;

        if (
          imported === "ContextMenu" ||
          imported === "ResponsiveContextMenu"
        ) {
          roots.add(binding.name.text);
        }
      }
    }

    if (!roots.size) continue;

    function visit(node: ts.Node) {
      if (
        (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
        roots.has(node.tagName.getText(source)) &&
        collectsNativeMenu(node.attributes)
      ) {
        actual.set(file, (actual.get(file) ?? 0) + 1);
      }

      ts.forEachChild(node, visit);
    }

    visit(source);
  }

  expect(Object.fromEntries(actual)).toEqual(provedRoots);
});

it("disallows direct @radix-ui/react-context-menu imports outside shared-ui and plugin shims", () => {
  const root = resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../../../../..",
  );

  const files = execFileSync(
    "git",
    [
      "ls-files",
      "--cached",
      "--others",
      "--exclude-standard",
      "-z",
      "--",
      "apps/app/src",
      "plugins",
      "standalone-plugins",
    ],
    { cwd: root, encoding: "utf8" },
  ).split("\0");

  const directImports: string[] = [];

  for (const file of files) {
    if (
      !/\.(?:ts|tsx)$/.test(file) ||
      /\.(?:test|stories)\.(?:ts|tsx)$/.test(file) ||
      file === "apps/app/src/lib/plugin-frontend.ts" ||
      !existsSync(join(root, file))
    ) {
      continue;
    }

    const text = readFileSync(join(root, file), "utf8");

    if (!text.includes("@radix-ui/react-context-menu")) continue;

    const source = ts.createSourceFile(
      file,
      text,
      ts.ScriptTarget.Latest,
      true,
      file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );

    for (const statement of source.statements) {
      if (
        ts.isImportDeclaration(statement) &&
        ts.isStringLiteral(statement.moduleSpecifier) &&
        statement.moduleSpecifier.text === "@radix-ui/react-context-menu"
      ) {
        directImports.push(file);
        break;
      }
    }
  }

  expect(directImports).toEqual([]);
});
