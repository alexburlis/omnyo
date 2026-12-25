import type { ComponentType } from "react";
import type { ResolvedComposerPopup } from "@/lib/plugin-slot-resolvers";
import { PluginSlotMount } from "./PluginSlotMount";

export function PluginComposerPopup({
  contribution,
  initialSkillQuery,
  onClose,
}: {
  contribution: ResolvedComposerPopup;
  initialSkillQuery?: string;
  onClose(): void;
}) {
  const { pluginId, popup } = contribution;

  const Content: ComponentType<{ initialSkillQuery?: string }> =
    popup.component;

  return (
    <div className="overflow-hidden rounded-xl text-popover-foreground">
      <PluginSlotMount
        pluginId={pluginId}
        slotKind="composerPopup"
        slotId={popup.id}
        pendingFallback={
          <div
            role="status"
            className="flex min-h-12 items-center gap-2 px-3 py-2 text-xs text-muted-foreground"
          >
            Loading…
          </div>
        }
        crashFallback={
          <button type="button" onClick={onClose}>
            Close popup
          </button>
        }
      >
        {initialSkillQuery === undefined ? (
          <popup.component />
        ) : (
          <Content initialSkillQuery={initialSkillQuery} />
        )}
      </PluginSlotMount>
    </div>
  );
}
