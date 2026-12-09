import { definePluginApp } from "@omnyo/plugin-sdk/app";
import { GitChangesChip } from "./GitChangesTray";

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
  });
});
