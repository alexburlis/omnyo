import { useId, useState } from "react";
import { Label } from "@omnyo/shared-ui/label";
import { RadioGroup, RadioGroupItem } from "@omnyo/shared-ui/radio-group";

const OPTIONS = [
  {
    value: "this-mac",
    label: "This Mac",
    description: "Runs in a worktree on this computer.",
  },
  {
    value: "studio",
    label: "Studio server",
    description: "Runs on the machine in the office.",
  },
  {
    value: "ask",
    label: "Ask each time",
    description: "Pick a machine when you start a chat.",
  },
];

export function RadioGroupExample() {
  const id = useId();
  const [value, setValue] = useState("this-mac");

  return (
    <div className="flex max-w-xs flex-col gap-2">
      <p id={`${id}-title`} className="text-sm font-medium">
        Run new chats on
      </p>
      <RadioGroup
        value={value}
        onValueChange={setValue}
        aria-labelledby={`${id}-title`}
      >
        {OPTIONS.map((option) => (
          <div
            key={option.value}
            className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-1"
          >
            <RadioGroupItem
              id={`${id}-${option.value}`}
              value={option.value}
              aria-describedby={`${id}-${option.value}-description`}
            />
            <Label htmlFor={`${id}-${option.value}`} className="leading-4">
              {option.label}
            </Label>
            <p
              id={`${id}-${option.value}-description`}
              className="col-start-2 text-xs text-muted-foreground"
            >
              {option.description}
            </p>
          </div>
        ))}
      </RadioGroup>
    </div>
  );
}
