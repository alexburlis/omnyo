import { NAVIGATION_ICONS } from "@/components/ui/navigation-icons";
import { definePluginApp } from "@omnyo/plugin-sdk/app";
import { TasksAppShell } from "./shell/app-shell.js";
import { TasksSidebarAccessory } from "./shell/sidebar-accessory.js";
import { TasksNavigationPanel } from "./shell/navigation-panel.js";
import { TaskDirectiveCard, TaskEmbedPanel } from "./views/embed/index.js";
import { useWorkBadge, useWorkNeedsYou } from "./views/work/needs-you.js";

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "tasks",
    title: "Work",
    icon: NAVIGATION_ICONS.work,
    path: "tasks",
    component: TasksAppShell,
    experimental_useBadge: useWorkBadge,
    experimental_sidebarAccessory: TasksSidebarAccessory,
    fixedTabs: [
      {
        panelId: "tasks",
        id: "navigation",
        title: "Navigation",
        icon: NAVIGATION_ICONS.work,
        component: TasksNavigationPanel,
        layout: "flush",
      },
    ],
  });
  app.slots.experimental_needsYouSource({
    id: "work-reviews",
    useItems: useWorkNeedsYou,
  });
  app.slots.threadPanelAction({
    id: "task",
    title: "Task",
    icon: "ListTodo",
    component: TaskEmbedPanel,
  });
  app.slots.messageDirective({ id: "task", component: TaskDirectiveCard });
});
