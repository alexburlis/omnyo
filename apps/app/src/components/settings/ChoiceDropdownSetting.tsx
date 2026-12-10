import { useId, type ReactNode } from "react";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { COARSE_POINTER_ICON_SIZE_CLASS } from "@omnyo/shared-ui/coarse-pointer-sizing";
import { Button } from "@omnyo/shared-ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@omnyo/shared-ui/dropdown-menu";
import { SettingsWithControl } from "@/components/ui/settings-section";

interface ChoiceDropdownOption {
  key: string;
  title: string;
  description: string;
  disabled?: boolean;
}

export function ChoiceDropdownSetting({
  label,
  description,
  triggerAriaLabel,
  options,
  selected,
  onSelect,
  disabled = false,
  children,
}: {
  label: string;
  description: ReactNode;
  triggerAriaLabel: string;
  options: readonly ChoiceDropdownOption[];
  selected: Pick<ChoiceDropdownOption, "key" | "title">;
  onSelect: (key: string) => void;
  disabled?: boolean;
  children?: ReactNode;
}) {
  const labelId = useId();

  return (
    <SettingsWithControl
      label={label}
      labelId={labelId}
      description={description}
    >
      <div className="flex w-full min-w-0 items-center gap-2 @min-[36rem]/settings:w-auto">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="outline"
              size="sm"
              className="min-w-0 flex-1 justify-between @min-[36rem]/settings:w-40 @min-[36rem]/settings:flex-none"
              aria-label={
                triggerAriaLabel && triggerAriaLabel !== label
                  ? triggerAriaLabel
                  : undefined
              }
              aria-labelledby={
                triggerAriaLabel && triggerAriaLabel !== label
                  ? undefined
                  : labelId
              }
              aria-description={selected.title}
              disabled={disabled}
            >
              <span className="min-w-0 truncate">{selected.title}</span>
              <Icon
                name="ChevronDown"
                className="size-3.5 text-muted-foreground"
              />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-72">
            {options.map((option) => (
              <DropdownMenuItem
                key={option.key}
                disabled={option.disabled}
                onSelect={() => onSelect(option.key)}
                className="flex items-start gap-2"
              >
                <span className="flex min-w-0 flex-col">
                  <span className="truncate">{option.title}</span>
                  <span className="truncate text-xs text-muted-foreground">
                    {option.description}
                  </span>
                </span>
                <Icon
                  name="Check"
                  className={cn(
                    "ml-auto mt-0.5",
                    selected.key !== option.key && "opacity-0",
                    COARSE_POINTER_ICON_SIZE_CLASS,
                  )}
                />
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        {children}
      </div>
    </SettingsWithControl>
  );
}
