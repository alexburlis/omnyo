import { useId, useState } from "react";
import { Button } from "@omnyo/shared-ui/button";
import { Label } from "@omnyo/shared-ui/label";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@omnyo/shared-ui/popover";
import { Switch } from "@omnyo/shared-ui/switch";

export function PopoverExample({
  defaultOpen = false,
}: {
  defaultOpen?: boolean;
}) {
  const id = useId();
  const [showsArchived, setShowsArchived] = useState(false);
  const [groupsByProject, setGroupsByProject] = useState(true);

  return (
    <Popover defaultOpen={defaultOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline">Display</Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="flex w-64 flex-col gap-3">
        <div className="flex items-center justify-between gap-4">
          <Label htmlFor={`${id}-archived`}>Show archived</Label>
          <Switch
            id={`${id}-archived`}
            checked={showsArchived}
            onCheckedChange={setShowsArchived}
          />
        </div>
        <div className="flex items-center justify-between gap-4">
          <Label htmlFor={`${id}-project`}>Group by project</Label>
          <Switch
            id={`${id}-project`}
            checked={groupsByProject}
            onCheckedChange={setGroupsByProject}
          />
        </div>
      </PopoverContent>
    </Popover>
  );
}
