import { defineSplit } from "@/lib/define-split";

export const NeedsYouRoute = defineSplit({
  id: "needs-you-route",
  load: () => import("./NeedsYouPage").then((module) => module.default),
  loading: () => null,
});
