import { AppleMark } from "@/components/settings/IosPlatformIcon";
import type { Host, HostPlatform } from "@omnyo/domain";
import { Icon, type BuiltinIconName } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  MachineProviderIcon,
  type MachineProviderPresentation,
} from "@/components/plugin/MachineProviderIcon";

export type MachineLabelHost = Pick<
  Host,
  "machineProviderId" | "name" | "type" | "platform"
>;

export const PLATFORM_LABELS: Record<HostPlatform, string | null> = {
  darwin: "macOS",
  linux: "Linux",
  wsl: "WSL",
  win32: "Windows",
  unknown: null,
};

function PlatformMark({ platform }: { platform: HostPlatform }) {
  switch (platform) {
    case "win32":
      return (
        <path d="M1 1h10v10H1zM13 1h10v10H13zM1 13h10v10H1zM13 13h10v10H13z" />
      );
    case "darwin":
      return <AppleMark />;
    case "wsl":
    case "linux":
      return (
        <path
          fillRule="evenodd"
          d="M12 1C8 1 7 4 7 7c0 3-3.8 5-4 10L1 20q-.4 1 1 1.4l5 1.4q2 .5 2.8-1a9 9 0 0 0 4.4 0q1 1.5 2.8 1l5-1.4q1.4-.4 1-1.4l-2-3c-.2-5-4-7-4-10 0-3-1-6-5-6ZM9 10.5q3 2 6 0c1 2 3 4 2.2 7l-2 2c-2 .8-4.4.8-6.4 0l-2-2c-.8-3 1.2-5 2.2-7ZM8.8 6.2a1.2 1.7 0 1 0 2.4 0 1.2 1.7 0 1 0-2.4 0Zm4 0a1.2 1.7 0 1 0 2.4 0 1.2 1.7 0 1 0-2.4 0ZM9.5 9 12 7.7 14.5 9 12 10.6Z"
        />
      );
    case "unknown":
      return null;
  }
}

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
