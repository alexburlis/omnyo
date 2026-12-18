import { useState } from "react";
import { Button } from "@omnyo/shared-ui/button";
import { CollapsibleSection } from "@omnyo/shared-ui/section-header";

const CHATS = [
  "Rename the onboarding step",
  "Update the docs",
  "Tidy branches",
];

export function SectionExample() {
  const [isOpen, setIsOpen] = useState(true);

  return (
    <CollapsibleSection
      title="Ready to archive"
      count={CHATS.length}
      countLabel={`${CHATS.length} chats`}
      open={isOpen}
      onOpenChange={setIsOpen}
      actions={
        <Button size="xs" variant="ghost">
          Archive all
        </Button>
      }
    >
      <ul className="flex flex-col py-1">
        {CHATS.map((chat) => (
          <li
            key={chat}
            className="flex h-8 items-center px-2.5 text-sm text-foreground"
          >
            {chat}
          </li>
        ))}
      </ul>
    </CollapsibleSection>
  );
}
