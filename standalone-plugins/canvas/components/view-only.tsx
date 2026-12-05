import { experimental_Icon as Icon } from "@omnyo/plugin-sdk/app";
import { Button } from "@omnyo/shared-ui/button";

export function ViewOnlyBanner({ ownerName }: { ownerName: string | null }) {
  return (
    <div className="flex shrink-0 items-center gap-2 border-b border-border bg-muted px-4 py-2 text-sm text-muted-foreground">
      <Icon name="Eye" className="size-4" aria-hidden />
      <span>View only. Ask {ownerName ?? "the canvas owner"} if you need to edit it.</span>
    </div>
  );
}

export function CanvasUnavailable({ onBack }: { onBack: () => void }) {
  return (
    <section className="grid h-full place-content-center gap-3 p-6 text-center">
      <h2 className="text-base font-semibold">Canvas not available</h2>
      <p className="text-sm text-muted-foreground">
        It doesn't exist, or it isn't shared with you.
      </p>
      <Button variant="outline" className="justify-self-center" onClick={onBack}>
        Back to Canvas
      </Button>
    </section>
  );
}

export function ItemUnavailable({ onBack }: { onBack?: () => void }) {
  return (
    <section className="grid h-full place-content-center gap-3 p-6 text-center">
      <h2 className="text-base font-semibold">Item not available</h2>
      <p className="text-sm text-muted-foreground">
        It doesn't exist, or it isn't shared with you.
      </p>
      {onBack ? (
        <Button variant="outline" className="justify-self-center" onClick={onBack}>
          Back to shared items
        </Button>
      ) : null}
    </section>
  );
}
