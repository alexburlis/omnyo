import { type ResourceOverflowMenuItem } from "@/components/ui/resource-list";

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
