import { useState } from "react";
import { Button } from "@omnyo/shared-ui/button";
import {
  useInlineRename,
  useRenameController,
} from "@omnyo/shared-ui/inline-rename";
import { InlineRenameEditor } from "@omnyo/shared-ui/inline-rename-editor";

export function InlineRenameExample() {
  const [name, setName] = useState("Fix the flaky auth test");
  const controller = useRenameController();

  const { editor, isEditing, startEditing } = useInlineRename(
    {
      kind: "thread",
      id: "chat-1",
      name,
      label: "Chat name",
      onSave: async (next) => setName(next),
    },
    { controller, Editor: InlineRenameEditor },
  );

  return (
    <div className="flex h-9 w-72 items-center gap-2 rounded-lg border border-border px-3 text-sm">
      {isEditing ? (
        editor
      ) : (
        <span className="min-w-0 flex-1 truncate" onDoubleClick={startEditing}>
          {name}
        </span>
      )}
      {/** Stays mounted, so Return and Esc can give it the focus back. */}
      <Button
        variant="ghost"
        size="xs"
        className={isEditing ? "invisible" : undefined}
        onClick={startEditing}
      >
        Rename
      </Button>
    </div>
  );
}
