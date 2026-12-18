import { useId, useState } from "react";
import { Label } from "@omnyo/shared-ui/label";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@omnyo/shared-ui/select";

export function SelectExample({
  defaultOpen = false,
}: {
  defaultOpen?: boolean;
}) {
  const id = useId();
  const [machine, setMachine] = useState("mac-studio");

  return (
    <div className="flex w-56 flex-col gap-1.5">
      <Label htmlFor={id}>Run on</Label>
      <Select
        value={machine}
        onValueChange={setMachine}
        defaultOpen={defaultOpen}
      >
        <SelectTrigger id={id}>
          <SelectValue placeholder="Choose a machine" />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            <SelectLabel>This computer</SelectLabel>
            <SelectItem value="mac-studio">Mac Studio</SelectItem>
          </SelectGroup>
          <SelectGroup>
            <SelectLabel>Remote</SelectLabel>
            <SelectItem value="fedora-tower">Fedora tower</SelectItem>
            <SelectItem value="windows-desktop">Windows desktop</SelectItem>
            <SelectItem value="build-box" disabled>
              Build box (offline)
            </SelectItem>
          </SelectGroup>
        </SelectContent>
      </Select>
    </div>
  );
}
