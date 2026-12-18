import type { ReactNode } from "react";
import { Tabs, TabsList, TabsTrigger } from "@omnyo/shared-ui/tabs";
import {
  CatalogPage,
  Example,
  Facts,
  Force,
  Guide,
  Section,
  Specimen,
  SpecimenGrid,
  Stage,
} from "../../../.ladle/catalog/catalog-page";
import { TabsExample } from "../../../.ladle/catalog/examples/tabs";
import tabsSource from "../../../.ladle/catalog/examples/tabs.tsx?raw";

export default { title: "components/Tabs" };

/** Two tabs. `value` picks the selected one, and `trigger` shapes the second. */
function PairSpecimen({
  label,
  selected = "activity",
  trigger = (item) => item,
}: {
  label: string;
  selected?: "activity" | "chats";
  trigger?: (item: ReactNode) => ReactNode;
}) {
  return (
    <Specimen label={label}>
      <Tabs value={selected}>
        <TabsList aria-label={label}>
          <TabsTrigger value="activity">Activity</TabsTrigger>
          {trigger(<TabsTrigger value="chats">Chats</TabsTrigger>)}
        </TabsList>
      </Tabs>
    </Specimen>
  );
}

export function Overview() {
  return (
    <CatalogPage id="tabs">
      <Guide
        use={[
          "Sections of one page or panel, where each section has its own content below the tabs.",
          "A work item with Activity, Chats and Pull request.",
        ]}
        avoid={[
          "The top-level places of an app: use Navigation strip.",
          "Two to five views of the same content, or a value to set: use Segmented control.",
          "Steps in a flow: use Steps.",
        ]}
      />
      <Example source={tabsSource}>
        <TabsExample />
      </Example>
      <Section
        title="Tabs, Segmented control or Navigation strip"
        note="The three look alike. Choose by what the choice does."
      >
        <Facts
          columns={["Control", "Pick it when", "For example"]}
          rows={[
            [
              "Tabs",
              "Each choice shows its own content on the same page.",
              "Activity, Chats, Pull request",
            ],
            [
              "Segmented control",
              "Each choice changes how the same content is shown, or sets a value.",
              "Both, Light, Dark",
            ],
            [
              "Navigation strip",
              "Each choice is a top-level place of the app, and may carry a badge.",
              "Chats, Bots, Team",
            ],
          ]}
        />
      </Section>
      <Section
        title="Variants"
        note="Tabs fit their labels by default. Give the list w-full to share the row between them."
      >
        <Stage className="flex flex-col gap-5">
          <Specimen label="Default">
            <Tabs defaultValue="activity">
              <TabsList aria-label="Default">
                <TabsTrigger value="activity">Activity</TabsTrigger>
                <TabsTrigger value="chats">Chats</TabsTrigger>
                <TabsTrigger value="pr">Pull request</TabsTrigger>
              </TabsList>
            </Tabs>
          </Specimen>
          <Specimen label="Small, for a dense panel">
            <Tabs defaultValue="activity">
              <TabsList aria-label="Small" size="sm">
                <TabsTrigger value="activity">Activity</TabsTrigger>
                <TabsTrigger value="chats">Chats</TabsTrigger>
                <TabsTrigger value="pr">Pull request</TabsTrigger>
              </TabsList>
            </Tabs>
          </Specimen>
          <div className="w-full">
            <Specimen label="Full width">
              <Tabs defaultValue="activity" className="w-full">
                <TabsList aria-label="Full width" className="w-full">
                  <TabsTrigger value="activity">Activity</TabsTrigger>
                  <TabsTrigger value="chats">Chats</TabsTrigger>
                  <TabsTrigger value="pr">Pull request</TabsTrigger>
                </TabsList>
              </Tabs>
            </Specimen>
          </div>
        </Stage>
      </Section>
      <Section title="States">
        <Stage>
          <SpecimenGrid minWidth="10rem">
            <PairSpecimen label="Not selected" />
            <PairSpecimen label="Selected" selected="chats" />
            <PairSpecimen
              label="Focus"
              selected="chats"
              trigger={(item) => <Force state="focus">{item}</Force>}
            />
            <Specimen label="Disabled">
              <Tabs value="activity">
                <TabsList aria-label="Disabled">
                  <TabsTrigger value="activity">Activity</TabsTrigger>
                  <TabsTrigger value="chats" disabled>
                    Chats
                  </TabsTrigger>
                </TabsList>
              </Tabs>
            </Specimen>
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section
        title="Long content"
        note="Tabs never squeeze their labels. When they do not fit, the list scrolls sideways."
      >
        <Stage>
          <div className="w-72 max-w-full">
            <Tabs defaultValue="activity">
              <TabsList aria-label="Work item, narrow">
                <TabsTrigger value="activity">Activity</TabsTrigger>
                <TabsTrigger value="chats">Chats</TabsTrigger>
                <TabsTrigger value="pull-request">Pull request</TabsTrigger>
                <TabsTrigger value="deployments">Deployments</TabsTrigger>
              </TabsList>
            </Tabs>
          </div>
        </Stage>
      </Section>
      <Section
        title="Sizes"
        note="Choose Tablet or Phone above to see the touch sizes."
      >
        <Facts
          columns={["Size", "Mouse", "Touch"]}
          rows={[
            ["default", "28 px", "32 px"],
            ["sm", "24 px", "28 px"],
          ]}
        />
      </Section>
      <Section title="Keyboard">
        <Facts
          columns={["Key", "What it does"]}
          rows={[
            [
              "Tab",
              "Moves onto the selected tab. The next Tab moves into its content.",
            ],
            [
              "Left or Right arrow",
              "Moves to the previous or next tab and selects it. It wraps at both ends.",
            ],
            ["Home, End", "Selects the first or last tab."],
          ]}
        />
        <p className="max-w-2xl text-sm text-muted-foreground">
          Disabled tabs are skipped.
        </p>
      </Section>
    </CatalogPage>
  );
}
