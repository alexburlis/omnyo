import { useState } from "react";
import {
  CatalogPage,
  Example,
  Facts,
  Guide,
  Section,
  Specimen,
  SpecimenGrid,
  Stage,
} from "./catalog-page";
import { ListPanelExample } from "./examples/list-panel";
import listPanelSource from "./examples/list-panel.tsx?raw";

export default { title: "patterns/List panel" };

const CHATS = [
  { id: "1", title: "Fix the flaky auth test", running: true },
  { id: "2", title: "Release 1.0.368", running: false },
  { id: "3", title: "Review PR 181", running: false },
  { id: "4", title: "Move the sidebar rows", running: true },
  { id: "5", title: "Design system catalog", running: false },
  { id: "6", title: "Bump the Electron version", running: false },
];

const TOPICS = [
  "Fix the flaky auth test",
  "Migrate the settings store to SQLite",
  "Review PR 181",
  "Trace the slow thread list on the Mac Studio",
  "Rename the worktree helper",
  "Profile the diff panel on large files",
  "Write the release notes for 1.0.369",
  "Retry failed uploads in the composer",
];

const MANY_CHATS = Array.from({ length: 40 }, (_, index) => ({
  id: String(index),
  title:
    index === 1
      ? "Investigate why the coordinator drops the websocket after the laptop wakes from sleep on hotel wifi"
      : `${TOPICS[index % TOPICS.length]} (${String(index + 1)})`,
  running: index % 7 === 0,
}));

/** Fails first, then loads after Retry, the way a refetch would. */
function RetryingPanel() {
  const [load, setLoad] = useState<"error" | "loading" | "ready">("error");

  return (
    <ListPanelExample
      chats={CHATS}
      load={load}
      onRetry={() => {
        setLoad("loading");
        window.setTimeout(() => setLoad("ready"), 1200);
      }}
    />
  );
}

export function Overview() {
  return (
    <CatalogPage id="list-panel">
      <Guide
        use={[
          "A list beside other content that people search, such as chats, branches or plugins in a side panel.",
          "Picking the item that the rest of the panel shows.",
        ]}
        avoid={[
          "A full page of things to sort, filter and page through: use Resource list.",
          "Choosing one item from a long list and closing: use Command list.",
          "A few items with a status and actions each: use Status row.",
          "The rows on their own: use List row.",
        ]}
      />
      <Example
        source={listPanelSource}
        note="Search on top, a section header with the count and a filter, then the rows. Choose Side panel or Phone above to see it at 360 px."
      >
        <ListPanelExample chats={CHATS} />
      </Example>
      <Section
        title="Loading, empty and error"
        note="The search field and section header stay put in every state, so the panel does not jump when the rows arrive. Press Retry in Load error to see it load."
      >
        <Stage>
          <SpecimenGrid minWidth="18rem">
            <Specimen label="Loading">
              <ListPanelExample chats={CHATS} load="loading" />
            </Specimen>
            <Specimen label="Empty">
              <ListPanelExample chats={[]} />
            </Specimen>
            <Specimen label="No results">
              <ListPanelExample chats={CHATS} defaultQuery="release notes" />
            </Specimen>
            <Specimen label="Load error">
              <RetryingPanel />
            </Specimen>
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section
        title="Sizes"
        note="Rows are as tall as sidebar rows. Choose Tablet or Phone above to see the touch sizes."
      >
        <Facts
          columns={["Part", "Mouse", "Tablet", "Phone"]}
          rows={[
            ["Search field", "28 px", "36 px", "40 px"],
            ["Filter", "24 px", "28 px", "28 px"],
            ["Row", "28 px", "36 px", "40 px"],
          ]}
        />
      </Section>
      <Section
        title="Long content"
        note="Titles truncate on one line. The rows scroll inside the panel while the search field and filter stay on top."
      >
        <Stage>
          <ListPanelExample chats={MANY_CHATS} />
        </Stage>
      </Section>
      <Section title="Keyboard">
        <Facts
          columns={["Key", "What it does"]}
          rows={[
            [
              "Tab",
              "Moves from the search field and its Clear search button to the filter, then through each row.",
            ],
            ["Left and Right arrows", "Change the filter while it has focus."],
            ["Return or Space", "Shows the focused row."],
            ["Esc", "Empties the search field while it has text."],
            [
              "Clear filters",
              "Empties the search and the filter, then moves focus to the search field.",
            ],
            [
              "Retry",
              "Loads the list again and moves focus to the search field.",
            ],
          ]}
        />
      </Section>
    </CatalogPage>
  );
}
