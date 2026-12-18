import { Button } from "@omnyo/shared-ui/button";
import { Kbd } from "@omnyo/shared-ui/kbd";

export function KbdExample() {
  return (
    <div className="flex flex-col items-start gap-3">
      <Button variant="outline" aria-keyshortcuts="Meta+K">
        Search chats
        <Kbd variant="soft">⌘K</Kbd>
      </Button>
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        Close the panel
        <Kbd>Esc</Kbd>
      </div>
    </div>
  );
}
