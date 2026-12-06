import { definePluginApp } from "@omnyo/plugin-sdk/app";
import { GitChangesChip, GitChangesTray } from "./GitChangesTray";

export default definePluginApp((app) => {
  app.composer.customize({
    id: "git",
    scopes: ["thread"],
    actions: [
      {
        id: "changes",
        experimental_placement: "status",
        component: GitChangesChip,
      },
    ],
    banners: [
      {
        id: "changes",
        chrome: "bare",
        experimental_placement: "adjacent-to-composer",
        component: GitChangesTray,
      },
    ],
  });
});
