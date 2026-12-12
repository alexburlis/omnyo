import type { MarkdownPreviewLinkHandler } from "@/components/ui/markdown-link";
import type { TerminalCreateTarget } from "@omnyo/server-contract";
import { TerminalFrame } from "./TerminalFrame";
import { ThreadTerminalContent } from "./ThreadTerminalContent";
import { useThreadTerminalController } from "./useThreadTerminalController";

interface ThreadTerminalPanelProps {
  onEndTerminal?: (id: string) => void;
  autoFocus?: boolean;
  isPanelOpen: boolean;
  isPanelPersistedOpen: boolean;
  onAutoFocusHandled?: () => void;
  onOpenLink?: MarkdownPreviewLinkHandler;
  onSelectionAddToChat?: (text: string) => void;
  terminalId: string;
  target: TerminalCreateTarget;
}

export function ThreadTerminalPanel({
  onEndTerminal,
  autoFocus = false,
  isPanelOpen,
  isPanelPersistedOpen,
  onAutoFocusHandled,
  onOpenLink,
  onSelectionAddToChat,
  terminalId,
  target,
}: ThreadTerminalPanelProps) {
  const terminalController = useThreadTerminalController({
    isPanelOpen,
    isPanelPersistedOpen,
    terminalId,
    target,
  });

  const content = (
    <div className="min-h-0 flex-1 overflow-hidden bg-sidebar">
      <ThreadTerminalContent
        autoFocus={autoFocus}
        controller={terminalController}
        onAutoFocusHandled={onAutoFocusHandled}
        onOpenLink={onOpenLink}
        onSelectionAddToChat={onSelectionAddToChat}
      />
    </div>
  );

  return (
    <section
      aria-label="Terminal"
      data-app-terminal=""
      className="flex h-full min-h-0 min-w-0 flex-col bg-sidebar"
    >
      {onEndTerminal ? (
        <TerminalFrame
          session={terminalController.activeSession}
          onEnd={() => onEndTerminal(terminalId)}
        >
          {content}
        </TerminalFrame>
      ) : (
        content
      )}
    </section>
  );
}
