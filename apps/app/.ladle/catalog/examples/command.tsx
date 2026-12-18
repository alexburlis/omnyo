import { useState } from "react";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@omnyo/shared-ui/command";
import { Icon } from "@omnyo/shared-ui/icon";

const RECENT = ["feat/design-system-library", "fix/queue-timeouts"];

const OTHER = ["main", "release/1.0", "chore/update-deps"];

export function CommandExample() {
  const [branch, setBranch] = useState("feat/design-system-library");

  const renderBranch = (name: string) => (
    <CommandItem
      key={name}
      value={name}
      aria-current={name === branch ? "true" : undefined}
      onSelect={() => setBranch(name)}
    >
      <Icon name="GitBranch" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate">{name}</span>
      {name === branch ? <Icon name="Check" aria-hidden="true" /> : null}
    </CommandItem>
  );

  return (
    <Command label="Branches" className="w-72 border border-border">
      <CommandInput placeholder="Search branches" />
      <CommandList>
        <CommandEmpty>No branches match.</CommandEmpty>
        <CommandGroup heading="Recent">{RECENT.map(renderBranch)}</CommandGroup>
        <CommandGroup heading="All branches">
          {OTHER.map(renderBranch)}
        </CommandGroup>
      </CommandList>
    </Command>
  );
}
