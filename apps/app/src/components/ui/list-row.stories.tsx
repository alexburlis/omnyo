import { Icon } from "@omnyo/shared-ui/icon";
import { ListRow } from "@omnyo/shared-ui/list-row";
import { SECTION_COUNT_CLASS } from "@omnyo/shared-ui/section-header";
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
import { ListRowExample } from "../../../.ladle/catalog/examples/list-row";
import listRowSource from "../../../.ladle/catalog/examples/list-row.tsx?raw";

export default { title: "components/List row" };

const CHATS = [
  { id: "1", title: "Fix the flaky auth test", running: true },
  { id: "2", title: "Release 1.0.368", running: false },
  { id: "3", title: "Move the sidebar rows", running: false },
];

function BranchRow({
  selected = false,
  disabled = false,
}: {
  selected?: boolean;
  disabled?: boolean;
}) {
  return (
    <ListRow selected={selected} disabled={disabled}>
      <Icon
        name="GitBranch"
        aria-hidden="true"
        className="text-muted-foreground"
      />
      <span className="min-w-0 flex-1 truncate">feat/list-row</span>
    </ListRow>
  );
}

export function Overview() {
  return (
    <CatalogPage id="list-row">
      <Guide
        use={[
          "A list beside the thing it opens, such as files in a review or projects in a plugin sidebar.",
          "A link to a page, with asChild around the link.",
        ]}
        avoid={[
          "A setting that is on or off: use Switch or Checkbox.",
          "A thing with a status and its own actions: use Status row.",
          "One choice from a long list that then closes: use Command list.",
        ]}
      />
      <Example
        source={listRowSource}
        note="selected marks the open row for the eye and for a screen reader."
      >
        <ListRowExample chats={CHATS} />
      </Example>
      <Section title="States">
        <Stage>
          <SpecimenGrid minWidth="12rem">
            <Specimen label="Rest">
              <BranchRow />
            </Specimen>
            <Specimen label="Hover">
              <Force state="hover">
                <BranchRow />
              </Force>
            </Specimen>
            <Specimen label="Pressed">
              <Force state="active">
                <BranchRow />
              </Force>
            </Specimen>
            <Specimen label="Selected">
              <BranchRow selected />
            </Specimen>
            <Specimen label="Focus">
              <Force state="focus">
                <BranchRow />
              </Force>
            </Specimen>
            <Specimen label="Disabled">
              <BranchRow disabled />
            </Specimen>
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section
        title="What goes in a row"
        note="Put an icon or status first, then the name, then a count. Give the name min-w-0 flex-1 truncate so it gives way before the count does."
      >
        <Stage>
          <SpecimenGrid minWidth="16rem">
            <Specimen label="Icon and count">
              <ListRow>
                <Icon
                  name="Folder"
                  aria-hidden="true"
                  className="text-muted-foreground"
                />
                <span className="min-w-0 flex-1 truncate">omnyo</span>
                <span className={SECTION_COUNT_CLASS}>12</span>
              </ListRow>
            </Specimen>
            <Specimen label="Two lines">
              <ListRow>
                <Icon
                  name="Laptop"
                  aria-hidden="true"
                  className="text-muted-foreground"
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate">Mac Studio</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    Last seen 4 minutes ago
                  </span>
                </span>
              </ListRow>
            </Specimen>
            <Specimen label="Long name">
              <ListRow className="max-w-60">
                <Icon
                  name="Folder"
                  aria-hidden="true"
                  className="text-muted-foreground"
                />
                <span className="min-w-0 flex-1 truncate">
                  omnyo-design-system-library-with-every-component
                </span>
                <span className={SECTION_COUNT_CLASS}>128</span>
              </ListRow>
            </Specimen>
            <Specimen label="Link">
              <ListRow asChild>
                <a href="#list-row" onClick={(event) => event.preventDefault()}>
                  <Icon
                    name="FileText"
                    aria-hidden="true"
                    className="text-muted-foreground"
                  />
                  <span className="min-w-0 flex-1 truncate">Release notes</span>
                </a>
              </ListRow>
            </Specimen>
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section
        title="Sizes"
        note="Rows grow for a second line. Choose Tablet or Phone above to see the touch sizes."
      >
        <Facts
          columns={["Mouse", "Tablet", "Phone"]}
          rows={[["28 px", "36 px", "40 px"]]}
        />
      </Section>
      <Section title="Keyboard">
        <Facts
          columns={["Key", "What it does"]}
          rows={[
            ["Tab", "Moves through the rows."],
            ["Return or Space", "Opens the focused row."],
          ]}
        />
      </Section>
    </CatalogPage>
  );
}
