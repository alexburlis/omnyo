import type { DiffProps } from "@omnyo/plugin-sdk";
import { defineSplit } from "@/lib/define-split";

export const PluginDiff = defineSplit<DiffProps>({
  id: "playground-plugin-diff",
  load: () =>
    import("../../src/components/plugin/PluginDiff").then((m) => m.PluginDiff),
  loading: ({ patch }) => <pre>{patch}</pre>,
});
