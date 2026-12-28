import { useState, type ReactNode } from "react";
import { Icon } from "@omnyo/shared-ui/icon";
import {
  ResourceActionButton,
  ResourceBrowseCard,
  ResourceBrowseGrid,
  ResourceFilterMenu,
  ResourceListPanel,
  ResourceListState,
  ResourceMeta,
  ResourceOverflowMenu,
  ResourceRow,
  ResourceRowDetailChevron,
  ResourceSortMenu,
  ResourceStatus,
  ResourceToolbar,
  type ResourceOption,
} from "@omnyo/shared-ui/resource-list";
import {
  ResourceInfiniteScrollSentinel,
  ResourcePagination,
} from "@omnyo/shared-ui/resource-pagination";
import { StatusBadge } from "@omnyo/shared-ui/status-row";
import { Switch } from "@omnyo/shared-ui/switch";
import {
  CatalogPage,
  Example,
  Facts,
  Force,
  FrameBody,
  Frames,
  Guide,
  Section,
  Specimen,
  Stage,
} from "../../../.ladle/catalog/catalog-page";
import { RowActionsExample } from "../../../.ladle/catalog/examples/row-actions";
import rowActionsSource from "../../../.ladle/catalog/examples/row-actions.tsx?raw";
import { ResourceListExample } from "../../../.ladle/catalog/examples/resource-list";
import resourceListSource from "../../../.ladle/catalog/examples/resource-list.tsx?raw";

export default { title: "components/Resource list" };

const KINDS: readonly ResourceOption[] = [
  { id: "schedule", label: "Schedule" },
  { id: "event", label: "On an event" },
  { id: "manual", label: "Manual" },
];

const STATUSES: readonly ResourceOption[] = [
  { id: "enabled", label: "Enabled" },
  { id: "paused", label: "Paused" },
  { id: "failed", label: "Last run failed" },
];

const SORTS: readonly ResourceOption[] = [
  { id: "name", label: "Name" },
  { id: "last-run", label: "Last run" },
];

function open() {}

function Panel({ children }: { children: ReactNode }) {
  return <ResourceListPanel className="w-full">{children}</ResourceListPanel>;
}

function WeeklyFeedRow({
  muted = false,
  actions,
  actionsVisibility,
}: {
  muted?: boolean;
  actions?: ReactNode;
  actionsVisibility?: "hover" | "always";
}) {
  return (
    <ResourceRow
      leading={<Icon name="Workflow" aria-hidden="true" />}
      title="Weekly content feed"
      description={
        <ResourceMeta
          items={["Every Monday at 09:00", "Mac Pro", "Last run 2 hours ago"]}
        />
      }
      muted={muted}
      openLabel="Open Weekly content feed"
      persistentActions={
        <Switch
          checked
          aria-label="Disable Weekly content feed"
          onCheckedChange={open}
        />
      }
      actions={
        actions ?? (
          <ResourceOverflowMenu
            label="Weekly content feed actions"
            items={[
              { label: "Run now", icon: "Play", onSelect: open },
              { kind: "separator" },
              {
                label: "Delete",
                icon: "Trash2",
                tone: "destructive",
                onSelect: open,
              },
            ]}
          />
        )
      }
      actionsVisibility={actionsVisibility}
      trailingVisual={<ResourceRowDetailChevron />}
      onOpen={open}
    />
  );
}

function ToolbarDemo() {
  const [query, setQuery] = useState("");
  const [kinds, setKinds] = useState<string[]>([]);
  const [statuses, setStatuses] = useState<string[]>(["enabled"]);
  const [sort, setSort] = useState<string | null>("last-run");
  const [direction, setDirection] = useState<"asc" | "desc">("desc");

  return (
    <ResourceToolbar
      searchValue={query}
      searchPlaceholder="Search automations"
      onSearchChange={setQuery}
      controls={
        <>
          <ResourceFilterMenu
            groups={[
              {
                id: "kind",
                label: "Trigger",
                options: KINDS,
                selectedValues: kinds,
                onChange: setKinds,
              },
              {
                id: "status",
                label: "Status",
                options: STATUSES,
                selectedValues: statuses,
                onChange: setStatuses,
              },
            ]}
          />
          <ResourceSortMenu
            value={sort}
            direction={direction}
            options={SORTS}
            onChange={(next) => {
              if (next === sort) {
                setDirection((current) => (current === "asc" ? "desc" : "asc"));
              } else {
                setSort(next);
                setDirection("asc");
              }
            }}
          />
        </>
      }
    />
  );
}

