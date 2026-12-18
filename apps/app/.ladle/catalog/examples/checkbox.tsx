import { useId, useState } from "react";
import { Checkbox } from "@omnyo/shared-ui/checkbox";
import { Label } from "@omnyo/shared-ui/label";

const OPTIONS = ["Chats", "Projects", "Machines", "Plugin settings"];

export function CheckboxExample() {
  const id = useId();
  const [selected, setSelected] = useState(["Chats", "Projects"]);

  const all =
    selected.length === OPTIONS.length
      ? true
      : selected.length === 0
        ? false
        : "indeterminate";

  return (
    <div role="group" aria-label="Include in export" className="grid gap-2">
      <div className="flex items-center gap-2">
        <Checkbox
          id={`${id}-all`}
          checked={all}
          onCheckedChange={(next) => setSelected(next === true ? OPTIONS : [])}
        />
        <Label htmlFor={`${id}-all`}>Everything</Label>
      </div>
      {OPTIONS.map((option, index) => (
        <div key={option} className="ml-6 flex items-center gap-2">
          <Checkbox
            id={`${id}-${index}`}
            checked={selected.includes(option)}
            onCheckedChange={(next) =>
              setSelected((current) =>
                next === true
                  ? [...current, option]
                  : current.filter((item) => item !== option),
              )
            }
          />
          <Label htmlFor={`${id}-${index}`}>{option}</Label>
        </div>
      ))}
    </div>
  );
}
