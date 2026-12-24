import type { ComponentProps, ReactNode } from "react";
import { Avatar, AvatarFallback } from "@omnyo/shared-ui/avatar";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@omnyo/shared-ui/context-menu";
import { NAVIGATION_ICONS } from "@omnyo/shared-ui/navigation-icons";
import { Icon, type IconName } from "@omnyo/shared-ui/icon";
import {
  NavAction,
  NavStrip,
  NavStripItem,
  type NavBadge,
  type NavStripVariant,
} from "@omnyo/shared-ui/nav-strip";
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
import { NavStripExample } from "../../../.ladle/catalog/examples/navigation-strip";
import navStripSource from "../../../.ladle/catalog/examples/navigation-strip.tsx?raw";

export default { title: "components/Navigation strip" };

type ForceState = ComponentProps<typeof Force>["state"];

interface Place {
  id: string;
  label: string;
  icon: IconName;
  badge?: NavBadge;
}

const PLACES: readonly Place[] = [
  {
    id: "chats",
    label: "Chats",
    icon: NAVIGATION_ICONS.agents,
    badge: { count: 5, tone: "failed" },
  },
  { id: "bots", label: "Bots", icon: NAVIGATION_ICONS.bots },
  {
    id: "team",
    label: "Team",
    icon: NAVIGATION_ICONS.team,
    badge: { count: 3 },
  },
  { id: "work", label: "Tasks", icon: NAVIGATION_ICONS.work },
  { id: "canvas", label: "Canvas", icon: NAVIGATION_ICONS.canvas },
];

const MANY_PLACES: readonly Place[] = [
  ...PLACES,
  { id: "inbox", label: "Inbox", icon: NAVIGATION_ICONS.inbox },
  { id: "skills", label: "Skills", icon: NAVIGATION_ICONS.skills },
  { id: "storage", label: "Storage", icon: NAVIGATION_ICONS.storage },
  { id: "review", label: "Pull requests", icon: "GitPullRequest" },
  { id: "stats", label: "Stats", icon: "ChartColumn" },
];

function glyph(name: IconName) {
  return <Icon name={name} aria-hidden="true" />;
}

function placeLabel({ label, badge }: Place): string {
  return badge?.count === undefined ? label : `${label} · ${badge.count}`;
}

/** The strip as a sidebar header or a phone tab bar draws it. */
function PlacesStrip({
  variant,
  selectedId = "chats",
  openElsewhereId,
  places = PLACES,
}: {
  variant: NavStripVariant;
  selectedId?: string;
  openElsewhereId?: string;
  places?: readonly Place[];
}) {
  return (
    <NavStrip
      label="Apps"
      variant={variant}
      trailing={
        <NavAction icon={glyph(NAVIGATION_ICONS.tools)} label="Tools" />
      }
    >
      {places.map((place) => (
        <NavStripItem
          key={place.id}
          icon={glyph(place.icon)}
          label={place.label}
          aria-label={placeLabel(place)}
          badge={place.badge}
          selected={place.id === selectedId}
          openElsewhere={place.id === openElsewhereId}
        />
      ))}
    </NavStrip>
  );
}

/** The sidebar's width, with its side padding. */
function SidebarColumn({ children }: { children: ReactNode }) {
  return <div className="w-64 max-w-full px-2.5">{children}</div>;
}

function PhoneColumn({ children }: { children: ReactNode }) {
  return <div className="w-82 max-w-full">{children}</div>;
}

/** One place in a strip of its own, so a state can sit beside its name. */
function ItemSpecimen({
  label,
  badge,
  selected = false,
  openElsewhere = false,
  disabled = false,
  force,
}: {
  label: string;
  badge?: NavBadge;
  selected?: boolean;
  openElsewhere?: boolean;
  disabled?: boolean;
  force?: ForceState;
}) {
  const item = (
    <NavStripItem
      icon={glyph(NAVIGATION_ICONS.team)}
      label="Team"
      badge={badge}
      selected={selected}
      openElsewhere={openElsewhere}
      disabled={disabled}
    />
  );

  return (
    <Specimen label={label}>
      <NavStrip label={label}>
        {force === undefined ? item : <Force state={force}>{item}</Force>}
      </NavStrip>
    </Specimen>
  );
}

