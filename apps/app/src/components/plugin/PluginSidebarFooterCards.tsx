import { Fragment, memo, type Ref } from "react";
import type { ExperimentalSidebarFooterCardProps } from "@omnyo/plugin-sdk";
import {
  usePluginSlots,
  type ExperimentalSidebarFooterCardSlot,
} from "@/lib/plugin-slots";
import { PluginSlotMount } from "./PluginSlotMount";

type CardPlacement = NonNullable<
  ExperimentalSidebarFooterCardProps["experimental_placement"]
>;

export type SidebarFooterCardPlacement =
  | "sidebar"
  | "presence"
  | "usage"
  | "footer"
  | "status"
  | "feedback"
  | "avatar";

const PluginSidebarFooterCard = memo(function PluginSidebarFooterCard({
  slot,
  placement,
}: {
  slot: ExperimentalSidebarFooterCardSlot;
  placement: CardPlacement;
}) {
  const Component = slot.component;

  return (
    <PluginSlotMount
      pluginId={slot.pluginId}
      slotKind="sidebarFooterCard"
      slotId={slot.id}
      crashFallback={null}
    >
      <Component experimental_placement={placement} />
    </PluginSlotMount>
  );
});

function isPresenceCard(slot: ExperimentalSidebarFooterCardSlot): boolean {
  return slot.pluginId === "team-chat" && slot.id === "presence";
}

function isUsageCard(slot: ExperimentalSidebarFooterCardSlot): boolean {
  return slot.pluginId === "omnyo--account-usage" && slot.id === "usage";
}

function isResourcesCard(slot: ExperimentalSidebarFooterCardSlot): boolean {
  return slot.pluginId === "resources";
}

function isSidebarFilterCard(slot: ExperimentalSidebarFooterCardSlot): boolean {
  return slot.pluginId === "chat-topics" && slot.id === "tag-filter";
}

function isFeedbackCard(slot: ExperimentalSidebarFooterCardSlot): boolean {
  return slot.pluginId === "self-improvement" && slot.id === "select";
}

function otherCards(
  cards: readonly ExperimentalSidebarFooterCardSlot[],
): ExperimentalSidebarFooterCardSlot[] {
  return cards.filter(
    (slot) =>
      !isPresenceCard(slot) &&
      !isFeedbackCard(slot) &&
      !isUsageCard(slot) &&
      !isResourcesCard(slot) &&
      !isSidebarFilterCard(slot),
  );
}

function cardsForPlacement(
  cards: readonly ExperimentalSidebarFooterCardSlot[],
  placement: SidebarFooterCardPlacement,
): ExperimentalSidebarFooterCardSlot[] {
  switch (placement) {
    case "presence":
      return cards.filter(isPresenceCard);
    case "sidebar":
      return otherCards(cards);
    case "feedback":
      return cards.filter(isFeedbackCard);
    case "usage":
    case "avatar":
      return cards.filter(isUsageCard);
    case "footer":
      return cards.filter(isResourcesCard);
    case "status":
      return [...cards.filter(isUsageCard), ...cards.filter(isResourcesCard)];
  }
}

const PLACEMENT_CLASS: Record<SidebarFooterCardPlacement, string> = {
  presence: "contents",
  sidebar: "contents",
  feedback: "contents",
  usage: "flex h-full items-center",
  footer: "flex h-full shrink-0 items-center gap-4",
  status: "flex h-full items-center gap-2.5",
  avatar: "contents",
};

const GROUP_LABEL: Record<SidebarFooterCardPlacement, string | undefined> = {
  presence: undefined,
  sidebar: undefined,
  feedback: undefined,
  usage: undefined,
  footer: "Live resources",
  status: "Live usage and resources",
  avatar: undefined,
};

function FooterDivider() {
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      className="h-3.5 w-px shrink-0 bg-border-seam"
    />
  );
}

export function PluginSidebarFooterCards({
  placement = "sidebar",
  ref,
}: {
  placement?: SidebarFooterCardPlacement;
  ref?: Ref<HTMLDivElement>;
}) {
  const { sidebarFooterCards } = usePluginSlots();

  const cards = cardsForPlacement(sidebarFooterCards, placement);

  if (cards.length === 0) return null;

  const cardPlacement: CardPlacement =
    placement === "presence" || placement === "status" || placement === "usage"
      ? "footer"
      : placement === "feedback"
        ? "rail"
        : placement;

  const groupLabel = GROUP_LABEL[placement];
  const divides = groupLabel !== undefined;

  return (
    <div
      ref={ref}
      data-omnyo-plugin-sidebar-footer-cards=""
      data-placement={placement}
      role={groupLabel === undefined ? undefined : "group"}
      aria-label={groupLabel}
      className={PLACEMENT_CLASS[placement]}
    >
      {cards.map((slot, index) => (
        <Fragment key={`${slot.pluginId}/${slot.id}/${slot.generation}`}>
          {divides && index > 0 ? <FooterDivider /> : null}
          <PluginSidebarFooterCard slot={slot} placement={cardPlacement} />
        </Fragment>
      ))}
    </div>
  );
}

export function PluginFooterSidebarCards() {
  const { sidebarFooterCards } = usePluginSlots();

  return sidebarFooterCards
    .filter(isSidebarFilterCard)
    .map((slot) => (
      <PluginSidebarFooterCard
        key={`${slot.pluginId}/${slot.id}/${slot.generation}`}
        slot={slot}
        placement="footer"
      />
    ));
}
