import { useEffect, useState } from "react";
import { Button } from "@omnyo/shared-ui/button";
import { Notice } from "@omnyo/shared-ui/notice";
import { useConnectionProblem } from "@/hooks/useConnectionProblem";
import { wsManager } from "@/lib/ws";

function useBrowserOffline(): boolean {
  const [offline, setOffline] = useState(() =>
    typeof navigator !== "undefined" ? navigator.onLine === false : false,
  );

  useEffect(() => {
    const onOnline = () => setOffline(false);
    const onOffline = () => setOffline(true);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);

    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, []);

  return offline;
}

export function ServerConnectionBanner() {
  const browserOffline = useBrowserOffline();
  const { problem } = useConnectionProblem();

  if (!browserOffline && problem === null) {
    return null;
  }

  const heading = browserOffline ? "You’re offline" : problem!.title;

  const detail = browserOffline
    ? "Check your internet connection. Changes will resume once you’re back online."
    : problem!.details.join(" · ");

  return (
    <div
      data-testid="server-connection-banner"
      className="shrink-0 px-4 pt-2 md:px-5"
    >
      <Notice
        tone={browserOffline ? "warning" : "error"}
        role="status"
        heading={heading}
        actions={
          <Button
            type="button"
            variant="soft"
            size="xs"
            onClick={() => wsManager.reconnectNow()}
          >
            Retry now
          </Button>
        }
      >
        {detail}
      </Notice>
    </div>
  );
}
