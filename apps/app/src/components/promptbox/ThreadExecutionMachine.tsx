import { useHostDaemon } from "@/hooks/useHostDaemon";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@omnyo/shared-ui/popover";
import { useInterfaceOption } from "@/lib/interface-detail";
import { useHosts, usePrimaryHost } from "@/hooks/queries/host-queries";
import { COMPOSER_TOOL_BUTTON_CLASS } from "./composer-tool-button";

export function useDefaultMachineId() {
  const { localHostId } = useHostDaemon();
  const primary = usePrimaryHost();

  return localHostId ?? primary?.id;
}

export function ThreadExecutionMachine({
  hostId,
  nonDefaultOnly = false,
}: {
  hostId: string;
  nonDefaultOnly?: boolean;
}) {
  const defaultMachineId = useDefaultMachineId();
  const hideDefaultName = !useInterfaceOption("machineName");
  const hosts = useHosts();
  const host = hosts.data?.find((candidate) => candidate.id === hostId);
  const name = host?.name ?? "Unresolved machine";

  const otherMachine =
    defaultMachineId !== hostId || host?.status !== "connected";

  if (nonDefaultOnly && !otherMachine) return null;
  const showName = otherMachine || !hideDefaultName;

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size={nonDefaultOnly ? "sm" : "icon"}
          className={
            nonDefaultOnly
              ? "h-7 min-w-9 max-w-36 gap-1 px-2 text-xs font-normal text-muted-foreground hover:text-foreground"
              : showName
                ? "h-7 w-auto max-w-36 gap-1 px-1.5 text-xs"
                : COMPOSER_TOOL_BUTTON_CLASS
          }
          aria-label={`Execution machine: ${name}`}
        >
          <Icon name="Laptop" className="size-3.5 shrink-0" aria-hidden />
          {showName ? <span className="truncate">{name}</span> : null}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64 p-3 text-xs">
        <p className="font-medium">{name}</p>
        <p className="mt-1 text-muted-foreground">
          {host
            ? `${host.status === "connected" ? "Connected" : "Disconnected"}. This chat runs on this machine.`
            : hosts.isPending
              ? "Loading this chat's execution machine…"
              : "This chat's execution machine is unavailable."}
        </p>
      </PopoverContent>
    </Popover>
  );
}
