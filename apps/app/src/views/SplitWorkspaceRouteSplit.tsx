import { defineSplit } from "@/lib/define-split";

export const SplitWorkspaceRoute = defineSplit({
  id: "workspace-route",
  load: () => import("./SplitWorkspaceRoute").then((module) => module.default),
  loading: () => null,
});
