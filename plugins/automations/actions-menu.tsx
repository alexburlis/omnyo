import {
  ResourceOverflowMenu,
  type ResourceOverflowMenuItem,
} from "@/components/ui/resource-list";

export function buildAutomationActionItems({
  runDisabledReason,
  onRunNow,
  onDelete,
}: {
  runDisabledReason?: string;
  onRunNow: () => void;
  onDelete: () => void;
}): ResourceOverflowMenuItem[] {
  return [
    {
      label: "Run now",
      icon: "Play",
      disabled: runDisabledReason !== undefined,
      disabledReason: runDisabledReason,
      onSelect: onRunNow,
    },
    { kind: "separator" },
    {
      label: "Delete",
      icon: "Trash2",
      tone: "destructive",
      onSelect: onDelete,
    },
  ];
}

export function AutomationActionsMenu({
  name,
  pending,
  runDisabledReason,
  onRunNow,
  onDelete,
}: {
  name: string;
  pending: boolean;
  runDisabledReason?: string;
  onRunNow: () => void;
  onDelete: () => void;
}) {
  return (
    <ResourceOverflowMenu
      label={`${name} actions`}
      disabled={pending}
      items={buildAutomationActionItems({
        runDisabledReason,
        onRunNow,
        onDelete,
      })}
    />
  );
}