function ActionSpecimen({
  label,
  active = false,
  disabled = false,
  force,
}: {
  label: string;
  active?: boolean;
  disabled?: boolean;
  force?: ForceState;
}) {
  const action = (
    <NavAction
      icon={glyph("Settings")}
      label="Settings"
      active={active}
      disabled={disabled}
    />
  );

  return (
    <Specimen label={label}>
      {force === undefined ? action : <Force state={force}>{action}</Force>}
    </Specimen>
  );
}

function Footer() {
  return (
    <div className="flex h-12 items-center gap-0.5 px-2">
      <Avatar className="size-6.5">
        <AvatarFallback className="bg-state-active text-2xs font-semibold text-foreground">
          O
        </AvatarFallback>
      </Avatar>
      <span className="flex-1" />
      <NavAction
        icon={glyph("Download")}
        label="View updates"
        badge={{}}
        tooltipSide="top"
      />
      <NavAction
        icon={glyph("Laptop")}
        label="Machines · 1 offline"
        badge={{ tone: "failed" }}
        tooltipSide="top"
      />
      <NavAction
        icon={glyph("Settings")}
        label="Settings"
        active
        tooltipSide="top"
      />
    </div>
  );
}

export function Overview() {
  return (
    <CatalogPage id="navigation-strip">
      <Guide
        use={[
          "Switching between an app's top-level places, such as Chats, Bots and Team.",
          "A sidebar header (inline) or a phone tab bar (captioned).",
          "Showing work that is waiting on a place, with a count or a dot.",
        ]}
        avoid={[
          "Sections of one page: use Tabs.",
          "Two to five views or modes of one panel: use Segmented control.",
          "Steps in a flow: use Steps.",
          "A list of actions: use Dropdown menu.",
        ]}
      />
      <Example
        surface="sidebar"
        source={navStripSource}
        note="One raised pill at a time. Only the selected place is raised and shows its name. The other places are flat glyphs with a tooltip. Tooltips need a TooltipProvider above the strip, which the app has at its root."
      >
        <SidebarColumn>
          <NavStripExample />
        </SidebarColumn>
      </Example>
      <Section
        title="Variants"
        note="Inline names only the selected place and fits a sidebar. Captioned names every place under its glyph and splits the row evenly, for a phone."
      >
        <Stage surface="sidebar" className="flex flex-col gap-6">
          <Specimen label="Inline, in a 256 px sidebar">
            <SidebarColumn>
              <PlacesStrip variant="inline" />
            </SidebarColumn>
          </Specimen>
          <Specimen label="Captioned, on a 328 px phone">
            <PhoneColumn>
              <PlacesStrip variant="captioned" />
            </PhoneColumn>
          </Specimen>
        </Stage>
      </Section>
      <Section
        title="Badges"
        note="A count is for work waiting on a place. A dot says something is there without a number. Attention is the default tone, failed is for something that went wrong, and neutral is for a notice that waits on nobody, such as an offline machine. A count above 99 shows as 99+."
      >
        <Stage surface="sidebar" className="flex flex-col gap-6">
          <SpecimenGrid minWidth="9rem">
            <ItemSpecimen label="Count" badge={{ count: 3 }} />
            <ItemSpecimen
              label="Failed count"
              badge={{ count: 5, tone: "failed" }}
            />
            <ItemSpecimen label="Dot" badge={{}} />
            <ItemSpecimen label="Failed dot" badge={{ tone: "failed" }} />
            <ItemSpecimen
              label="Neutral count"
              badge={{ count: 1, tone: "neutral" }}
            />
            <ItemSpecimen label="Over 99" badge={{ count: 120 }} />
            <ItemSpecimen label="Selected" badge={{ count: 3 }} selected />
          </SpecimenGrid>
          <Specimen label="Captioned">
            <PhoneColumn>
              <PlacesStrip variant="captioned" selectedId="bots" />
            </PhoneColumn>
          </Specimen>
        </Stage>
        <p className="max-w-2xl text-sm text-muted-foreground">
          The mark is hidden from screen readers. Say the same thing in
          aria-label, for example "Team · 3". On the selected inline place the
          badge moves after the name.
        </p>
      </Section>
      <Section
        title="States"
        note="A place open in another pane gets a hairline outline. Only the inline variant draws it, because a phone shows one pane."
      >
        <Stage surface="sidebar" className="flex flex-col gap-6">
          <SpecimenGrid minWidth="6rem">
            <ItemSpecimen label="Rest" />
            <ItemSpecimen label="Hover" force="hover" />
            <ItemSpecimen label="Pressed" force={["hover", "active"]} />
            <ItemSpecimen label="Focus" force="focus" />
            <ItemSpecimen label="Selected" selected />
            <ItemSpecimen label="Open elsewhere" openElsewhere />
            <ItemSpecimen label="Disabled" disabled />
          </SpecimenGrid>
          <SpecimenGrid minWidth="6rem">
            <ActionSpecimen label="Action" />
            <ActionSpecimen label="Hover" force="hover" />
            <ActionSpecimen label="Pressed" force={["hover", "active"]} />
            <ActionSpecimen label="Focus" force="focus" />
            <ActionSpecimen label="Page open" active />
            <ActionSpecimen label="Disabled" disabled />
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section
        title="Actions in a footer"
        note="NavAction is an icon button for navigation chrome. Pass it to a strip's trailing prop, or use it on its own in a sidebar footer. In a footer, open its tooltip upward with tooltipSide. active marks the action whose page is open. tooltip={null} shows no tooltip, for example while an action is being dragged."
      >
        <Stage surface="sidebar">
          <div className="flex h-40 w-64 max-w-full flex-col">
            <SidebarColumn>
              <PlacesStrip variant="inline" selectedId="team" />
            </SidebarColumn>
            <div className="mt-auto">
              <Footer />
            </div>
          </div>
        </Stage>
      </Section>
      <Section
        title="Right-click menus"
        note="Wrap a place in a span with role none, and make the span the ContextMenuTrigger. The span takes the place's room in the row, so it shrinks by the same rules, and it still opens the menu when the place is disabled."
      >
        <Stage surface="sidebar">
          <SidebarColumn>
            <NavStrip label="Places with a menu">
              {PLACES.map((place) => (
                <ContextMenu key={place.id}>
                  <ContextMenuTrigger asChild>
                    <span role="none">
                      <NavStripItem
                        icon={glyph(place.icon)}
                        label={place.label}
                        selected={place.id === "chats"}
                      />
                    </span>
                  </ContextMenuTrigger>
                  <ContextMenuContent>
                    <ContextMenuItem>Open beside</ContextMenuItem>
                  </ContextMenuContent>
                </ContextMenu>
              ))}
            </NavStrip>
          </SidebarColumn>
        </Stage>
      </Section>
      <Section
        title="Sizes"
        note="Choose Tablet or Phone above to see the touch sizes. The captioned variant is 48 px tall for both."
      >
        <Facts
          columns={["Part", "Mouse", "Touch"]}
          rows={[
            ["Inline place, height", "30 px", "36 px"],
            ["Inline place, not selected, width", "28 px", "36 px"],
            ["Inline strip, height", "36 px", "42 px"],
            ["Action in an inline strip, height", "30 px", "36 px"],
            ["Action on its own, as in a footer", "28 px", "36 px"],
            ["Captioned place or action, height", "48 px", "48 px"],
          ]}
        />
      </Section>
      <Section
        title="Long content"
        note="When an inline strip runs out of room, the icons shrink first and then the selected name is cut. A captioned name that does not fit is cut too. Keep place names to one short word."
      >
        <Stage surface="sidebar" className="flex flex-col gap-6">
          <Specimen label="Seven places, inline">
            <SidebarColumn>
              <PlacesStrip variant="inline" places={MANY_PLACES} />
            </SidebarColumn>
          </Specimen>
          <Specimen label="Seven places, captioned">
            <PhoneColumn>
              <PlacesStrip variant="captioned" places={MANY_PLACES} />
            </PhoneColumn>
          </Specimen>
        </Stage>
      </Section>
      <Section title="Keyboard">
        <Facts
          columns={["Key", "What it does"]}
          rows={[
            [
              "Tab",
              "Moves into the strip, onto the selected place. Actions sit outside the list, so Tab reaches each of them.",
            ],
            [
              "Right or Down arrow",
              "Moves focus to the next place. After the last place it wraps to the first.",
            ],
            [
              "Left or Up arrow",
              "Moves focus to the previous place. Before the first place it wraps to the last.",
            ],
            ["Home, End", "Moves focus to the first or last place."],
            ["Return or Space", "Selects the place that has focus."],
          ]}
        />
        <p className="max-w-2xl text-sm text-muted-foreground">
          The arrow keys only move focus, so passing over a place never opens
          it. Disabled places are skipped.
        </p>
      </Section>
    </CatalogPage>
  );
}
