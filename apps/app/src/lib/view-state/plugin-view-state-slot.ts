import type { ExperimentalViewStateSlot, JsonValue } from "@omnyo/plugin-sdk";
import { usePluginId } from "@/components/plugin/plugin-context";
import { useViewStateSlot } from "./use-view-state-slot";

/**
 * `experimental_useViewStateSlot`: the host view-state store, with slot ids
 * namespaced by the calling plugin so plugins never read each other's or
 * Omnyo's own snapshots.
 */
export function usePluginViewStateSlot<Value extends JsonValue>(
  slotId: string,
  validate: (value: JsonValue) => value is Value,
): ExperimentalViewStateSlot<Value> {
  const pluginId = usePluginId();

  return useViewStateSlot(
    `plugin:${pluginId}:${slotId}`,
    (value: unknown): value is Value => validate(value as JsonValue),
  );
}
