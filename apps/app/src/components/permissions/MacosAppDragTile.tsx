import { MacosDragHandle } from "./MacosDragHandle";
import { Button } from "@omnyo/shared-ui/button";
import { cn } from "@omnyo/shared-ui/lib/utils";

export interface MacosAppDragTileProps {
  targetLabel?: string;
  onStartDrag: () => void;
  onRevealInFinder?: () => void;
  className?: string;
}

export function MacosAppDragTile({
  targetLabel = "Full Disk Access",
  onStartDrag,
  onRevealInFinder,
  className,
}: MacosAppDragTileProps) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/70 bg-muted/25 px-3 py-2.5",
        className,
      )}
    >
      <div className="min-w-[min(100%,14rem)] flex-1 space-y-1">
        <p className="text-xs font-medium text-foreground">
          Drag Omnyo into {targetLabel}
        </p>
        <p className="text-[11px] leading-4 text-muted-foreground">
          Drop this app tile onto System Settings so you do not have to search
          for Omnyo.app.
        </p>
        {onRevealInFinder ? (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            className="h-auto px-0 py-0 text-[11px] font-medium text-primary hover:bg-transparent hover:underline"
            onClick={onRevealInFinder}
          >
            Show in Finder
          </Button>
        ) : null}
      </div>

      <MacosDragHandle
        testId="macos-app-drag-tile"
        label={`Drag Omnyo into ${targetLabel}`}
        onStartDrag={onStartDrag}
      >
        <img
          src="/icon-192.png"
          alt=""
          width={24}
          height={24}
          draggable={false}
          className="size-6 shrink-0 rounded-md"
        />
        <div className="min-w-0 flex-1">
          <div className="truncate text-xs font-semibold leading-4 text-foreground">
            Omnyo
          </div>
          <div className="truncate text-[11px] leading-3.5 text-muted-foreground">
            Drag this app
          </div>
        </div>
      </MacosDragHandle>
    </div>
  );
}
