import { definePluginApp } from "@omnyo/plugin-sdk/app";
import { ChatImportPanel } from "./src/ui/ChatImportPanel.js";
import {
  CLI_PANEL,
  ExternalChatCard,
  ExternalChats,
  useProjectChats,
} from "./src/ui/ExternalChats.js";

function SettingsChatImportPanel() {
  return <ChatImportPanel />;
}

function OnboardingChatImportPanel() {
  return <ChatImportPanel embedded />;
}

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: CLI_PANEL,
    path: CLI_PANEL,
    title: "CLI chats",
    icon: "Terminal",
    component: ExternalChats,
  });
  app.slots.experimental_sidebarFooterCard({
    id: CLI_PANEL,
    component: ExternalChatCard,
  });
  app.slots.experimental_projectSidebarItems({
    id: CLI_PANEL,
    useItems: useProjectChats,
  });
  app.slots.settingsSection({
    id: "import",
    title: "Import chats",
    description:
      "Bring recent Codex CLI and Claude Code chats into Omnyo and continue them here.",
    component: SettingsChatImportPanel,
  });
  app.slots.settingsSection({
    id: "onboarding-import",
    experimental_page: "onboarding",
    title: "Import chats",
    component: OnboardingChatImportPanel,
  });
});
