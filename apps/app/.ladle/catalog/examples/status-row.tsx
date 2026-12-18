import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { StatusList, StatusRow } from "@omnyo/shared-ui/status-row";

export function StatusRowExample() {
  return (
    <StatusList label="Dev servers">
      <StatusRow
        tone="active"
        title="localhost:61424"
        status="Running"
        meta={["Mac Pro", "started 4 min ago"]}
        actions={
          <Button size="xs" variant="soft">
            <Icon name="ExternalLink" aria-hidden="true" />
            Open
          </Button>
        }
      />
      <StatusRow
        tone="error"
        title="localhost:61423"
        status="Didn’t start"
        meta={["Mac Pro"]}
        error="The preview command exited with code 1."
        actions={
          <Button size="xs" variant="soft">
            <Icon name="RotateCcw" aria-hidden="true" />
            Restart
          </Button>
        }
      />
      <StatusRow
        tone="pending"
        title="localhost:5173"
        status="Starting"
        meta={["Fedora tower"]}
        detail="Waiting for the server to answer on this port."
      />
    </StatusList>
  );
}
