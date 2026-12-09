import { useEffect, useRef } from "react";
import { Button } from "@omnyo/shared-ui/button";
import { useAppCommandRunner } from "@/components/commands/AppCommandProvider";
import { NativeShellPage } from "./NativeShellPage";

/**
 * The Search tab opens the existing chat search once, as soon as its command
 * handler is registered. Closing it leaves this page, whose button opens the
 * search again.
 */
export function NativeShellSearchPage() {
  const commands = useAppCommandRunner();
  const openedRef = useRef(false);

  useEffect(() => {
    if (openedRef.current) return;
    openedRef.current = commands.dispatch("thread.search", null);
  }, [commands]);

  return (
    <NativeShellPage title="Search" testId="native-shell-search">
      <div className="px-4">
        <Button
          variant="outline"
          className="w-full"
          onClick={() => commands.dispatch("thread.search", null)}
        >
          Search chats
        </Button>
      </div>
    </NativeShellPage>
  );
}
