import { createServerFn } from "@tanstack/react-start";

import { workflowCatalog } from "../workflow-catalog/entries.server";
import { exploreCatalog } from "./entries.server";

const slugInput = (input: string) => (typeof input === "string" ? input : "");

export const getSiteNavigation = createServerFn({ method: "GET" }).handler(
  () => ({
    workflows: workflowCatalog.listings.length > 0,
    explore: exploreCatalog.items.length > 0,
  }),
);

export const listExploreItems = createServerFn({ method: "GET" }).handler(
  () => exploreCatalog.items,
);

export const getExplorePrompt = createServerFn({ method: "GET" })
  .validator(slugInput)
  .handler(({ data }) => exploreCatalog.promptDetail(data));

export const getExplorePlugin = createServerFn({ method: "GET" })
  .validator(slugInput)
  .handler(({ data }) => exploreCatalog.pluginDetail(data));

export const getExploreSkill = createServerFn({ method: "GET" })
  .validator(slugInput)
  .handler(({ data }) => exploreCatalog.skillDetail(data));
