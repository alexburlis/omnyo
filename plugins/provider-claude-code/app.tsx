import { definePluginApp } from "@omnyo/plugin-sdk/app";
import { McpElicitationForm } from "@/components/ui/mcp-elicitation-form";

export default definePluginApp((app) => {
  app.slots.pendingInteraction({
    id: "mcp-elicitation",
    component: McpElicitationForm,
  });
});
