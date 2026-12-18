import { useState } from "react";
import {
  CatalogPage,
  Example,
  Facts,
  Guide,
  Section,
  Stage,
} from "./catalog-page";
import { ReviewPanelExample } from "./examples/review-panel";
import reviewPanelSource from "./examples/review-panel.tsx?raw";

export default { title: "patterns/Review panel" };

type File = { path: string; failed?: boolean };

const FILES: readonly File[] = [
  { path: "apps/app/src/components/promptbox/PromptBoxInternal.tsx" },
  { path: "apps/app/src/components/promptbox/composer-tool-button.ts" },
  { path: "packages/shared-ui/src/components/ui/attachment-chip.tsx" },
  { path: "packages/shared-ui/src/components/ui/notice.tsx" },
  { path: "pnpm-lock.yaml", failed: true },
  { path: "apps/app/.ladle/catalog/manifest.ts" },
  { path: "README.md" },
];

const LOADED = FILES.map(({ path }) => ({ path }));

const FOLDERS = [
  "apps/app/src/components/secondary-panel/git-diff/",
  "packages/shared-ui/src/components/ui/resource/",
  "plugins/automations/workflow-panel/",
  "apps/desktop/src/main/",
];

const MANY: readonly File[] = Array.from({ length: 30 }, (_, index) => ({
  path:
    index === 2
      ? "packages/shared-ui/src/components/ui/a-component-with-a-very-long-file-name-that-will-not-fit.tsx"
      : `${FOLDERS[index % FOLDERS.length]}change-${String(index + 1)}.tsx`,
}));

/** Retry loads the failed files, the way a refetch would. */
function ReviewPanel({ files }: { files: readonly File[] }) {
  const [current, setCurrent] = useState(files);

  return (
    <ReviewPanelExample
      files={current}
      onRetry={() => setCurrent(current.map(({ path }) => ({ path })))}
    />
  );
}

export function Overview() {
  return (
    <CatalogPage id="review-panel">
      <Guide
        use={[
          "Going through a set of changes one at a time in a side panel, such as the files a chat changed.",
          "Deciding on each item, with one main action and one other.",
        ]}
        avoid={[
          "Searching a list and picking one item: use List panel.",
          "One question that must be answered before going on: use Confirmation.",
        ]}
      />
      <Example
        source={reviewPanelSource}
        note="Approve is the only filled button. After Approve or Request changes, the next file that still needs review becomes current, and focus stays on the button you pressed."
      >
        <ReviewPanel files={FILES} />
      </Example>
      <Section
        title="When every file loads"
        note="The example above shows a file that did not load: a Notice above the list says so and offers Retry, and the file stays in the list, marked Not loaded, so it can still be decided. Press Retry there to get this. Without a failure there is no Notice."
      >
        <Stage>
          <ReviewPanel files={LOADED} />
        </Stage>
      </Section>
      <Section
        title="Sizes"
        note="The footer and header stay put while the list scrolls. Choose Tablet or Phone above to see the touch sizes."
      >
        <Facts
          columns={["Part", "Mouse", "Tablet", "Phone"]}
          rows={[
            ["Previous and Next", "24 px", "32 px", "32 px"],
            ["Approve and Request changes", "28 px", "36 px", "36 px"],
            ["File row", "28 px", "36 px", "40 px"],
          ]}
        />
      </Section>
      <Section
        title="Long content"
        note="A long path keeps its file name and cuts the end of its folders instead. A file name too long for the row is cut at the end. The list scrolls between the header and the footer."
      >
        <Stage>
          <ReviewPanel files={MANY} />
        </Stage>
      </Section>
      <Section title="Keyboard">
        <Facts
          columns={["Key", "What it does"]}
          rows={[
            [
              "Tab",
              "Moves through Previous, Next, Retry, each file, then Request changes and Approve.",
            ],
            ["Return or Space on a file", "Makes it the current file."],
            [
              "Previous and Next",
              "Move the current file. They wrap from the last file to the first.",
            ],
            [
              "Approve and Request changes",
              "Decide the current file and move on to the next one that needs review. Focus stays on the button, so Return decides the next file.",
            ],
            [
              "Retry",
              "Loads the files again and moves focus to the current file.",
            ],
          ]}
        />
      </Section>
    </CatalogPage>
  );
}
