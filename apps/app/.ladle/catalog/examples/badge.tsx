import { Badge } from "@omnyo/shared-ui/badge";
import { Icon } from "@omnyo/shared-ui/icon";

export function BadgeExample() {
  return (
    <div className="flex min-w-0 items-center gap-2">
      <span className="min-w-0 truncate text-sm font-medium text-foreground">
        Fix the relay reconnect
      </span>
      <Badge variant="outline" className="shrink-0">
        <span className="flex items-center gap-1">
          <Icon name="Fork" aria-hidden="true" className="size-3" />
          fork
        </span>
      </Badge>
      <Badge variant="outline" className="max-w-40">
        feat/relay-reconnect-backoff
      </Badge>
    </div>
  );
}
