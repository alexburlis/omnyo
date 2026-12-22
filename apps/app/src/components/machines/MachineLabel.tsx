import type { Host } from "@omnyo/domain";
import { Icon, type BuiltinIconName } from "@omnyo/shared-ui/icon";
import {
  PLATFORM_LABELS,
  PlatformMark,
} from "@omnyo/shared-ui/machine-platform-icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  MachineProviderIcon,
  type MachineProviderPresentation,
} from "@/components/plugin/MachineProviderIcon";

export type MachineLabelHost = Pick<
  Host,
  "machineProviderId" | "name" | "type" | "platform"
>;

export { PLATFORM_LABELS };

export function MachineIcon({
  host,
  machineProvider,
  className,
}: {
  host: MachineLabelHost;
  machineProvider?: MachineProviderPresentation | null;
  className?: string;
}) {
  if (host.platform && host.platform !== "unknown") {
    return (
      <svg
        viewBox="0 0 24 24"
        fill="currentColor"
        role="img"
        aria-label={PLATFORM_LABELS[host.platform] ?? undefined}
        data-platform={host.platform}
        className={cn("size-3.5 shrink-0", className)}
      >
        <PlatformMark platform={host.platform} />
      </svg>
    );
  }

  const provider =
    host.type === "ephemeral" && host.machineProviderId !== null
      ? machineProvider?.id === host.machineProviderId
        ? machineProvider
        : {
            id: host.machineProviderId,
            displayName: host.machineProviderId,
            icon: "ComputerCloud" satisfies BuiltinIconName,
            logoUrl: null,
          }
      : null;

  if (provider === null) {
    return (
      <Icon
        name="Laptop"
        className={cn("size-3.5 shrink-0", className)}
        aria-hidden
      />
    );
  }

  return (
    <MachineProviderIcon
      provider={provider}
      className={cn("size-3.5 shrink-0", className)}
    />
  );
}

export function MachineLabel({
  host,
  machineProvider,
  showIcon = true,
  className,
  iconClassName,
  nameClassName,
}: {
  host: MachineLabelHost;
  machineProvider?: MachineProviderPresentation | null;
  showIcon?: boolean;
  className?: string;
  iconClassName?: string;
  nameClassName?: string;
}) {
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-1.5", className)}>
      {showIcon ? (
        <MachineIcon
          host={host}
          machineProvider={machineProvider}
          className={iconClassName}
        />
      ) : null}
      <span className={cn("min-w-0 truncate", nameClassName)}>{host.name}</span>
    </span>
  );
}
