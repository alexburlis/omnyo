import { definePluginApp } from "@omnyo/plugin-sdk/app";
import { PlanRunBar } from "./plan-runs";
import { PlanSettings } from "./plan-settings";

export default definePluginApp((app) => {
  app.slots.settingsSection({
    id: "plan-execution",
    title: "Plan execution defaults",
    component: PlanSettings,
  });
  app.composer.customize({
    id: "plan-runs",
    scopes: ["thread"],
    banners: [
      {
        id: "plan-runs",
        chrome: "bare",
        experimental_placement: "adjacent-to-composer",
        component: PlanRunBar,
      },
    ],
  });
});
