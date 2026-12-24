import type { ReactElement, ReactNode } from "react";
import type { PermissionMode } from "@omnyo/domain";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@omnyo/shared-ui/tooltip";
import { OptionPicker } from "@/components/pickers/OptionPicker";
import { PERMISSION_MODE_OPTIONS } from "@/lib/permission-mode-options";

export function MachineControlHint({
  help,
  children,
}: {
  help: string;
  children: ReactElement;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent data-machine-control-hint="">{help}</TooltipContent>
    </Tooltip>
  );
}

export function MachineRowSwitch({
  label,
  help,
  children,
}: {
  label: string;
  help: string;
  children: ReactNode;
}) {
  return (
    <MachineControlHint help={help}>
      <label className="flex min-h-7 cursor-pointer items-center justify-between gap-2 rounded-lg bg-state-hover px-2.5 py-1.5 text-xs font-medium text-foreground hover:bg-state-active has-disabled:cursor-default has-disabled:text-muted-foreground pointer-coarse:min-h-9">
        {label}
        {children}
      </label>
    </MachineControlHint>
  );
}

const PERMISSION_MODE_PRESENTATION: Record<
  PermissionMode,
  (typeof PERMISSION_MODE_OPTIONS)[number]
> = Object.fromEntries(
  PERMISSION_MODE_OPTIONS.map((option) => [option.value, option]),
) as Record<PermissionMode, (typeof PERMISSION_MODE_OPTIONS)[number]>;

export function MachinePermissionPicker({
  hostName,
  value,
  disabled,
  onChange,
}: {
  hostName: string;
  value: PermissionMode;
  disabled: boolean;
  onChange?: (mode: PermissionMode) => void;
}) {
  const permission = PERMISSION_MODE_PRESENTATION[value];
  const label = `Permission limit for ${hostName}: ${permission.label}`;

  return (
    <MachineControlHint help={label}>
      <span className="inline-flex">
        <OptionPicker
          modal={false}
          align="end"
          label={`Permission limit for ${hostName}`}
          value={value}
          disabled={disabled || onChange === undefined}
          onChange={(next) => onChange?.(next)}
          options={PERMISSION_MODE_OPTIONS.map((option) => ({
            value: option.value,
            label: option.label,
            description: option.description,
            tone: option.tone,
            menuIconName: option.iconName,
          }))}
          trigger={
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={label}
              disabled={disabled || onChange === undefined}
              className={cn(
                "shrink-0",
                permission.tone === "warning"
                  ? "bg-warning/10 text-warning-text hover:bg-warning/20 hover:text-warning-text"
                  : "text-muted-foreground",
              )}
            >
              <Icon name={permission.iconName} aria-hidden className="size-4" />
            </Button>
          }
        />
      </span>
    </MachineControlHint>
  );
}
