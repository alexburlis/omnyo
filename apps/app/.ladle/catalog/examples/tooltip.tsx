import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@omnyo/shared-ui/tooltip";

function IconAction(props: {
  label: string;
  icon: string;
  defaultOpen?: boolean;
}) {
  return (
    <Tooltip defaultOpen={props.defaultOpen}>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon" aria-label={props.label}>
          <Icon name={props.icon} aria-hidden="true" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{props.label}</TooltipContent>
    </Tooltip>
  );
}

export function TooltipExample(props: { defaultOpen?: boolean }) {
  return (
    <TooltipProvider>
      <div className="flex items-center gap-1">
        <IconAction
          label="Archive"
          icon="Archive"
          defaultOpen={props.defaultOpen}
        />
        <IconAction label="Copy link" icon="Copy" />
        <IconAction label="Delete thread" icon="Trash2" />
      </div>
    </TooltipProvider>
  );
}
