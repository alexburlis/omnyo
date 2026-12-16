import { useState } from "react";
import { Button } from "@omnyo/shared-ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@omnyo/shared-ui/dropdown-menu";
import { Icon } from "@omnyo/shared-ui/icon";
import {
  CatalogPage,
  Example,
  Facts,
  FrameBody,
  Frames,
  Guide,
  Section,
} from "../../../.ladle/catalog/catalog-page";
import { DropdownMenuExample } from "../../../.ladle/catalog/examples/dropdown-menu";
import dropdownSource from "../../../.ladle/catalog/examples/dropdown-menu.tsx?raw";

export default { title: "components/Dropdown menu" };

export function Overview() {
  return (
    <CatalogPage id="dropdown-menu">
      <Guide
        use={[
          "A short list of actions behind one button, such as More actions.",
          "Choosing one option of a few, or switching options on and off, from a toolbar button.",
        ]}
        avoid={[
          "Choosing a value in a form: use Select.",
          "Several controls to change at once: use Popover.",
          "The same actions on right-click: use Context menu.",
          "A long list to search: use Command list.",
        ]}
      />
      <Example
        source={dropdownSource}
        note="Each item runs onSelect and closes the menu. Put a DropdownMenuSeparator between groups and use variant destructive on the item that deletes. Give an icon-only trigger an aria-label."
      >
        <DropdownMenuExample />
      </Example>
      <Section
        title="Open"
        note="The menu opens under its button and moves to the other side when there is no room. On a phone the same markup opens as a sheet from the bottom, titled by mobileTitle for screen readers. Choose Phone above to see it."
      >
        <Frames story="components--dropdown-menu--open" height={280} />
      </Section>
      <Section
        title="Groups and options"
        note="Name a group with DropdownMenuLabel. Use DropdownMenuRadioGroup when exactly one option is on, and DropdownMenuCheckboxItem for options that are on or off. Both close the menu when chosen. To keep it open while someone changes several options, call event.preventDefault() in onSelect, as the checkboxes here do."
      >
        <Frames story="components--dropdown-menu--choices" height={460} />
      </Section>
      <Section
        title="Rows"
        note="Put an icon first. Put shortcut text last with DropdownMenuShortcut: it is only text, so bind the key yourself. A disabled item is dimmed and arrow keys skip it. A destructive item has red text, and a red fill with light text when it is highlighted."
      >
        <Frames story="components--dropdown-menu--rows" height={340} />
      </Section>
      <Section
        title="Submenu"
        note="Use a submenu for one short extra list, one level deep. It opens on hover and with ArrowRight. In the phone sheet it opens in place, under its row."
      >
        <Frames story="components--dropdown-menu--submenu" height={300} />
      </Section>
      <Section
        title="Sizes"
        note="A touch screen wider than a phone gets the floating menu with taller rows. Shortcut text is hidden on every touch screen."
      >
        <Facts
          columns={["Where", "Row height"]}
          rows={[
            ["Floating menu, mouse", "24 px, 27 px with shortcut text"],
            ["Floating menu, touch", "36 px"],
            ["Phone sheet", "44 px"],
          ]}
        />
      </Section>
      <Section
        title="Long content"
        note="Add scrollable to cap a long menu at 24 rem, or the window height minus 2 rem when that is less, and scroll the rest. A phone sheet always scrolls on its own."
      >
        <Frames story="components--dropdown-menu--long" height={460} />
      </Section>
      <Section
        title="Width"
        note="The size prop sets the narrowest the menu may be. The menu still grows to fit its longest row."
      >
        <Facts
          columns={["size", "Narrowest"]}
          rows={[
            ["auto", "7 rem"],
            ["compact", "10 rem"],
            ["default", "11 rem"],
            ["wide", "13 rem"],
          ]}
        />
      </Section>
      <Section
        title="One list for two menus"
        note="When the same actions also open on right-click, write them once with the ActionMenu parts instead of DropdownMenuItem. Each one takes a surface prop, dropdown or context, and draws the matching item. Build the list as a component that takes surface, and pass dropdown from the button. Context menu shows the pair working."
      >
        <Facts
          columns={["Part", "What it does"]}
          rows={[
            [
              "ActionMenuItem",
              "An item. Takes icon, shortcut, href (draws a link), variant and onSelect.",
            ],
            [
              "ActionMenuCheckboxItem, ActionMenuRadioGroup, ActionMenuRadioItem",
              "Options that are on or off, or one of several.",
            ],
            [
              "ActionMenuLabel, ActionMenuSeparator",
              "A group name and a divider.",
            ],
            [
              "ActionMenuSub, ActionMenuSubTrigger, ActionMenuSubContent",
              "A submenu.",
            ],
          ]}
        />
      </Section>
      <Section title="Keyboard">
        <Facts
          columns={["Key", "What it does"]}
          rows={[
            ["Return, Space or ArrowDown", "On the button, opens the menu."],
            ["ArrowUp or ArrowDown", "Moves between the items."],
            ["Home or End", "Jumps to the first or last item."],
            ["A letter", "Jumps to the next item that starts with it."],
            ["Return or Space", "Runs the item that has focus."],
            ["ArrowRight", "Opens a submenu. ArrowLeft closes it."],
            ["Esc", "Closes the menu."],
            ["Tab", "Does nothing inside the menu. Use the arrow keys."],
          ]}
        />
      </Section>
    </CatalogPage>
  );
}

