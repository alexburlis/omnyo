import { useCallback, useEffect, useRef, useState } from "react";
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
  const [unavailable, setUnavailable] = useState(false);

  const openSearch = useCallback(() => {
    const dispatched = commands.dispatch("thread.search", null);
    setUnavailable(!dispatched);

    return dispatched;
  }, [commands]);

  useEffect(() => {
    if (openedRef.current) return;

    if (openSearch()) {
      openedRef.current = true;
    }
  }, [openSearch]);

  return (
    <NativeShellPage title="Search" testId="native-shell-search">
      <div className="space-y-2 px-4">
        <Button
          variant="outline"
          className="w-full"
          onClick={() => {
            openSearch();
          }}
        >
          Search chats
        </Button>
        {unavailable ? (
          <p
            role="status"
            className="text-center text-xs text-muted-foreground"
          >
            Search isn’t available on this screen yet. Try opening a workspace
            first.
          </p>
        ) : null}
      </div>
    </NativeShellPage>
  );
}
