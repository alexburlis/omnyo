import { Icon } from "@omnyo/shared-ui/icon";
import { Pill } from "@omnyo/shared-ui/pill";

export function BadgeExample() {
  return (
    <div className="flex min-w-0 items-center gap-2">
      <span className="min-w-0 truncate text-sm font-medium text-foreground">
        Fix the relay reconnect
      </span>
      <Pill variant="outline" className="shrink-0">
        <span className="inline-flex items-center gap-1">
          <Icon name="Fork" aria-hidden="true" className="size-3" />
          fork
        </span>
      </Pill>
      <Pill variant="outline" className="max-w-40">
        feat/relay-reconnect-backoff
      </Pill>
    </div>
  );
}
