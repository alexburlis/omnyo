import { FLOATING_PLACEMENT } from "@omnyo/shared-ui/surface-styles";
import type { ComponentProps } from "react";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { PopoverContent } from "@omnyo/shared-ui/popover";
import { MicrophonePreferencesSplit } from "./MicrophonePreferencesSplit";

export function MicrophonePreferencesPopoverContent({
  open,
  onClose,
  warning,
  onCaptureReady,
  ...props
}: ComponentProps<typeof PopoverContent> & {
  open: boolean;
  onClose: () => void;
  warning: string | null;
  onCaptureReady?: () => void;
}) {
  return (
    <PopoverContent
      aria-label="Voice preferences"
      mobileTitle="Voice preferences"
      sideOffset={FLOATING_PLACEMENT.gap.detached}
      className="w-80 p-4"
      {...props}
    >
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">Microphone</h2>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Close voice preferences"
            onClick={onClose}
          >
            <Icon name="X" className="size-4" />
          </Button>
        </div>
        {warning ? (
          <p role="status" className="text-sm text-destructive-text">
            {warning}
          </p>
        ) : null}
        <MicrophonePreferencesSplit
          open={open}
          onCaptureReady={onCaptureReady}
        />
      </div>
    </PopoverContent>
  );
}
