import type { ExperimentalThreadInfoSectionRegistration } from "@omnyo/plugin-sdk";
import type { ComponentProps } from "react";
import { usePluginSlots } from "@/lib/plugin-slots";
import { PluginSlotMount } from "./PluginSlotMount";

export function ThreadInfoSections(
  props: ComponentProps<ExperimentalThreadInfoSectionRegistration["component"]>,
) {
  const { threadInfoSections } = usePluginSlots();

  return [...threadInfoSections]
    .sort((first, second) => (first.order ?? 0) - (second.order ?? 0))
    .map(({ component: Section, id, pluginId, generation }) => (
      <PluginSlotMount
        key={`${pluginId}/${id}/${generation}/${props.threadId}`}
        pluginId={pluginId}
        slotKind="threadInfoSection"
        slotId={id}
        instanceId={props.threadId}
        crashFallback={null}
      >
        <Section {...props} />
      </PluginSlotMount>
    ));
}
