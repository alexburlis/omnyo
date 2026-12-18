import { useState } from "react";
import { Button } from "@omnyo/shared-ui/button";
import { Notice } from "@omnyo/shared-ui/notice";

export function NoticeExample() {
  const [isInstalling, setIsInstalling] = useState(false);

  return (
    <Notice
      tone="warning"
      heading="Codex CLI is not installed"
      actions={
        <>
          <Button variant="ghost" size="xs" disabled={isInstalling}>
            Use Claude
          </Button>
          <Button
            variant="soft"
            size="xs"
            disabled={isInstalling}
            onClick={() => {
              setIsInstalling(true);
              window.setTimeout(() => setIsInstalling(false), 1500);
            }}
          >
            {isInstalling ? "Installing" : "Install"}
          </Button>
        </>
      }
    >
      Install it on this machine to start chats with Codex.
    </Notice>
  );
}
