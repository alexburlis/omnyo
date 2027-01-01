import assert from "node:assert/strict";
import test from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import ts from "typescript";
import { readFile } from "node:fs/promises";
import { listOverlayFiles } from "./lib/overlay-coverage.mjs";

function unmanaged(source, file) {
  const sites = [];

  if (
    !/(?:ScrollArea|overflow(?:-y)?-(?:auto|scroll)|overflowY?\s*:\s*["'](?:auto|scroll))/u.test(
      source,
    )
  )
    return sites;

  const tree = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );

  function visit(node) {
    if (ts.isJsxElement(node)) {
      const opening = node.openingElement;
      const tag = opening.tagName.getText(tree);
      const attrs = opening.attributes.getText(tree);

      if (
        tag !== "ReadingList" &&
        tag !== "ResourceCollectionViewport" &&
        (tag === "ScrollArea" ||
          /overflow(?:-y)?-(?:auto|scroll)|overflowY?\s*:\s*["'](?:auto|scroll)/u.test(
            attrs,
          ))
      ) {
        let owner = node.parent;

        while (
          owner &&
          !(
            (ts.isFunctionDeclaration(owner) ||
              ts.isVariableDeclaration(owner) ||
              ts.isMethodDeclaration(owner)) &&
            owner.name
          )
        )
          owner = owner.parent;
        const body = node.getText(tree);

        if (
          /\.map\s*\(/u.test(body) &&
          /<(?:a\s|(?:Nav)?Link\b)|\b(?:navigate|onOpen|onSelect|openThread|toThread|toPluginPanel|onNavigate|onOpenThread|onOpenPlugin|openChat|onOpenChat)\b/u.test(
            body,
          )
        )
          sites.push(
            file + "#" + (owner?.name?.getText(tree) ?? "default") + ":" + tag,
          );
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(tree);

  return sites;
}

const exceptions = {
  "apps/app/src/components/dialogs/ProjectPathDialog.tsx#ProjectPathDialogContent:DropdownMenuContent": 1,
  "apps/app/src/components/pickers/BranchPicker.tsx#BranchPicker:div": 1,
  "apps/app/src/components/pickers/EnvironmentPicker.tsx#MachineContextualEnvironmentOptions:div": 1,
  "apps/app/src/components/pickers/ModelPickerMatrix.tsx#grid:div": 1,
  "apps/app/src/components/pickers/ProjectSelector.tsx#ProjectSelector:div": 1,
  "apps/app/src/components/promptbox/dock/NewChatDock.tsx#WorkspaceMenu:div": 1,
  "plugins/environment-project-checkout/app.tsx#CheckoutInputsControl:div": 1,
  "plugins/team-chat/app/SearchModal.tsx#SearchModal:div": 1,
  "standalone-plugins/tidy/ArchiveApproval.tsx#ChatList:ul": 1,
  "standalone-plugins/workspace-github/components/bot-draft.tsx#Publication:DialogContent": 1,
  "standalone-plugins/workspace-github/components/bulk-merge.tsx#BulkMergeDialog:ul": 1,

  "apps/app/src/components/secondary-panel/pdf/PdfPage.tsx#PdfPage:div": 1,
  "apps/app/src/components/thread/toc/ThreadTableOfContents.tsx#TocPanelContents:div": 1,
  "plugins/docs/app.tsx#Tree:nav": 1,
  "plugins/tasks/shell/sidebar.tsx#TasksSidebar:nav": 1,
  "plugins/tasks/views/work/sidebar.tsx#WorkSidebar:nav": 1,
  "plugins/tasks/views/work/detail.tsx#WorkDetail:div": 1,
  "standalone-plugins/branch-tree/app.tsx#BranchTree:div": 1,

  "apps/app/src/components/promptbox/banner/ThreadBackgroundCommandsCard.tsx#BackgroundCommandsCard:div": 1,
  "apps/app/src/components/secondary-panel/BrowserNewTabScreen.tsx#BrowserNewTabScreen:div": 1,
  "plugins/chat-importer/src/ui/ChatImportPanel.tsx#ChatImportPanel:ul": 2,
  "plugins/storage-retention/app.tsx#StoragePage:div": 1,
  "plugins/team-chat/app.tsx#TeamChatPanel:div": 2,
  "plugins/team-chat/app/SlackImportView.tsx#SlackImportView:div": 1,
  "plugins/theme-preview/app.tsx#PreviewPage:div": 1,
  "standalone-plugins/stats/app.tsx#StatsPanel:div": 1,
  "standalone-plugins/workspace-github/app.tsx#GithubPanel:div": 1,
  "standalone-plugins/workspace-github/components/repository-settings.tsx#RepositorySettings:div": 1,
};

test("a second navigable scroll area cannot hide beside a managed list", () => {
  const example =
    '<div className="overflow-y-auto">{rows.map(row=><Link to={row.url} />)}</div>';

  assert.deepEqual(
    unmanaged(
      "function Inbox(){return <><ReadingList/>" + example + example + "</>}",
      "x.tsx",
    ),
    ["x.tsx#Inbox:div", "x.tsx#Inbox:div"],
  );
  assert.deepEqual(
    unmanaged(
      "const Page=()=> <ScrollArea>{items.map(i=><button onClick={()=>navigate(i)} />)}</ScrollArea>",
      "x.tsx",
    ),
    ["x.tsx#Page:ScrollArea"],
  );
});

test("navigable collections use ReadingList or ResourceCollectionViewport and stable row IDs", async () => {
  const sites = {};

  for (const file of await listOverlayFiles()) {
    if (!/\.[jt]sx$/u.test(file)) continue;
    const source = await readFile(file, "utf8");

    for (const key of unmanaged(source, file))
      sites[key] = (sites[key] ?? 0) + 1;

    if (/<ReadingList\b/u.test(source)) {
      assert.match(
        source,
        /data-reading-row=\{/u,
        file + " needs a stable reading row",
      );
      assert.doesNotMatch(
        source,
        /data-reading-row=\{(?:i|index|idx)\}/u,
        file + " uses a position as identity",
      );
    }
  }

  assert.deepEqual(
    sites,
    exceptions,
    "Use ReadingList with data-reading-row, or review this specialized scroll owner. Remove stale entries.",
  );
});

test("all overlay and stability hit checks pass through blocker diagnostics", async () => {
  const paths = [
    "apps/app/tests",
    "apps/desktop/test",
    "packages/plugin-sdk/src/testing",
  ];

  const files = (
    await promisify(execFile)("git", [
      "ls-files",
      "--cached",
      "--others",
      "--exclude-standard",
      "--",
      ...paths,
    ])
  ).stdout
    .trim()
    .split("\n");

  const calls = {};

  for (const file of files) {
    if (!/\.[cm]?[jt]sx?$/u.test(file)) continue;
    const source = await readFile(file, "utf8");
    const count = source.match(/\.elements?FromPoint\s*\(/gu)?.length;

    if (count) calls[file] = count;
  }

  assert.deepEqual(
    calls,
    {
      "apps/app/tests/overlay-interactions.mjs": 1,
      "apps/desktop/test/overlay-geometry.mjs": 2,
      "packages/plugin-sdk/src/testing/interaction.ts": 1,
      "packages/plugin-sdk/src/testing/stable-transition.ts": 1,
    },
    "Use assertReachable or assertHitAtPoint so failures report the covering element.",
  );
});
