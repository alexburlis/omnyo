import { ControlPreferences } from "./ComposerToolbar";
import { useCallback, useRef, useState, type ComponentProps } from "react";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@omnyo/shared-ui/context-menu";
import { Button } from "@omnyo/shared-ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@omnyo/shared-ui/tooltip";
import { Icon } from "@omnyo/shared-ui/icon";
import { Popover, PopoverAnchor } from "@omnyo/shared-ui/popover";
import { MicrophonePreferencesSplit } from "./MicrophonePreferencesSplit";
import { MicrophonePreferencesPopoverContent } from "./MicrophonePreferencesPopoverContent";

export function VoiceInputButton({
  warning,
  ...props
}: ComponentProps<typeof Button> & {
  warning: string | null;
}) {
  const [surface, setSurface] = useState<"closed" | "warning" | "menu">(
    "closed",
  );

  const [recoveredWarning, setRecoveredWarning] = useState<string | null>(null);
  const visibleWarning = recoveredWarning === warning ? null : warning;

  const handleCaptureReady = useCallback(
    () => setRecoveredWarning(warning),
    [warning],
  );

  const triggerRef = useRef<HTMLButtonElement>(null);

  return (
    <Popover
      open={surface === "warning"}
      onOpenChange={(open) => setSurface(open ? "warning" : "closed")}
    >
      <ContextMenu
        nativeMenu={false}
        modal={false}
        open={surface === "menu"}
        onOpenChange={(open) => setSurface(open ? "menu" : "closed")}
      >
        <PopoverAnchor asChild>
          <ContextMenuTrigger
            asChild
            shouldOpen={(event) =>
              triggerRef.current?.contains(event.target as Node) === true
            }
          >
            <span
              className="relative inline-flex shrink-0"
              {...MicrophonePreferencesSplit.intentProps}
            >
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    {...props}
                    ref={triggerRef}
                    className={cn("relative", props.className)}
                    aria-label={
                      visibleWarning
                        ? "Microphone warning: open voice preferences"
                        : props["aria-label"]
                    }
                    onClick={(event) => {
                      if (visibleWarning) {
                        setSurface("warning");
                      } else {
                        setRecoveredWarning(null);
                        props.onClick?.(event);
                      }
                    }}
                    aria-description="Right-click or press Shift+F10 for voice preferences"
                  >
                    {props.children}
                    {visibleWarning ? (
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute bottom-0 right-0 flex size-4 items-center justify-center rounded-full bg-background text-destructive-text"
                      >
                        <Icon name="AlertTriangle" className="size-3" />
                      </span>
                    ) : null}
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  {visibleWarning ? (
                    <>
                      <span className="block">{visibleWarning}</span>
                      <span className="block">
                        Click to open voice preferences.
                      </span>
                    </>
                  ) : (
                    "Start voice input · Right-click for voice preferences"
                  )}
                </TooltipContent>
              </Tooltip>
            </span>
          </ContextMenuTrigger>
        </PopoverAnchor>
        <ContextMenuContent
          aria-label="Voice preferences"
          data-composer-control-menu=""
          scrollable
          className="w-80 max-w-[calc(100vw-1rem)]"
        >
          {visibleWarning && (
            <p role="status" className="p-2 text-sm text-destructive-text">
              {visibleWarning}
            </p>
          )}
          <MicrophonePreferencesSplit
            contextMenu
            open={surface === "menu"}
            onCaptureReady={handleCaptureReady}
          />
          <ContextMenuSeparator />
          <ControlPreferences name="Voice" />
          <ContextMenuItem>
            <Icon name="X" />
            Close voice preferences
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
      <MicrophonePreferencesPopoverContent
        open={surface === "warning"}
        onClose={() => setSurface("closed")}
        warning={visibleWarning}
        onCaptureReady={handleCaptureReady}
        align="end"
        side="top"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          triggerRef.current?.focus();
        }}
      />
    </Popover>
  );
}