export function Open() {
  return (
    <FrameBody>
      <DropdownMenuExample defaultOpen />
    </FrameBody>
  );
}

export function Choices() {
  const [sort, setSort] = useState("recent");
  const [showsArchived, setShowsArchived] = useState(false);
  const [showsWorktrees, setShowsWorktrees] = useState(true);

  return (
    <FrameBody>
      <DropdownMenu defaultOpen>
        <DropdownMenuTrigger asChild>
          <Button variant="outline">View</Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" size="default" mobileTitle="View">
          <DropdownMenuLabel>Sort by</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={sort} onValueChange={setSort}>
            <DropdownMenuRadioItem value="recent">
              Last activity
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="name">Name</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="machine">
              Machine
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
          <DropdownMenuSeparator />
          <DropdownMenuLabel>Show</DropdownMenuLabel>
          <DropdownMenuCheckboxItem
            checked={showsArchived}
            onCheckedChange={setShowsArchived}
            onSelect={(event) => event.preventDefault()}
          >
            Archived chats
          </DropdownMenuCheckboxItem>
          <DropdownMenuCheckboxItem
            checked={showsWorktrees}
            onCheckedChange={setShowsWorktrees}
            onSelect={(event) => event.preventDefault()}
          >
            Worktrees
          </DropdownMenuCheckboxItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </FrameBody>
  );
}

export function Rows() {
  return (
    <FrameBody>
      <DropdownMenu defaultOpen>
        <DropdownMenuTrigger asChild>
          <Button variant="outline">Thread actions</Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" size="wide" mobileTitle="Actions">
          <DropdownMenuItem>
            <Icon name="Edit" aria-hidden="true" />
            Rename
            <DropdownMenuShortcut aria-hidden="true">⌘R</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuItem>
            <Icon name="Copy" aria-hidden="true" />
            Copy link
            <DropdownMenuShortcut aria-hidden="true">⇧⌘C</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuItem disabled>
            <Icon name="Pin" aria-hidden="true" />
            Pin to top
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive">
            <Icon name="Trash2" aria-hidden="true" />
            Delete thread
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </FrameBody>
  );
}

export function Submenu() {
  return (
    <FrameBody>
      <DropdownMenu defaultOpen>
        <DropdownMenuTrigger asChild>
          <Button variant="outline">Thread actions</Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" size="default" mobileTitle="Actions">
          <DropdownMenuItem>Rename</DropdownMenuItem>
          <DropdownMenuSub open>
            <DropdownMenuSubTrigger>Move to project</DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuItem>omnyo</DropdownMenuItem>
              <DropdownMenuItem>mailwerk</DropdownMenuItem>
              <DropdownMenuItem>chibistack</DropdownMenuItem>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuItem>Archive</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </FrameBody>
  );
}

const BRANCHES = [
  "main",
  "feat/design-system-library",
  "feat/catalog-overlays",
  "feat/catalog-pickers",
  "fix/dialog-focus-return",
  "fix/menu-long-press",
  "fix/sidebar-drag-flicker",
  "chore/bump-radix",
  "chore/release-1.0.368",
  "docs/design-md",
  "perf/thread-list-virtualise",
  "refactor/shared-ui-exports",
  "release/1.0.367",
  "spike/ladle-frames",
  "test/menu-keyboard",
  "wip/touch-sizes",
];

export function Long() {
  const [branch, setBranch] = useState("main");

  return (
    <FrameBody>
      <DropdownMenu defaultOpen>
        <DropdownMenuTrigger asChild>
          <Button variant="outline">
            <Icon name="GitBranch" aria-hidden="true" />
            {branch}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          scrollable
          size="default"
          mobileTitle="Switch branch"
        >
          <DropdownMenuRadioGroup value={branch} onValueChange={setBranch}>
            {BRANCHES.map((name) => (
              <DropdownMenuRadioItem key={name} value={name}>
                {name}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </FrameBody>
  );
}
