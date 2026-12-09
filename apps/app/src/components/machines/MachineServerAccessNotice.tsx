import { Link } from "react-router-dom";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { Notice } from "@omnyo/shared-ui/notice";
import { useSystemConfig } from "@/hooks/queries/system-queries";
import { useSystemMachineProviders } from "@/hooks/queries/machine-provider-queries";
import { getSettingsRoutePath } from "@/lib/route-paths";
import {
  MACHINE_SERVER_ACCESS_TITLE,
  machineServerAccessBlockedReason,
} from "./machine-server-access";

export function PluginMachineServerAccessNotice({
  pluginId,
}: {
  pluginId: string;
}) {
  const { providers } = useSystemMachineProviders();
  const access = useSystemConfig().data?.serverAccess;

  const ownsMachineProvider = (providers ?? []).some(
    (provider) => provider.pluginId === pluginId,
  );

  if (!ownsMachineProvider) return null;

  return (
    <MachineServerAccessNoticeContent
      reason={machineServerAccessBlockedReason(access)}
    />
  );
}

export function MachineServerAccessNoticeContent({
  reason,
}: {
  reason: string | null;
}) {
  if (reason === null) return null;

  return (
    <Notice
      tone="warning"
      role="alert"
      heading={MACHINE_SERVER_ACCESS_TITLE}
      actions={
        <Button asChild size="xs" variant="soft">
          <Link to={getSettingsRoutePath("machines")}>
            Set up machine access
            <Icon name="ArrowRight" />
          </Link>
        </Button>
      }
    >
      {reason}
    </Notice>
  );
}