export function Overview() {
  return (
    <CatalogPage id="resource-list">
      <Guide
        use={[
          "A full page that lists one kind of thing, such as automations, plugins or machines, and lets someone search, filter and sort it.",
          "A list that can grow past one screen, with pages or a scroll that loads more.",
          "A row that opens a detail page, with actions that show on hover.",
        ]}
        avoid={[
          "A few things that each have a state and a button: use Status row.",
          "A search and list inside a side panel: use List panel.",
          "Choosing one item in a menu: use Command list.",
        ]}
      />
      <Example source={resourceListSource}>
        <ResourceListExample />
      </Example>
      <Example
        title="Actions in a custom row"
        source={rowActionsSource}
        note="The row owns the background. Hover or tab into the row to reveal the actions. On touch, tap More to show them."
      >
        <RowActionsExample />
      </Example>
      <Section
        title="A row"
        note="The title is a button that opens the thing, and a click anywhere else on the row does the same, except on a link, a button or anything marked data-row-action."
      >
        <Stage className="flex flex-col gap-4">
          <Specimen label="Title only">
            <Panel>
              <ResourceRow
                title="Release review"
                openLabel="Open Release review"
                onOpen={open}
              />
            </Panel>
          </Specimen>
          <Specimen label="Icon, a second line of facts and a chevron">
            <Panel>
              <ResourceRow
                leading={<Icon name="Workflow" aria-hidden="true" />}
                title="Nightly CI check"
                description={
                  <ResourceMeta
                    items={[
                      "Every night at 02:00",
                      "Fedora tower",
                      "Never failed",
                    ]}
                  />
                }
                openLabel="Open Nightly CI check"
                trailingVisual={<ResourceRowDetailChevron />}
                onOpen={open}
              />
            </Panel>
          </Specimen>
          <Specimen label="A note after the title, and a state beside it">
            <Panel>
              <ResourceRow
                title="Competitor scan"
                titleMeta="omnyo/site"
                state={<StatusBadge tone="error">Last run failed</StatusBadge>}
                description="The site returned a 503 three times in a row."
                openLabel="Open Competitor scan"
                onOpen={open}
              />
            </Panel>
          </Specimen>
          <Specimen label="A status on the right">
            <Panel>
              <ResourceRow
                leading={<Icon name="Laptop" aria-hidden="true" />}
                title="MacBook Pro"
                description="macOS 26, 14 GB free"
                openLabel="Open MacBook Pro"
                trailingMeta={
                  <ResourceStatus tone="success">Online</ResourceStatus>
                }
                onOpen={open}
              />
            </Panel>
          </Specimen>
          <Specimen label="A switch that is always shown, and actions that show on hover">
            <Panel>
              <WeeklyFeedRow />
            </Panel>
          </Specimen>
        </Stage>
        <Facts
          columns={["Prop", "What it shows"]}
          rows={[
            ["leading", "A 24 px icon slot before the title."],
            [
              "title, titleMeta",
              "The name, then a muted note. Both are cut on one line.",
            ],
            [
              "state",
              "Anything inline after the title, such as a status badge.",
            ],
            ["description", "One muted line below, cut when too long."],
            [
              "persistentActions",
              "Controls that are always visible, such as a switch.",
            ],
            ["actions", "Controls that show on hover or focus. See States."],
            ["trailingMeta", "A small fact on the right, always visible."],
            [
              "trailingVisual",
              "A 24 px slot at the far right, usually the chevron.",
            ],
            [
              "contextMenuItems",
              "The same actions on right-click, or on long press on a phone.",
            ],
          ]}
        />
      </Section>
      <Section
        title="States"
        note="Actions show while the pointer is over the row, while the row contains focus, and while one of their menus is open. The chevron shows while the pointer is over the row or focus is anywhere in it."
      >
        <Stage className="flex flex-col gap-4">
          <Specimen label="Rest">
            <Panel>
              <WeeklyFeedRow />
            </Panel>
          </Specimen>
          <Specimen label="Hover">
            <Panel>
              <Force state="hover">
                <WeeklyFeedRow />
              </Force>
            </Panel>
          </Specimen>
          <Specimen label="Actions always shown (actionsVisibility=always)">
            <Panel>
              <WeeklyFeedRow actionsVisibility="always" />
            </Panel>
          </Specimen>
          <Specimen label="Muted">
            <Panel>
              <WeeklyFeedRow muted />
            </Panel>
          </Specimen>
          <Specimen label="Action busy">
            <Panel>
              <WeeklyFeedRow
                actionsVisibility="always"
                actions={
                  <ResourceActionButton
                    label="Run Weekly content feed now"
                    tooltipLabel="Run now"
                    icon="Play"
                    loading
                    onClick={open}
                  />
                }
              />
            </Panel>
          </Specimen>
          <Specimen label="Action disabled, with its reason in the tooltip">
            <Panel>
              <WeeklyFeedRow
                actionsVisibility="always"
                actions={
                  <ResourceActionButton
                    label="Run Weekly content feed now"
                    tooltipLabel="Run now"
                    icon="Play"
                    disabled
                    disabledReason="Add a prompt before running."
                    onClick={open}
                  />
                }
              />
            </Panel>
          </Specimen>
        </Stage>
        <Facts
          columns={["Input", "What the row does"]}
          rows={[
            [
              "Touch screen",
              "Actions and the chevron are always shown, because a touch screen has no hover. This is the @media (hover: none) rule, so the catalog’s Tablet and Phone views, which only change sizes, do not show it.",
            ],
            [
              "Keyboard",
              "Tab to the title button shows the chevron. Tab again moves into the actions, which show once one of them has focus.",
            ],
          ]}
        />
      </Section>
      <Section
        title="Toolbar"
        note="Search on the left, then filters and sort. Open the menus in this window. When the toolbar is narrower than 32 rem the search takes the whole row and the controls wrap under it. Pass compact to keep one line, and combinedControls to fold the controls into one menu when they no longer fit."
      >
        <Frames story="components--resource-list--toolbar" height={340} />
      </Section>
      <Section
        title="Loading, empty and error"
        note="Use ResourceListState in the place of the list. Error shows Retry only when you pass onRetry. Loading appears after 200 ms, so a quick load does not flash."
      >
        <Stage className="flex flex-col gap-4">
          <Specimen label="loading">
            <div className="w-full">
              <ResourceListState
                state="loading"
                message="Loading automations"
                loadingRows={2}
              />
            </div>
          </Specimen>
          <Specimen label="empty">
            <div className="w-full">
              <ResourceListState
                state="empty"
                message="No automations match “nightly” with these filters."
              />
            </div>
          </Specimen>
          <Specimen label="error">
            <div className="w-full">
              <ResourceListState
                state="error"
                message="Couldn’t load automations."
                onRetry={open}
              />
            </div>
          </Specimen>
        </Stage>
      </Section>
      <Section
        title="Pages"
        note="Pagination shows only when there are more results than fit on one page. useResourcePagination uses pages of 10 unless you pass pageSize. To fit the page to the window, get the size from useResourceViewportPageSize."
      >
        <Stage className="flex flex-col gap-4">
          <Specimen label="First page">
            <div className="w-full">
              <ResourcePagination
                page={0}
                pageSize={10}
                total={47}
                visibleCount={10}
                onPageChange={open}
              />
            </div>
          </Specimen>
          <Specimen label="Last page">
            <div className="w-full">
              <ResourcePagination
                page={4}
                pageSize={10}
                total={47}
                visibleCount={7}
                onPageChange={open}
              />
            </div>
          </Specimen>
        </Stage>
      </Section>
      <Section
        title="Load more"
        note="For a list that scrolls, use useResourceInfiniteItems with the sentinel. It asks for more when it comes near the end of the scroll area, and says so while it loads."
      >
        <Stage>
          <ResourceInfiniteScrollSentinel
            hasMore
            itemCount={20}
            loading
            onLoadMore={open}
          />
        </Stage>
      </Section>
      <Section
        title="Cards instead of rows"
        note="Use the browse grid when each item needs a description and a picture more than a quick scan. The grid fits as many 23 rem columns as the width allows."
      >
        <Stage>
          <ResourceBrowseGrid>
            <ResourceBrowseCard
              leading={<Icon name="Puzzle" aria-hidden="true" />}
              title="Browser automation"
              description="Open pages, click and type, and take screenshots to check a change."
              byline="Omnyo"
              openLabel="Open Browser automation"
              onOpen={open}
            />
            <Force state="hover">
              <ResourceBrowseCard
                leading={<Icon name="GitBranch" aria-hidden="true" />}
                title="Git"
                description="Review, stage and commit changes beside the chat."
                byline="Omnyo"
                openLabel="Open Git"
                onOpen={open}
              />
            </Force>
            <ResourceBrowseCard
              leading={<Icon name="Clock" aria-hidden="true" />}
              title="Stats"
              description="Token use and run time for every chat, by day."
              byline="Omnyo"
              headerAction={
                <ResourceActionButton
                  label="Install Stats"
                  icon="Download"
                  onClick={open}
                />
              }
              openLabel="Open Stats"
              onOpen={open}
            />
          </ResourceBrowseGrid>
        </Stage>
      </Section>
      <Section title="Sizes">
        <Facts
          columns={["Part", "Mouse", "Touch"]}
          rows={[
            ["Row action button (ResourceActionButton)", "24 px", "36 px"],
            ["Overflow menu button (ResourceOverflowMenu)", "28 px", "36 px"],
          ]}
        />
      </Section>
      <Section
        title="Long content"
        note="A long title and a long description are cut on one line. The row keeps its actions, so the title gives way first. A long list is split into pages."
      >
        <Stage className="flex flex-col gap-4">
          <Panel>
            <ResourceRow
              leading={<Icon name="Workflow" aria-hidden="true" />}
              title="Run the nightly CI check, then summarize any new failures in the release thread"
              titleMeta="feat/design-system-library-and-catalog"
              description="Every night at 02:00 on the Fedora tower in the studio, unless the machine is asleep or a release build is running"
              openLabel="Open the nightly CI check"
              persistentActions={
                <Switch
                  checked
                  aria-label="Disable the nightly CI check"
                  onCheckedChange={open}
                />
              }
              trailingVisual={<ResourceRowDetailChevron />}
              onOpen={open}
            />
          </Panel>
          <div className="flex w-full flex-col gap-3">
            <Panel>
              {[
                "Account pool",
                "Automations",
                "Browser automation",
                "Customizer",
                "Git",
                "Project actions",
                "Prompt library",
                "Stats",
              ].map((name) => (
                <ResourceRow
                  key={name}
                  leading={<Icon name="Puzzle" aria-hidden="true" />}
                  title={name}
                  description="Installed on Mac Pro"
                  openLabel={`Open ${name}`}
                  trailingVisual={<ResourceRowDetailChevron />}
                  onOpen={open}
                />
              ))}
            </Panel>
            <ResourcePagination
              page={0}
              pageSize={8}
              total={47}
              visibleCount={8}
              onPageChange={open}
            />
          </div>
        </Stage>
      </Section>
      <Section title="Keyboard">
        <Facts
          columns={["Key", "What it does"]}
          rows={[
            ["Tab", "Moves to each row’s title button, then into its actions."],
            [
              "Return or Space",
              "Opens the row, or presses the focused action.",
            ],
            [
              "Esc",
              "Closes an open menu. In a search that has become an icon, it closes the field.",
            ],
          ]}
        />
      </Section>
    </CatalogPage>
  );
}

export function Toolbar() {
  return (
    <FrameBody>
      <div className="w-full max-w-2xl">
        <ToolbarDemo />
      </div>
    </FrameBody>
  );
}
