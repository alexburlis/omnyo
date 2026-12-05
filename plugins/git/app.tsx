import { definePluginApp } from "@omnyo/plugin-sdk/app";
import { GitChangesTray } from "./GitChangesTray";

export default definePluginApp((app) => {
  app.composer.customize({
    id: "git",
    scopes: ["thread"],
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
