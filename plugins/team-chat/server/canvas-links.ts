import type {
  ExperimentalPluginRpcCallerUser,
  PluginApi,
} from "@omnyo/plugin-sdk";
import { z } from "zod";

export async function resolveCanvasItemLink(
  api: PluginApi,
  caller: ExperimentalPluginRpcCallerUser,
  itemId: string,
) {
  const projectionSchema = z.object({
    itemId: z.literal(itemId),
    node: z.object({ title: z.string().nullable() }),
  });

  const projection = projectionSchema.parse(
    await api.sdk.forCaller(caller).plugins.callRpc({
      pluginId: "canvas",
      method: "item.get",
      input: { itemId },
      outputSchema: projectionSchema,
    }),
  );

  return {
    itemId: projection.itemId,
    title: projection.node.title,
    url: `/plugins/canvas/p/item/${encodeURIComponent(projection.itemId)}`,
  };
}
